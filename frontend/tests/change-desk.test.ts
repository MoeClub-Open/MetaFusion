import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkspaceObject } from "../src/lib/api/collaboration";
import { changeOperation } from "../src/lib/lifecycle";
import { changeRows, filterChangeRows } from "../src/components/collaboration/changeDesk";

const labels = {
  locale: "zh-CN", order: [],
  kind: (code: string) => code === "work" ? "作品" : code,
  relation: (code: string) => code === "includes" ? "包含" : code,
};
const song = { title: "WILL", kind: "work", translations: { en: { aliases: ["Song A"] } } };
const album = { title: "Ray", kind: "work" };
const link = { source_id: "album", target_id: "song", type: "includes" };
const objects: WorkspaceObject[] = [
  { id: "song", target: "entity", base_version: 1, base: song, committed: { ...song, version: 1 }, document: song, dirty: false },
  { id: "album", target: "entity", base_version: 0, base: null, committed: album, document: album, dirty: false },
  { id: "ref", target: "relation", base_version: 0, base: null, committed: null, document: link, dirty: true },
];

test("desk uses current workspace names and searches aliases, endpoints and relation codes without changing the commit set", () => {
  const original = structuredClone(objects);
  const rows = changeRows("copy", objects, labels);
  assert.deepEqual(rows.map(row => row.status), ["uncommitted", "unchanged", "committed"]);
  const [relation] = filterChangeRows(rows, { query: "ray 包含 Song A", target: "relation", status: "uncommitted" });
  assert.equal(relation.title, "Ray → WILL");
  assert.equal(relation.href, "/new?workspace=copy&entity=album&kind=work&section=relations&relation=ref");
  assert.equal(filterChangeRows(rows, { query: "includes", target: "all", status: "committed" }).length, 0);
  assert.deepEqual(filterChangeRows(rows, { query: "作品", target: "entity", status: "all" })
    .map(row => row.object.id), ["song", "album"]);
  assert.deepEqual(objects, original);
});

test("frozen lifecycle actions retain their labels in workspace and PR lists without opening the field editor", () => {
  for (const [action, key] of [["delete", "editor.lifecycle.delete"], ["restore", "editor.lifecycle.restore"], ["merge", "admin.console.mergeTitle"]]) {
    const staged = { ...song, _lifecycle: {
      action, ...(action === "merge" ? { target_id: "target" } : {}), expected_version: 1, impact_fingerprint: "fp", items: [],
    } };
    const [row] = changeRows("copy", [{ ...objects[0], committed: staged, document: staged }], labels);
    assert.equal(row.href, null);
    assert.equal(row.status, "committed");
    assert.equal(changeOperation(row.object.base, row.object.committed), key);
  }
  assert.equal(changeOperation(link, null), "collaboration.deleted");
  assert.equal(changeOperation(song, { ...song, _lifecycle: { action: "merge" } }), "collaboration.modified");
});

test("desk keeps deleted relation endpoints readable and navigates through a tracked target if the source is absent", () => {
  const rows = changeRows("copy", [objects[0], objects[2], {
    ...objects[2], id: "deleted", base: link, committed: link, document: null,
  }], labels);
  assert.equal(rows[0].href, "/catalog/song?workspace=copy&edit=1&section=relations&relation=ref");
  assert.equal(rows[1].title, "album → WILL");
  assert.equal(rows[1].href, null);
  assert.equal(rows[1].status, "uncommitted");
});
