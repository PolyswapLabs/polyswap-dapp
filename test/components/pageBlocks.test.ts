import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ErrorAlert, OddsAxis } from "@/components/primitives/PageBlocks";

// tsx compiles JSX with the classic runtime, which expects a global React.
Object.assign(globalThis, { React });

test("ErrorAlert is announced and lets callers override its spacing", () => {
  const html = renderToStaticMarkup(
    createElement(ErrorAlert, { className: "px-4" } as never, "Failed")
  );
  assert.match(html, /role="alert"/);
  assert.match(html, /px-4/);
  assert.doesNotMatch(html, /px-3/);
  assert.match(html, /Failed/);
});

test("OddsAxis labels the chart from 100% to 0%", () => {
  const labels = [...renderToStaticMarkup(createElement(OddsAxis)).matchAll(/>(\d+%)</g)];
  assert.deepEqual(
    labels.map((match) => match[1]),
    ["100%", "75%", "50%", "25%", "0%"]
  );
});
