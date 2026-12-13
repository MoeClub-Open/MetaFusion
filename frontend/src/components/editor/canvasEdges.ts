import type { EditorRelation } from "./relationDesk";

export type CanvasEdge = {
  r: EditorRelation;
  peerId: string;
  forward: boolean;
};

/** 仅分组当前页。相同题名不合并，同一对端的平行边和反向边按记录 ID 分开操作。 */
export function canvasBranches(rows: readonly CanvasEdge[]) {
  const groups = new Map<string, CanvasEdge[]>();
  for (const row of rows) {
    const group = groups.get(row.peerId);
    if (group) group.push(row);
    else groups.set(row.peerId, [row]);
  }
  return Array.from(groups, ([peerId, edges]) => ({ peerId, edges }));
}

/** 反向选项的 targetKinds 也是相对于编辑对象的「对端」，非原始三元组的 target。 */
export function optionsForPeer<T extends { targetKinds: readonly string[] }>(options: T[], pinnedKind?: string) {
  return pinnedKind === undefined ? options : options.filter((o) => o.targetKinds.includes(pinnedKind));
}

/** 两个端点始终独立于画布布局和显示语言，只有选择的关系方向能交换两端。 */
export function relationEndpoints(subjectId: string, peerId: string, forward: boolean) {
  return forward ? { source_id: subjectId, target_id: peerId } : { source_id: peerId, target_id: subjectId };
}
