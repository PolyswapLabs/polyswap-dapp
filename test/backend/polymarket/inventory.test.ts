import assert from "node:assert/strict";
import { test } from "node:test";
import type { PublicClient } from "viem";
import { PolymarketInventory } from "@/backend/polymarket/inventory";
import { PolymarketDataClient } from "@/backend/polymarket/data";
import { getPolymarketContracts } from "@/backend/polymarket/config";
import { describeRpcError } from "@/backend/errorReporting";
import { account } from "./fixtures";

test("inventory reads the correct ledger and discovers batch transfers during API lag", async () => {
  const contracts = getPolymarketContracts();
  const reads: Array<{ address: string; args: [string, bigint] }> = [];
  const client = {
    getBlockNumber: async () => 3000n,
    getLogs: async (args: { address: string; event: { name: string }; toBlock: bigint }) => {
      if (args.address === contracts.positionManager && args.event.name === "TransferBatch") {
        return [{ blockNumber: args.toBlock, args: { ids: [21n, 22n] } }];
      }
      if (args.address === contracts.ctf && args.event.name === "TransferSingle") {
        return [{ blockNumber: args.toBlock, args: { id: 11n } }];
      }
      return [];
    },
    readContract: async (args: { address: string; args: [string, bigint] }) => {
      reads.push(args);
      if (args.address === contracts.ctf && args.args[1] === 11n) return 2_000_000n;
      if (args.address === contracts.positionManager && args.args[1] === 21n) return 5_000_000n;
      return 0n;
    },
  } as unknown as PublicClient;
  const data = new PolymarketDataClient({
    fetch: async () => Response.json({ data: [], pagination: { next_cursor: null } }),
  });
  const inventory = await new PolymarketInventory(client, account.address, data).read();
  assert.deepEqual(
    inventory.map(({ protocolVersion, assetId, balance }) => ({
      protocolVersion,
      assetId,
      balance,
    })),
    [
      { protocolVersion: "v1", assetId: "11", balance: 2_000_000n },
      { protocolVersion: "v2", assetId: "21", balance: 5_000_000n },
    ]
  );
  assert.ok(
    reads.some((read) => read.address === contracts.positionManager && read.args[1] === 22n)
  );
});

test("API failure still permits authoritative on-chain discovery", async () => {
  const contracts = getPolymarketContracts();
  const client = {
    getBlockNumber: async () => 9n,
    getLogs: async (args: { address: string; event: { name: string }; fromBlock: bigint }) => {
      assert.equal(args.fromBlock, 0n);
      return args.address === contracts.positionManager && args.event.name === "TransferSingle"
        ? [{ blockNumber: 9n, args: { id: 42n } }]
        : [];
    },
    readContract: async () => 1000000n,
  } as unknown as PublicClient;
  let errors = 0;
  const data = new PolymarketDataClient({
    fetch: async () => new Response("limited", { status: 429, headers: { "retry-after": "120" } }),
  });
  const rows = await new PolymarketInventory(client, account.address, data).read({
    onApiError: () => {
      errors++;
    },
  });
  assert.equal(errors, 1);
  assert.equal(rows[0]?.protocolVersion, "v2");
});

for (const failedScan of [
  "v1:TransferSingle",
  "v1:TransferBatch",
  "v2:TransferSingle",
  "v2:TransferBatch",
  "all",
]) {
  test(`${failedScan} scan failure preserves API holdings and successful transfer scans`, async () => {
    const contracts = getPolymarketContracts();
    const discovered = new Map([
      ["v1:TransferSingle", "11"],
      ["v1:TransferBatch", "12"],
      ["v2:TransferSingle", "21"],
      ["v2:TransferBatch", "22"],
    ]);
    const scanError = new Error("RPC range rejected");
    const errors: Array<{ error: unknown; protocolVersion: string | undefined }> = [];
    const client = {
      getBlockNumber: async () => 3000n,
      getLogs: async (args: { address: string; event: { name: string }; toBlock: bigint }) => {
        const protocol = args.address === contracts.ctf ? "v1" : "v2";
        const key = `${protocol}:${args.event.name}`;
        if (failedScan === "all" || key === failedScan) throw scanError;
        const id = BigInt(discovered.get(key)!);
        return args.event.name === "TransferSingle"
          ? [{ blockNumber: args.toBlock, args: { id } }]
          : [{ blockNumber: args.toBlock, args: { ids: [id] } }];
      },
      readContract: async () => 2_000_000n,
    } as unknown as PublicClient;
    const data = new PolymarketDataClient({
      fetch: async () =>
        Response.json({
          data: [
            {
              token_id: "99",
              condition_id: "0xcondition",
              current_size: "999",
              current_price: "0.4",
              negative_risk: false,
              redeemable: false,
            },
          ],
          pagination: { next_cursor: null },
        }),
    });
    const inventory = await new PolymarketInventory(client, account.address, data).read({
      onScanError: (error, protocolVersion) => errors.push({ error, protocolVersion }),
    });
    const expected = ["v1:99", "v2:99"];
    for (const [key, id] of discovered) {
      if (failedScan !== "all" && key !== failedScan) expected.push(`${key.split(":")[0]}:${id}`);
    }
    assert.deepEqual(
      inventory.map(({ protocolVersion, assetId }) => `${protocolVersion}:${assetId}`).sort(),
      expected.sort()
    );
    assert.ok(inventory.every(({ balance }) => balance === 2_000_000n));
    assert.equal(inventory.find(({ assetId }) => assetId === "99")?.metadata?.size, 999);
    assert.equal(errors.length, failedScan === "all" ? 4 : 1);
    assert.ok(
      errors.every(
        ({ error, protocolVersion }) =>
          error === scanError && (protocolVersion === "v1" || protocolVersion === "v2")
      )
    );
  });
}

