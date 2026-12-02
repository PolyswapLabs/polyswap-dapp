import assert from "node:assert/strict";
import { test } from "node:test";
import { gammaApi } from "@/backend/polymarket/gamma";

const source = { outcomes: '["No","Yes"]', clobTokenIds: '["11","12"]', positionIds: ["21", "22"] };

test("Gamma independently walks both protocols and preserves their metadata", async (t) => {
  const calls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url);
    const version = url.searchParams.get("version");
    return Response.json({
      events: [
        {
          slug: `event-${version}`,
          tags: [{ label: "Crypto" }],
          markets: [
            {
              ...source,
              id: version,
              version,
              slug: `market-${version}`,
              question: "Test?",
              conditionId: "0xcondition",
            },
          ],
        },
      ],
      next_cursor: null,
    });
  });
  const markets = await gammaApi.getOpenMarkets({ limit: 1 });
  assert.equal(calls.length, 2);
  assert.deepEqual(markets.map((market) => market.protocolVersion).sort(), ["v1", "v2"]);
  assert.equal(markets[1]?.conditionId, "0xcondition");
});

test("Gamma uses after_cursor and keeps cursor walks independent for each version", async (t) => {
  const calls = new Map<string, number>();
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const version = url.searchParams.get("version");
    assert.ok(version);
    const count = (calls.get(version) ?? 0) + 1;
    calls.set(version, count);
    assert.equal(url.searchParams.has("cursor"), false);
    if (count === 2) assert.equal(url.searchParams.get("after_cursor"), `${version}-next`);
    return Response.json({
      events: [
        {
          markets: [
            {
              ...source,
              id: `${version}-${count}`,
              version,
              slug: `${version}-${count}`,
              question: "Test?",
            },
          ],
        },
      ],
      next_cursor: count === 1 ? `${version}-next` : null,
    });
  });
  const markets = await gammaApi.getOpenMarkets({ limit: 1 });
  assert.equal(markets.length, 4);
  assert.equal(calls.get("v1"), 2);
  assert.equal(calls.get("v2"), 2);
});

test("maxNb caps each protocol walk and the merged result", async (t) => {
  const calls = new Map<string, number>();
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const version = url.searchParams.get("version");
    assert.ok(version);
    calls.set(version, (calls.get(version) ?? 0) + 1);
    const market = (n: number) => ({
      ...source,
      id: `${version}-${n}`,
      version,
      slug: `${version}-${n}`,
      question: "Test?",
    });
    return Response.json({
      events: [{ markets: [market(1), market(2), market(3)] }],
      next_cursor: "more",
    });
  });

  const markets = await gammaApi.getOpenMarkets({ maxNb: 2 });

  assert.equal(markets.length, 2);
  assert.equal(calls.get("v1"), 1, "reaching maxNb stops the walk");
  assert.equal(calls.get("v2"), 1);
});

test("a repeated Gamma cursor fails the sync instead of looping forever", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ events: [{ markets: [] }], next_cursor: "same" })
  );
  await assert.rejects(gammaApi.getOpenMarkets({}), (error: AggregateError) => {
    assert.match(String(error.errors[0]), /same cursor twice/);
    return true;
  });
});

test("a Gamma page without events and an HTTP error both fail the sync", async (t) => {
  for (const response of [
    () => Response.json({ unexpected: true }),
    () => new Response("nope", { status: 502, statusText: "Bad Gateway" }),
  ]) {
    const mocked = t.mock.method(globalThis, "fetch", async () => response());
    await assert.rejects(gammaApi.getOpenMarkets({ versions: ["v1"] }));
    mocked.mock.restore();
  }
});

test("the keyset request carries the filters Gamma needs", async (t) => {
  const calls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    calls.push(new URL(String(input)));
    return Response.json({ events: [], next_cursor: null });
  });

  await gammaApi.getOpenMarkets({
    versions: ["v2"],
    endDateMin: "2030-01-01T00:00:00.000Z",
    limit: 500,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.pathname, "/events/keyset");
  assert.deepEqual(Object.fromEntries(calls[0]?.searchParams ?? []), {
    version: "v2",
    active: "true",
    closed: "false",
    end_date_min: "2030-01-01T00:00:00.000Z",
    limit: "100",
  });
});

test("every Gamma page request has a timeout, so a hung call cannot block all later syncs", async (t) => {
  const requests = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ events: [] }))
  );

  await gammaApi.getOpenMarkets({});

  assert.ok(requests.mock.callCount() > 0);
  for (const call of requests.mock.calls) {
    assert.ok((call.arguments[1] as RequestInit | undefined)?.signal instanceof AbortSignal);
  }
});

test("the market status lookup has a timeout", async (t) => {
  const requests = t.mock.method(globalThis, "fetch", async () => new Response("{}"));

  await gammaApi.isMarketClosed("1");

  assert.ok((requests.mock.calls[0]?.arguments[1] as RequestInit).signal instanceof AbortSignal);
});
