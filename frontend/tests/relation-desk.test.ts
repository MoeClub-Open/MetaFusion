import { test } from "node:test";
import assert from "node:assert/strict";
import type { Workspace, WorkspaceObject, WorkspaceOperation } from "../src/lib/api/collaboration";
import { emptyEntity } from "../src/components/catalog/api";
import { stageEditingWorkspace } from "../src/lib/catalogCommits";
import {
  canRemoveRelation, loadEditorRelations, prepareRelationWrite, relationMove, relationPeers, relationSearchText, relationWorkspaceItems,
} from "../src/components/editor/relationDesk";

const row = (id: string, position = 0) => ({
  id, version: 8, source_id: "work", target_id: id + "-peer", type: "credit", position, attributes: {},
});
const tracked = (id: string, version = 8): WorkspaceObject => ({
  id, target: "relation", base_version: version, dirty: false,
  base: row(id), committed: row(id), document: row(id),
});
const copy = (objects: WorkspaceObject[], version = 2): Workspace => ({
  id: "copy", name: "draft", owner_id: "me", state: "active", version, members: [], objects,
  base_commit_id: null, head_commit_id: null, dirty_count: 0, pending_commits: 0, created_at: "", updated_at: "",
});
const remove = (id: string): WorkspaceOperation => ({ target: "relation", action: "delete", id });

test("undoing a workspace addition requires edit, removing a published relation requires delete", () => {
  const additions = { ...tracked("added", 0), base: null, committed: null, dirty: true };
  const projected = relationWorkspaceItems(copy([
    additions, { ...additions, id: "committed", committed: row("committed"), dirty: false },
    tracked("checked-out"), tracked("missing-version", 0),
  ]), "work", [row("main")]);
  assert.equal(projected.length, 5);
  for (const item of projected) {
    const addition = ["added", "committed"].includes(item.id);
    assert.equal(canRemoveRelation(item, true, false, "active"), addition, item.id);
    assert.equal(canRemoveRelation(item, false, true, "active"), !addition, item.id);
    assert.equal(canRemoveRelation(item, false, false, "active"), false);
    assert.equal(canRemoveRelation(item, true, true, "active"), true);
    for (const peerState of [undefined, "deleted", "merged"]) {
      assert.equal(canRemoveRelation(item, false, true, peerState), false);
    }
  }
});

test("editor reads semantic relations without checking them out and omits indirect references", async () => {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url) => {
    urls.push(String(url));
    return Response.json({ subject_id: "work", items: [], entities: {}, limit: 100, has_more: urls.length < 2 });
  }) as typeof fetch;
  try {
    await loadEditorRelations("work", new AbortController().signal);
    assert.equal(urls.length, 2);
    assert.ok(urls.every(url => url.includes("/work/links?classes=semantic")));
    assert.ok(urls[1].endsWith("offset=100"));
    const rows = [row("visible"), { ...row("via"), source_id: "other-work" }];
    assert.deepEqual(relationWorkspaceItems(copy([]), "work", rows), [rows[0]]);
  } finally { globalThis.fetch = original; }
});

test("only touched main relations are checked out, the result is compared to the displayed version", async () => {
  const original = globalThis.fetch;
  const snapshot = copy([tracked("a")]);
  const rows = [row("a"), row("b", 1), row("untouched", 2)];
  const swap = relationMove(rows, 0, 1);
  const calls: unknown[] = [];
  globalThis.fetch = (async (_url, options) => {
    calls.push(JSON.parse(String(options?.body)));
    return Response.json(copy([tracked("a"), tracked("b", calls.length === 1 ? 8 : 9)], 3));
  }) as typeof fetch;
  try {
    assert.equal(await prepareRelationWrite(snapshot, rows, [remove("a")]), snapshot);
    assert.equal(await prepareRelationWrite(snapshot, rows, [{ target: "relation", action: "create" }]), snapshot);
    assert.equal((await prepareRelationWrite(snapshot, rows, swap)).version, 3);
    assert.deepEqual(calls, [{ expected_version: 2, entity_ids: [], relation_ids: ["b"] }]);
    await assert.rejects(prepareRelationWrite(snapshot, rows, [remove("b")]), /workspace_conflict/);
    await assert.rejects(prepareRelationWrite(snapshot, rows, [remove("missing")]), /workspace_conflict/);
    assert.equal(calls.length, 2);
  } finally { globalThis.fetch = original; }
});

test("a concurrent change after checkout stops a pending removal before PUT", async () => {
  const original = globalThis.fetch;
  const operations = [remove("a")];
  const methods: string[] = [];
  const changed = { ...tracked("a"), dirty: true, document: row("a", 3) };
  globalThis.fetch = (async (_url, options) => {
    methods.push(options?.method ?? "GET");
    return Response.json(methods.length === 1 ? copy([tracked("a")], 3) : copy([changed], 4));
  }) as typeof fetch;
  try {
    const prepared = await prepareRelationWrite(copy([]), [row("a")], operations);
    await assert.rejects(stageEditingWorkspace(prepared, operations), /workspace_conflict/);
    assert.deepEqual(methods, ["POST", "GET"]);
  } finally { globalThis.fetch = original; }
});

test("moving a tied zero position swaps only adjacent siblings, without changing other types or directions", () => {
  const rows = [row("a"), row("b"), row("c"), row("d", 7),
    { ...row("in"), source_id: "someone", target_id: "work" }, { ...row("other"), type: "alternate" }];
  const positions = relationPeers(rows, "work");
  const group = positions.get("b")!;
  assert.deepEqual(group.siblings.map(item => item.id), ["a", "b", "c", "d"]);
  const changes = relationMove(group.siblings, group.index, -1);
  const staged = changes.map(op => ({ ...tracked(op.id!), document: row(op.id!, Number(op.patch![0].value)) }));
  assert.ok(staged.every(o => o.document.position >= 0));
  const after = relationWorkspaceItems(copy(staged), "work", rows);
  assert.deepEqual(relationPeers(after, "work").get("a")!.siblings.map(item => item.id), ["b", "a", "c", "d"]);
  assert.deepEqual(relationMove(group.siblings, 0, -1), []);
});

test("relation search includes localized names, aliases and peer identity", () => {
  const peer = { ...emptyEntity("agent"), title: "Artist", translations: { "zh-CN": { title: "歌手", aliases: ["乐手"] } } };
  const text = relationSearchText(row("a"), "peer-id", peer, "演唱");
  for (const needle of ["歌手", "artist", "乐手", "演唱", "peer-id", "credit"]) assert.ok(text.includes(needle));
});
