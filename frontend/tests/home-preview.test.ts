import assert from "node:assert/strict";
import { test } from "node:test";
import { shelfCoverRatio, shelfPreview } from "../src/lib/homeSections";
import type { CoverBearing } from "../src/lib/cover";

test("shelf preview skips shared artwork without mutating the expanded feed", () => {
  const cover = { origin: "release", url: "/album.jpg" } as const;
  const items: CoverBearing[] = [
    { id: "track1", display_cover: cover },
    { id: "track2", display_cover: cover },
    { id: "track3", pictures: [{ url: "/single.jpg" }], display_cover: cover },
    { id: "album", pictures: [{ url: "/album.jpg" }] },
    { id: "missing1" },
    { id: "missing2", pictures: [] },
  ];
  assert.deepEqual(shelfPreview(items, 3).map(i => i.id), ["track1", "track3", "missing1"]);
  assert.deepEqual(shelfPreview(items, 6).map(i => i.id), ["track1", "track3", "missing1", "missing2"]);
  assert.deepEqual(items.map(i => i.id), ["track1", "track2", "track3", "album", "missing1", "missing2"]);
  assert.deepEqual(shelfPreview(items, 0), []);
});

test("preview ratio follows the most common format independently of translated tags", () => {
  const works = (...forms: string[]) => forms.map(creation_form => ({ attributes: { creation_form } }));
  assert.equal(shelfCoverRatio(works("film", "song", "original_album")), 1);
  assert.equal(shelfCoverRatio(works("tv_anime", "film", "song")), 2 / 3);
  assert.equal(shelfCoverRatio([{}]), 3 / 4);
});
