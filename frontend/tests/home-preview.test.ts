import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildRows, normalizePreferences, readShelfPage, shelfPageEndpoint, shelfPageHref,
  shelfPageNumber, shelfPreview, toPreferences, type ShelfFeed,
} from "../src/lib/homeSections";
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

test("shelf links resolve the complete stored selection instead of exporting a partial query", () => {
  const section = { slug: "recordings", names: { "zh-CN": "录音" }, query: {
    kinds: ["expression", "track"], tags: ["live"], fields: { length: ["100"] },
    vocab_terms: { role: ["extra"], content_rating: ["general"] }, relations: ["performed_by"],
  } };
  const prefs = normalizePreferences({ order: [], hidden: [], sections: [section] });
  const [saved] = toPreferences(buildRows(prefs, [], [])).sections;
  assert.deepEqual(saved.query, section.query);
  assert.equal(shelfPageHref(saved.slug), "/home/recordings");
  assert.equal(shelfPageHref(saved.slug, 2), "/home/recordings?page=2");
  assert.equal(shelfPageEndpoint(saved.slug, 35), "/catalog/shelves/feed?slug=recordings&offset=35&per_shelf=35");
  assert.equal(shelfPageHref("a/b?c&d"), "/home/a%2Fb%3Fc%26d");
});

test("only positive, unambiguous page numbers within the signed offset range are used", () => {
  const last = Math.floor(2147483647 / 35) + 1;
  assert.equal(shelfPageNumber(String(last)), last);
  for (const value of [undefined, "", "0", "1.5", "-3", "1e3", "abc", ["2", "3"], String(last + 1)]) {
    assert.equal(shelfPageNumber(value), 1);
  }
});

test("a shelf page requires a matching slug and offset and preserves server order and borrowed covers", () => {
  const item = { id: "a", title: "A", kind: "track" };
  const row = { shelf: { slug: "live" }, items: [item], total: 36 };
  const feed: ShelfFeed = { items: [row], offset: 35, covers: { a: { url: "/art", origin: "release" } } };
  const page = readShelfPage(feed, "live", 35);
  assert.equal(page.total, 36);
  assert.equal(page.items[0].display_cover?.url, "/art");
  assert.equal("display_cover" in item, false);
  assert.throws(() => readShelfPage({ items: [row] }, "live", 0));
  assert.throws(() => readShelfPage({ ...feed, items: [row, row] }, "live", 35));
  assert.throws(() => readShelfPage(feed, "other", 35));
  assert.throws(() => readShelfPage(feed, "live", 0));
});
