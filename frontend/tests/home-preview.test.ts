import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRows, normalizePreferences, shelfExploreParam, shelfPreview, toPreferences } from "../src/lib/homeSections";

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
