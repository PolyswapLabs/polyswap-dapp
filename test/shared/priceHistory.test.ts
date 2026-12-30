import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fetchPriceHistory } from "@/shared/polymarket/priceHistory";

const page = (data: unknown[]) => Response.json({ data, pagination: { has_more: false } });

const respondWith = (t: TestContext, respond: (url: URL) => Response | Promise<Response>) =>
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) =>
    respond(new URL(String(input)))
  );

test("price history is read from the Data API at a grain young markets can chart", async (t) => {
  const fetched = respondWith(t, () =>
    page([
      { timestamp: 1735689600, price: 0.62, resolution_seconds: 10800 },
      { timestamp: 1735700400, price: 0.545, resolution_seconds: 10800 },
    ])
  );

  const history = await fetchPriceHistory("123");

  assert.deepEqual(history, [
    { t: 1735689600, p: 0.62 },
    { t: 1735700400, p: 0.545 },
  ]);
  const url = new URL(String(fetched.mock.calls[0]?.arguments[0]));
  assert.equal(url.origin + url.pathname, "https://data-api.polymarket.com/v2/prices-history");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    token_id: "123",
    interval: "max",
    bucket_seconds: "10800",
  });
});

test("a token with no trades has an empty history", async (t) => {
  respondWith(t, () => page([]));
  assert.deepEqual(await fetchPriceHistory("123"), []);
});

test("a failure reports its status, which decides whether the chart retries", async (t) => {
  respondWith(t, () => new Response("slow down", { status: 429 }));
  await assert.rejects(fetchPriceHistory("123"), /429/);
});

test("an unexpected response is an error rather than an empty chart", async (t) => {
  respondWith(t, () => Response.json({ history: {} }));
  await assert.rejects(fetchPriceHistory("123"), /unexpected response/);
});

test("a full list of charts loads a few at a time and all of them finish", async (t) => {
  let active = 0;
  let peak = 0;
  respondWith(t, async (url) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active--;
    if (url.searchParams.get("token_id") === "3") return new Response("", { status: 500 });
    return page([]);
  });

  const ids = Array.from({ length: 25 }, (_, i) => String(i));
  const results = await Promise.allSettled(ids.map(fetchPriceHistory));

  assert.equal(peak, 4);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 24);
});
