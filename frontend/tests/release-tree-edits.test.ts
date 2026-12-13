import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyEntity, type Entity } from "../src/components/catalog/api";
import type { Workspace, WorkspaceObject, WorkspaceOperation } from "../src/lib/api/collaboration";
import { editTreeRow, prepareTreeWrite, treeDraftError, treeValues } from "../src/components/editor/releaseTreeEdits";
import { stageEditingWorkspace } from "../src/lib/catalogCommits";

const track: Entity = { ...emptyEntity("track"), id: "track", title: "WILL", position: 1, number: "A1",
  original_language: "ja", translations: { ja: { title: "WILL", summary: "text" }, en: { title: "Other" } }, version: 3 };
const obj = (entity: Entity): WorkspaceObject => ({
  id: entity.id!, target: "entity", base_version: entity.version, dirty: false, document: entity, committed: entity, base: entity,
});
const copy = (objects: WorkspaceObject[], version = 1): Workspace => ({
  id: "ws", state: "active", owner_id: "me", name: "ws", version, members: [], base_commit_id: null, head_commit_id: null,
  objects, dirty_count: 0, pending_commits: 0, created_at: "", updated_at: "",
});
const root: WorkspaceOperation = { action: "update", target: "entity", id: "work", patch: [{ path: "/title", value: "A" }] };

test("结构树同实体多个位置共用草稿，恢复原值移除修改", () => {
  const renamed = editTreeRow(new Map(), track, { title: "Demo" });
  const changed = editTreeRow(renamed, { ...track }, { position: "2" });
  assert.equal(changed.size, 1);
  assert.deepEqual(changed.get("track")?.values, { title: "Demo", position: "2", number: "A1" });
  assert.equal(editTreeRow(changed, track, treeValues(track)).size, 0);
  assert.equal(renamed.get("track")?.values.position, "1");
});

test("签出前阻止空题名、无效顺序及连同主表单超过 100 个操作", async () => {
  for (const position of ["", "1.5", "-2", "1e3"]) {
    const pending = editTreeRow(new Map(), track, { position });
    assert.equal(treeDraftError(pending, 0), "releaseTree.position");
  }
  assert.equal(treeDraftError(editTreeRow(new Map(), track, { title: " " }), 0), "editor.titleRequired");
  const draft = editTreeRow(new Map(), track, { title: "Demo" });
  await assert.rejects(prepareTreeWrite(copy([]), draft, Array(100).fill(root)), /releaseTree.limit/);
});

test("结构树只签出已修改的子项，一次保存主表单、曲序及题名，不覆盖独立译名和简介", async () => {
  const original = globalThis.fetch;
  const parent = obj({ ...track, id: "work", kind: "work" });
  const medium = { ...track, id: "medium", kind: "medium" };
  const checked = copy([parent, obj(medium), obj(track)], 2);
  const pending = editTreeRow(editTreeRow(new Map(), track, { title: "Demo", position: "4" }), medium, { number: "CD1" });
  const calls: {url: string; body: any}[] = [];
  globalThis.fetch = (async (url, options) => {
    calls.push({ url: String(url), body: options?.body ? JSON.parse(String(options.body)) : null });
    return Response.json(options?.method === "PUT" ? { workspace: checked, refs: {} } : checked);
  }) as typeof fetch;
  try {
    const prepared = await prepareTreeWrite(copy([parent, obj(medium)]), pending, [root]);
    await stageEditingWorkspace(prepared.snapshot, prepared.operations);
    assert.deepEqual(calls[0].body, { expected_version: 1, entity_ids: ["track"], relation_ids: [] });
    assert.equal(calls.length, 3);
    assert.match(calls[2].url, /changes$/);
    assert.equal(calls[2].body.expected_version, 2);
    const ops = calls[2].body.operations;
    assert.deepEqual(ops[0], root);
    assert.deepEqual(ops[1].patch, [{path:"/title",value:"Demo"},{path:"/translations/ja/title",value:"Demo"},{path:"/position",value:4}]);
    assert.deepEqual(ops[2].patch, [{path:"/number",value:"CD1"}]);
  } finally { globalThis.fetch = original; }
});

test("副本字段或签出版本已变更时保留草稿，拒绝覆盖", async () => {
  const pending = editTreeRow(new Map(), track, { title: "Demo" });
  for (const other of [{ ...track, title: "Other" }, { ...track, version: 4 }]) {
    await assert.rejects(prepareTreeWrite(copy([obj(other)]), pending, []), /workspace_conflict/);
  }
  assert.equal(pending.get("track")?.values.title, "Demo");
});
