import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeEditor, endpointHint, linksPath, type DeskEdge } from "../src/lib/linkBrowser";

test("同名关系端点显示版次和短 ID，未知日期不作推断", () => {
  assert.equal(endpointHint("id-64ce8c23", { edition_date: "2018-01-01" }), "2018-01-01 · 64ce8c23");
  assert.equal(endpointHint("id-30f07430", { edition_date: {} }), "30f07430");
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