test("block-number failure still checks API holdings in both ledgers", async () => {
  const contracts = getPolymarketContracts();
  const scanError = new Error("Block number unavailable");
  const errors: unknown[] = [];
  const client = {
    getBlockNumber: async () => {
      throw scanError;
    },
    getLogs: async () => assert.fail("Cannot scan without a block number"),
    readContract: async (args: { address: string }) =>
      args.address === contracts.positionManager ? 1_000_000n : 0n,
  } as unknown as PublicClient;
  const data = new PolymarketDataClient({
    fetch: async () =>
      Response.json({
        data: [
          {
            token_id: "99",
            condition_id: "0xcondition",
            current_size: 1,
            current_price: 0.4,
            negative_risk: false,
            redeemable: false,
          },
        ],
        pagination: { next_cursor: null },
      }),
  });
  const inventory = await new PolymarketInventory(client, account.address, data).read({
    onScanError: (error) => errors.push(error),
  });
  assert.deepEqual(errors, [scanError]);
  assert.deepEqual(
    inventory.map(({ assetId, protocolVersion, balance }) => ({
      assetId,
      protocolVersion,
      balance,
    })),
    [{ assetId: "99", protocolVersion: "v2", balance: 1_000_000n }]
  );
});

test("transfer scans respect BATCH_SIZE, retry only the failed stream, and keep up with the head", async (t) => {
  const savedBatchSize = process.env.BATCH_SIZE;
  process.env.BATCH_SIZE = "10";
  t.after(() => {
    if (savedBatchSize === undefined) delete process.env.BATCH_SIZE;
    else process.env.BATCH_SIZE = savedBatchSize;
  });
  const { positionManager } = getPolymarketContracts();
  let head = 125n;
  let failBatch = true;
  const windows: Array<{ key: string; from: bigint; to: bigint }> = [];
  const client = {
    getBlockNumber: async () => head,
    getLogs: async ({
      address,
      event,
      fromBlock,
      toBlock,
    }: {
      address: string;
      event: { name: string };
      fromBlock: bigint;
      toBlock: bigint;
    }) => {
      const key = `${address === positionManager ? "v2" : "v1"}:${event.name}`;
      windows.push({ key, from: fromBlock, to: toBlock });
      assert.ok(toBlock - fromBlock + 1n <= 10n);
      if (key === "v2:TransferBatch" && failBatch && fromBlock === 110n) {
        throw new Error("RPC unavailable");
      }
      const receipts =
        key === "v2:TransferBatch"
          ? [{ blockNumber: 116n, args: { ids: [16n] } }]
          : key === "v2:TransferSingle"
            ? [102n, 120n, 126n].map((id) => ({ blockNumber: id, args: { id } }))
            : [];
      return receipts.filter(
        ({ blockNumber }) => blockNumber >= fromBlock && blockNumber <= toBlock
      );
    },
    readContract: async () => 1_000_000n,
  } as unknown as PublicClient;
  const data = new PolymarketDataClient({
    fetch: async () => Response.json({ data: [], pagination: { next_cursor: null } }),
  });
  const inventory = new PolymarketInventory(client, account.address, data);
  const errors: unknown[] = [];
  const options = { lookbackBlocks: 25n, onScanError: (error: unknown) => errors.push(error) };
  const spans = (key: string) =>
    windows.filter((entry) => entry.key === key).map(({ from, to }) => [from, to]);

  assert.deepEqual(
    (await inventory.read(options)).map(({ assetId }) => assetId),
    ["102", "120"]
  );
  assert.deepEqual(spans("v2:TransferSingle"), [
    [100n, 109n],
    [110n, 119n],
    [120n, 125n],
  ]);
  assert.deepEqual(spans("v2:TransferBatch"), [
    [100n, 109n],
    [110n, 119n],
  ]);
  assert.equal(errors.length, 1);

  windows.length = 0;
  failBatch = false;
  assert.deepEqual(
    (await inventory.read(options)).map(({ assetId }) => assetId),
    ["102", "120", "16"]
  );
  assert.ok(windows.every(({ key }) => key === "v2:TransferBatch"));
  assert.deepEqual(spans("v2:TransferBatch"), [
    [107n, 116n],
    [117n, 125n],
  ]);

  windows.length = 0;
  head = 128n;
  assert.deepEqual(
    (await inventory.read(options)).map(({ assetId }) => assetId),
    ["120", "126", "16"]
  );
  assert.equal(windows.length, 4);
  assert.ok(windows.every(({ from, to }) => from === 123n && to === 128n));
});

test("RPC scan warnings preserve the provider reason and redact credential URLs", () => {
  const error = {
    shortMessage: "RPC Request failed.",
    message: "Endpoint https://rpc.example/private-key",
    details: "Range rejected by https://rpc.example/private-key\nRequest body: internal",
  };
  assert.equal(describeRpcError(error), "RPC Request failed. Range rejected by [redacted URL]");
});
