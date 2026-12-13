import { test } from "node:test";
import assert from "node:assert/strict";
import { canvasBranches, optionsForPeer, relationEndpoints, type CanvasEdge } from "../src/components/editor/canvasEdges";

const edge = (id: string, peerId: string, forward: boolean): CanvasEdge => ({
  peerId, forward, r: { id, version: 1, type: "includes", ...relationEndpoints("center", peerId, forward) },
});

test("关系画布按当前页的对端分组，平行边和反向边分别保留原始记录", () => {
  const rows = [edge("a", "peer-1", true), edge("b", "peer-2", true), edge("c", "peer-1", false), edge("d", "peer-1", true)];
  const branches = canvasBranches(rows);
  assert.deepEqual(branches.map((branch) => branch.peerId), ["peer-1", "peer-2"]);
  assert.deepEqual(branches[0].edges.map(({ r }) => r.id), ["a", "c", "d"]);
  assert.equal(branches[0].edges[1].r, rows[2].r);
  assert.deepEqual(rows.map(({ r }) => r.id), ["a", "b", "c", "d"]);
  assert.deepEqual(canvasBranches(rows.slice(1, 2)), [{ peerId: "peer-2", edges: [rows[1]] }]);
  assert.deepEqual(canvasBranches([]), []);
});

test("从画布锁定对端后仅保留兼容的双向选项，缺少实体种类时不放宽限制", () => {
  const choices = [
    { code: "includes", forward: true, targetKinds: ["work"] },
    { code: "includes", forward: false, targetKinds: ["collection", "work"] },
    { code: "composed_by", forward: true, targetKinds: ["agent"] },
  ];
  assert.equal(optionsForPeer(choices), choices);
  assert.deepEqual(optionsForPeer(choices, "work"), choices.slice(0, 2));
  assert.deepEqual(optionsForPeer(choices, "collection"), [choices[1]]);
  assert.deepEqual(optionsForPeer(choices, ""), []);
});

test("创建连线时按用户选定方向写入端点", () => {
  assert.deepEqual(relationEndpoints("work", "agent", true), { source_id: "work", target_id: "agent" });
  assert.deepEqual(relationEndpoints("work", "collection", false), { source_id: "collection", target_id: "work" });
});
