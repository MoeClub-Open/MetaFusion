import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRows, normalizePreferences, shelfExploreParam, shelfPreview, toPreferences } from "../src/lib/homeSections";
import { balancedShelfColumns } from "../src/lib/shelfLayout";

test("mixed album and title cards fill adjacent columns without losing feed order", () => {
  // 五张专辑封面之间夹着九条文字，普通最短列会把最后的封面堆到第三行。
  const heights = [220, ...Array(9).fill(68), 220, 220, 220, 220];
  const plan = balancedShelfColumns(heights, 7);
  assert.ok(plan);
  const totals = Array<number>(7).fill(0);
  plan.forEach((column, i) => {
    assert.ok(i === 0 || column >= plan[i - 1]);
    totals[column] += heights[i];
  });
  assert.ok(totals.every(height => height > 0 && height <= 288));
  assert.equal(totals.reduce((a, b) => a + b), 1712);
});

test("keep regular masonry for sparse shelves, nearly equal columns or taller contiguous runs", () => {
  assert.equal(balancedShelfColumns([], 3), null);
  assert.equal(balancedShelfColumns([140, 340], 3), null);
  assert.equal(balancedShelfColumns([180, 190, 180, 189], 2), null);
  assert.equal(balancedShelfColumns([100, 300, 200], 2), null);
  assert.deepEqual(balancedShelfColumns([100, 100, 200], 2), [0, 0, 1]);
});

test("masonry preview keeps shared artwork and preserves feed order", () => {
  const items = Array.from({ length: 8 }, (_, id) => ({ id, pictures: [{ url: "/album.jpg" }] }));
  assert.deepEqual(shelfPreview(items, 3), items.slice(0, 6));
  assert.deepEqual(shelfPreview(items, 0), []);
  assert.equal(items.length, 8);
});

test("shelf kinds round-trip through preferences and the explore link", () => {
  const section = { slug: "recordings", names: { "zh-CN": "录音" }, query: { kinds: ["expression", "track"], tags: ["live"] } };
  const prefs = normalizePreferences({ order: [], hidden: [], sections: [section] });
  const [saved] = toPreferences(buildRows(prefs, [], [])).sections;
  assert.deepEqual(saved.query, section.query);
  const params = new URLSearchParams(shelfExploreParam(saved));
  assert.equal(params.get("kind"), null);
  assert.equal(params.get("kinds"), "expression,track");
  assert.equal(params.get("tags"), "live");
  assert.equal(shelfExploreParam({ slug: "old" }), "kind=work");
  assert.equal(shelfExploreParam({ slug: "tracks", query: { kinds: ["track"] } }), "kind=track");
});
