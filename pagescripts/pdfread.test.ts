/// <reference types="node" />
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeLinkRects, type CVLink } from "./pdfread";

test("同一链接相邻字体块合并，跨行、间隔和不同链接保持独立", () => {
  const item = "cv://item/E01/0";
  const claim = "cv://claim/C01";
  const input: CVLink[] = [
    { uri: item, rect: [25.5, 10.5, 40, 19.5] },
    { uri: item, rect: [10, 23, 19, 33] },
    { uri: item, rect: [10, 10, 25, 20] },
    { uri: claim, rect: [40, 10, 47, 20] },
    { uri: item, rect: [70, 10, 80, 20] },
  ];

  assert.deepEqual(mergeLinkRects(input), [
    { uri: item, rect: [10, 10, 40, 20] },
    { uri: claim, rect: [40, 10, 47, 20] },
    { uri: item, rect: [70, 10, 80, 20] },
    { uri: item, rect: [10, 23, 19, 33] },
  ]);
});
