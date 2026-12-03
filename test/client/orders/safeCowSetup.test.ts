import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  pad,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { polygon } from "viem/chains";
import { buildSafeCalls, resumeSafeCalls } from "@/client/orders/createOrder";
import { toTxCall } from "@/client/tx";
import { COMPOSABLE_COW } from "@/shared/contracts";
import { buildSafeCowSetup, safeCowSetupAction } from "@/shared/safeCowSetup";

const SAFE = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const HANDLER = "0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5";
const DOMAIN = "0x132e0e39721b0cb53216fc42764f69c300d4d21e0caf24e0713b1e3e11120dc2";
const abi = parseAbi([
  "function domainSeparator() view returns (bytes32)",
  "function domainVerifiers(address safe, bytes32 domainSeparator) view returns (address)",
  "function setFallbackHandler(address handler)",
  "function setDomainVerifier(bytes32 domainSeparator, address verifier)",
]);

const createTx = { to: COMPOSABLE_COW, data: "0x12", value: "0" } as const;
const approveTx = { to: OTHER, data: "0x34", value: "0" } as const;
const order = { tx: createTx, batchTx: [approveTx, createTx], sellAmount: "100" };
const install = {
  functionName: "setFallbackHandler",
  args: [HANDLER],
};
const register = {
  functionName: "setDomainVerifier",
  args: [DOMAIN, COMPOSABLE_COW],
};

function setupClient(handler: Address | undefined, verifier: Address) {
  return createPublicClient({
    chain: polygon,
    transport: custom(
      {
        async request({ method, params }) {
          if (method === "eth_getStorageAt") {
            assert.equal(params?.[0], SAFE);
            if (!handler) throw new Error("RPC unavailable");
            return pad(handler, { size: 32 });
          }
          assert.equal(method, "eth_call");
          const [{ to, data }] = params as [{ to: Address; data: Hex }, string];
          const call = decodeFunctionData({ abi, data });
          if (call.functionName === "domainSeparator") {
            assert.ok(to.toLowerCase() === COMPOSABLE_COW.toLowerCase());
            return DOMAIN;
          }
          assert.equal(call.functionName, "domainVerifiers");
          assert.equal(to.toLowerCase(), HANDLER.toLowerCase());
          assert.deepEqual(call.args, [SAFE, DOMAIN]);
          return encodeAbiParameters([{ type: "address" }], [verifier]);
        },
      },
      { retryCount: 0 }
    ),
  });
}

test("the first Safe batch installs the handler, registers the verifier, then approves and creates", async () => {
  const setup = await buildSafeCowSetup(setupClient(OTHER, zeroAddress), SAFE);
  const calls = buildSafeCalls({ ...order, ...setup }, 0n);
  assert.deepEqual(
    calls.map((call) => call.to),
    [SAFE, SAFE, OTHER, COMPOSABLE_COW]
  );
  assert.deepEqual(
    calls.slice(0, 2).map((call) => decodeFunctionData({ abi, data: call.data ?? "0x" })),
    [install, register]
  );
  assert.deepEqual(calls.slice(2), [toTxCall(approveTx), toTxCall(createTx)]);
});

test("an installed handler still gets a missing verifier even if the tokens are approved", async () => {
  const setup = await buildSafeCowSetup(setupClient(HANDLER, zeroAddress), SAFE);
  assert.equal(setup.fallbackSetupTx, null);
  const [setupCall, orderCall] = buildSafeCalls({ ...order, ...setup }, 100n);
  assert.equal(setupCall?.to, SAFE);
  assert.deepEqual(decodeFunctionData({ abi, data: setupCall?.data ?? "0x" }), register);
  assert.deepEqual(orderCall, toTxCall(createTx));
});

test("existing verifier registrations are retained when the handler needs installation", async () => {
  const setup = await buildSafeCowSetup(setupClient(OTHER, COMPOSABLE_COW), SAFE);
  assert.ok(setup.fallbackSetupTx);
  assert.equal(setup.domainVerifierSetupTx, null);
});

test("setup is skipped on a configured Safe and rebuilt on an unsigned legacy draft", async () => {
  const freshSetup = await buildSafeCowSetup(setupClient(OTHER, zeroAddress), SAFE);
  const [oldFallback] = buildSafeCalls({ ...order, ...freshSetup }, 0n);
  assert.ok(oldFallback);
  const saved = [oldFallback, toTxCall(approveTx), toTxCall(createTx)];

  const calls = await resumeSafeCalls(setupClient(HANDLER, zeroAddress), SAFE, saved);
  assert.deepEqual(decodeFunctionData({ abi, data: calls[0]?.data ?? "0x" }), register);
  assert.deepEqual(calls.slice(1), saved.slice(1));
  assert.deepEqual(
    await resumeSafeCalls(setupClient(HANDLER, COMPOSABLE_COW), SAFE, calls),
    saved.slice(1)
  );
});

test("the proposal replaces a different verifier before creating the order", async () => {
  const setup = await buildSafeCowSetup(setupClient(HANDLER, OTHER), SAFE);
  assert.equal(setup.fallbackSetupTx, null);
  const [replacement, creation] = buildSafeCalls({ ...order, ...setup }, 100n);
  assert.ok(replacement && creation);
  assert.equal(safeCowSetupAction(replacement, SAFE), "domainVerifier");
  assert.equal(safeCowSetupAction(replacement, OTHER), undefined);
  assert.deepEqual(decodeFunctionData({ abi, data: replacement.data ?? "0x" }), register);
  assert.deepEqual(creation, toTxCall(createTx));
});

test("setup fails if the Safe configuration cannot be read from Polygon", async () => {
  await assert.rejects(
    buildSafeCowSetup(setupClient(undefined, zeroAddress), SAFE),
    /RPC unavailable/
  );
});
