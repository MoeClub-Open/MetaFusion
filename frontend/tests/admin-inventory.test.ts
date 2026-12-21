import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_QUERY, PAGE_SIZE, equivalentValue, inventoryLanguage, inventoryAccess, inventoryParams, updateSelection } from "../src/app/admin/entityInventory";

test("核对原始语言和翻译键时保留原有区域码", () => {
  assert.match(inventoryLanguage("ja"), /\(ja\)$/);
  assert.match(inventoryLanguage("ja-JP"), /\(ja-JP\)$/);
  assert.equal(inventoryLanguage(""), "—");
});

test("全量库存默认包含终态实体，分页与服务端过滤一起传递", () => {
  assert.deepEqual(Object.fromEntries(inventoryParams(DEFAULT_QUERY)), { limit: String(PAGE_SIZE), offset: "0" });
  const second = inventoryParams({ q: "  拾光 & Ray ", kind: "track", state: "merged", page: 2 });
  assert.deepEqual(Object.fromEntries(second), {
    q: "拾光 & Ray", kind: "track", state: "merged", limit: String(PAGE_SIZE), offset: String(PAGE_SIZE),
  });
});

test("单项授权只查询有权查看的状态，恢复必须显式携带 deleted", () => {
  const access = (permissions: string[], state = "all") =>
    inventoryAccess({ id: "user", username: "user", permissions }, { ...DEFAULT_QUERY, state });
  for (const code of ["catalog.entity.delete", "catalog.entity.merge"]) {
    const view = access([code], "deleted");
    assert.deepEqual(view.states, ["active"]);
    assert.equal(view.path, "/catalog/entities?state=active&limit=50&offset=0");
  }
  assert.equal(access(["catalog.entity.restore"]).path, "/admin/catalog-entities?state=deleted&limit=50&offset=0");
  assert.deepEqual(access(["catalog.entity.restore", "catalog.entity.merge"]).states, ["active", "deleted"]);
  assert.equal(access(["catalog.lifecycle.manage"]).path, "/admin/catalog-entities?limit=50&offset=0");
  assert.equal(access(["catalog.entity.edit"]).path, "");
});

test("跨页对比保持勾选顺序，更新重复记录，取消选择不残留", () => {
  const a = { id: "a", version: 1 }, b = { id: "b", version: 3 }, c = { id: "c", version: 1 };
  const latest = { ...a, version: 2 };
  const selected = updateSelection([b], [a, c], ["a", "b"]);
  assert.deepEqual(selected, [b, a]);
  assert.deepEqual(updateSelection(selected, [latest, c], ["a", "b", "c"]), [b, latest]);
  assert.deepEqual(updateSelection(selected, [c], ["a"]), [a]);
  assert.deepEqual(updateSelection(selected, [b], []), []);
});

test("数据对比忽略对象键序，保留曲序与有意义的空值差异", () => {
  assert.equal(equivalentValue({ x: [{ a: 1, b: 2 }] }, { x: [{ b: 2, a: 1 }] }), true);
  assert.equal(equivalentValue(["1", "2"], ["2", "1"]), false);
  assert.equal(equivalentValue(false, 0), false);
  assert.equal(equivalentValue(0, undefined), false);
  assert.equal(equivalentValue(null, undefined), false);
  assert.equal(equivalentValue({}, []), false);
});
