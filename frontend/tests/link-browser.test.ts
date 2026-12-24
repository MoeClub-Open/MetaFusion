import { test } from "node:test";
import assert from "node:assert/strict";
import { duplicateTitles, edgeEditor, endpointHint, linksPath, navigateTrail, startTrail, type DeskEdge } from "../src/lib/linkBrowser";

test("经过循环路径可跳回同名起点，前进后保留每次访问的过滤条件和页码", () => {
  const a = { id: "a", label: "同名" };
  const b = { id: "b", label: "同名" };
  const filters = { peer: "expression", activeOnly: true, asOf: "2025-03" };
  let trail = startTrail({ id: a.id, label: "" });
  trail = navigateTrail(trail, { type: "filter", patch: filters });
  trail = navigateTrail(trail, { type: "page", page: 4 });
  trail = navigateTrail(trail, { type: "follow", target: b, currentLabel: a.label });
  assert.deepEqual(trail.visits[trail.index], { entity: b, filters: {}, page: 1 });
  trail = navigateTrail(trail, { type: "filter", patch: { direction: "incoming" } });
  trail = navigateTrail(trail, { type: "follow", target: a, currentLabel: b.label });
  trail = navigateTrail(trail, { type: "page", page: 2 });
  const snapshot = trail;
  trail = navigateTrail(trail, { type: "jump", index: 0 });
  assert.deepEqual(trail.visits[trail.index], { entity: a, filters, page: 4 });
  trail = navigateTrail(trail, { type: "clear" });
  assert.deepEqual(trail.visits[0], { entity: a, filters: {}, page: 1 });
  assert.equal(snapshot.visits[0].page, 4);
  trail = navigateTrail(trail, { type: "jump", index: 1 });
  assert.deepEqual(trail.visits[trail.index], { entity: b, filters: { direction: "incoming" }, page: 1 });
  trail = navigateTrail(trail, { type: "jump", index: 2 });
  assert.deepEqual(trail.visits[trail.index], { entity: a, filters: {}, page: 2 });
});

test("同名作品和发行版分别保留加载后解析出的实体种类", () => {
  const start = startTrail({ id: "a", label: "" });
  const trail = navigateTrail(start, {
    type: "follow", currentLabel: "Ray", currentKind: "work", target: { id: "b", label: "Ray", kind: "release" },
  });
  assert.deepEqual(trail.visits.map(v => v.entity.kind), ["work", "release"]);
  assert.deepEqual(start.visits[0].entity, { id: "a", label: "" });
});

test("回退后改筛选重置页码，沿新关系跳转才舍弃原前进记录", () => {
  const start = startTrail({ id: "a", label: "A" });
  const follow = navigateTrail(start, { type: "follow", target: { id: "b", label: "B" }, currentLabel: "A" });
  let trail = navigateTrail(follow, { type: "jump", index: 0 });
  trail = navigateTrail(trail, { type: "page", page: 3 });
  trail = navigateTrail(trail, { type: "filter", patch: { direction: "outgoing" } });
  assert.equal(trail.visits[0].page, 1);
  assert.equal(trail.visits[1].entity.id, "b");
  trail = navigateTrail(trail, { type: "follow", target: { id: "c", label: "C" }, currentLabel: "A" });
  assert.deepEqual(trail.visits.map(visit => visit.entity.id), ["a", "c"]);
  for (const index of [-1, 2, 0.5]) {
    assert.deepEqual(navigateTrail(trail, { type: "jump", index }), trail);
  }
});

test("同名关系端点显示版次和短 ID，未知日期不作推断", () => {
  assert.deepEqual([...duplicateTitles(["Ray", "夜航", "Ray", "Ray"])], ["Ray"]);
  assert.deepEqual(endpointHint("id-64ce8c23", { edition_date: "2018-01-01" }), { detail: "2018-01-01", shortId: "64ce8c23" });
  assert.deepEqual(endpointHint("id-30f07430", { edition_date: {} }), { detail: undefined, shortId: "30f07430" });
  assert.equal(endpointHint("id", { disambiguation: "初回版", edition_date: "2020" }).detail, "初回版");
});

test("关系浏览器在服务端按方向、类别、规则、种类、时间过滤并分页", () => {
  const path = linksPath("a", { direction: "incoming", category: "semantic", rule: "relation:includes", peer: "work", asOf: "2020-01", activeOnly: true }, 3);
  assert.deepEqual(Object.fromEntries(new URL(path, "https://example.org").searchParams), {
    limit: "25", offset: "50", direction: "incoming", classes: "semantic", rule_codes: "relation:includes",
    peer_kinds: "work", as_of: "2020-01", active_only: "true",
  });
  assert.equal(linksPath("a", {}, 1), "/catalog/entities/a/links?limit=25&offset=0");
});

test("后台定位到持有事实的对象，第三方字段引用不改变归属", () => {
  const edge: DeskEdge = { key: "rel", class: "semantic", direction: "incoming", source_id: "a", target_id: "b",
    rule_code: "relation:includes", position: 2, via: ["attributes.credit"] };
  assert.equal(edgeEditor(edge).href, "/catalog/a?edit=1&section=relations&relation=rel");
  for (const category of ["ownership", "placement"] as const) {
    assert.equal(edgeEditor({ ...edge, class: category }).href, "/catalog/b?edit=1&section=structure");
  }
  assert.equal(edgeEditor({ ...edge, class: "inclusion" }).href, "/catalog/a?edit=1&section=structure");
  assert.equal(edgeEditor({ ...edge, class: "reference" }).href, "/catalog/a?edit=1&section=attributes");
});
