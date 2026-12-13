import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyEntity, type Entity } from "../src/components/catalog/api";
import type { Workspace, WorkspaceObject } from "../src/lib/api/collaboration";
import { canExpandRelease, loadReleaseChildren } from "../src/components/editor/releaseTreeData";

const entity = (kind: string, id: string, fields: Partial<Entity> = {}): Entity =>
  ({ ...emptyEntity(kind), id, title: id, version: 2, ...fields });
const object = (id: string, document: Entity | null, base: Entity | null = null): WorkspaceObject =>
  ({ id, target: "entity", document, base, committed: base, dirty: true, base_version: base?.version ?? 0 });
const copy = (...objects: WorkspaceObject[]): Workspace => ({
  id: "copy", version: 4, name: "edit", owner_id: "me", state: "active", members: [], objects,
  base_commit_id: null, head_commit_id: null, dirty_count: objects.length, pending_commits: 0, created_at: "", updated_at: "",
});
const subject = (work_id: string, role: string, position: number) => ({ work_id, role, position });
const content = (expression_id: string, position: number) => ({ expression_id, position, locator: {} });

// 以实际 fetch 入口检查只读契约、取消信号及分页参数；每次用后还原，避免影响其他副本测试。
async function read(parent: Entity, workspace: Workspace, reply: (query: URLSearchParams) => unknown,
  controller = new AbortController()) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url, options) => {
    const request = new URL(String(url));
    assert.equal(request.pathname, "/api/catalog/entities");
    assert.equal(options?.method ?? "GET", "GET");
    assert.equal(options?.signal, controller.signal);
    assert.equal(request.searchParams.get("limit"), "100");
    return Response.json(reply(request.searchParams));
  }) as typeof fetch;
  try { return await loadReleaseChildren(parent, workspace, controller.signal); }
  finally { globalThis.fetch = original; }
}

test("作品按角色展开同一发行，短页后继续查询且副本移出和新增优先于正式目录", async () => {
  const work = entity("work", "w");
  const first = entity("release", "r1", { subjects: [subject("w", "primary", 0), subject("w", "track_work", 2)] });
  const previous = entity("release", "r2", { subjects: [subject("w", "primary", 0)] });
  const changed = entity("release", "r2", { subjects: [subject("other", "primary", 0)] });
  const created = entity("release", "r3", { subjects: [subject("w", "supplement", 1)] });
  const offsets: number[] = [];
  const children = await read(work, copy(object("r2", changed, previous), object("r3", created)), query => {
    assert.equal(query.get("work_id"), "w");
    assert.equal(query.get("kind"), "release");
    const offset = Number(query.get("offset"));
    offsets.push(offset);
    return { items: offset ? [first] : [previous], has_more: !offset };
  });
  assert.deepEqual(offsets, [0, 100]);
  assert.deepEqual(children.map(child => [child.entity.id, child.role, child.position]),
    [["r1", "primary", 0], ["r3", "supplement", 1], ["r1", "track_work", 2]]);
  assert.equal(new Set(children.map(c => c.key)).size, 3);
});

test("子载体和子曲目只在直接父级出现，副本删除、移入和跨归属隔离生效", async () => {
  const release = entity("release", "r");
  const disc = entity("medium", "disc", { release_id: "r" });
  const part = entity("medium", "part", { release_id: "r", parent_id: "disc" });
  const track = entity("track", "t1", { medium_id: "disc", position: 1 });
  const second = entity("track", "t2", { medium_id: "disc", position: 2 });
  const nested = entity("track", "t3", { medium_id: "disc", parent_id: "t2" });
  const moved = entity("track", "t4", { medium_id: "disc", parent_id: "t2", position: 3 });
  const workspace = copy(object("t1", null, track), object("t4", { ...moved, parent_id: undefined }, moved),
    object("wrong", entity("medium", "wrong", { release_id: "other", parent_id: "disc" })));
  const top = await read(release, workspace, query => {
    assert.equal(query.get("release_id"), "r");
    return { items: [part, disc], has_more: false };
  });
  assert.deepEqual(top.map(row => row.entity.id), ["disc"]);
  const middle = await read(disc, workspace, query => {
    const isMedium = query.get("kind") === "medium";
    assert.equal(query.get(isMedium ? "parent_id" : "medium_id"), "disc");
    return { items: isMedium ? [part] : [track, moved, nested, second], has_more: false };
  });
  assert.deepEqual(middle.map(row => row.entity.id), ["part", "t2", "t4"]);
  const sub = await read(second, workspace, query => {
    assert.equal(query.get("parent_id"), "t2");
    return { items: [nested, moved], has_more: false };
  });
  assert.deepEqual(sub.map(row => row.entity.id), ["t3"]);
});

test("新曲目按表单收录位置展开重复录音，表达方式分批读取，副本对象不回查正式库", async () => {
  const track = entity("track", "new-track");
  const extra = Array.from({ length: 101 }, (_, i) => content("exp-" + i, i + 4));
  const current = { ...track, contents: [content("exp-0", 3), content("fresh", 1), content("removed", 2), ...extra] };
  const workspace = copy(object("new-track", track), object("fresh", entity("expression", "fresh")),
    object("removed", null, entity("expression", "removed")));
  const batches: number[] = [];
  const children = await read(current, workspace, query => {
    assert.equal(query.get("kind"), "expression");
    const ids = query.get("ids")!.split(",");
    assert.ok(ids.every(id => id.startsWith("exp-")));
    batches.push(ids.length);
    return { items: ids.reverse().map(id => entity("expression", id)), has_more: false };
  });
  assert.deepEqual(batches, [100, 1]);
  assert.deepEqual(children.slice(0, 3).map(c => [c.entity.id, c.position]), [["fresh", 1], ["exp-0", 3], ["exp-0", 4]]);
  assert.equal(children.length, 103);
  assert.equal(new Set(children.map(c => c.key)).size, 103);
  assert.equal(canExpandRelease(children[0].entity), false);
  assert.equal(canExpandRelease(track), true);
});

test("取消或后续页损坏时不展示半棵树，叶节点和无 ID 对象不发请求", async () => {
  const controller = new AbortController();
  const release = entity("release", "r");
  let calls = 0;
  await assert.rejects(read(release, copy(), () => {
    calls++;
    controller.abort();
    return { items: [], has_more: true };
  }, controller), { name: "AbortError" });
  assert.equal(calls, 1);
  await assert.rejects(read(release, copy(), query => query.get("offset") === "0"
    ? { items: [entity("medium", "disc", { release_id: "r" })], has_more: true }
    : { items: [] }), /invalid_response/);
  for (const parent of [emptyEntity("release"), entity("expression", "leaf")]) {
    assert.deepEqual(await read(parent, copy(), () => assert.fail("unexpected fetch")), []);
  }
});
