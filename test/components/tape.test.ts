import assert from "node:assert/strict";
import { test } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Tape } from "@/components/charts/Tape";

// tsx compiles JSX with the classic runtime, which expects a global React.
Object.assign(globalThis, { React });

const endDotY = (data: number[]) => {
  const html = renderToStaticMarkup(createElement(Tape, { data } as never));
  return html.match(/cy="([^"]+)" r="2.5"/)?.[1];
};

test("the chart's end dot is clamped like its line", () => {
  assert.equal(endDotY([0.5, 1.4]), endDotY([0.5, 1]));
});
