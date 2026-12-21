import type { Entity } from "@/components/catalog/api";
import { checkoutWorkspace, type Workspace, type WorkspaceOperation } from "@/lib/api/collaboration";
import { fetchApi } from "@/lib/api/client";
import { loadEntityRelationships, type EntityLinksPage } from "@/lib/catalogRelationships";

export interface EditorRelation {
  id: string;
  version: number;
  /** 从工作副本基线派生，只用于区分撤销新增与删除正式关系。 */
  workspaceCreated?: boolean;
  type: string;
  source_id: string;
  target_id: string;
  position?: number;
  attributes?: Record<string, any>;
}

// 当前端点由编辑器入口校验。正式关系要求对端也处于活动状态。
export function canRemoveRelation(row: EditorRelation, canWrite: boolean, canDelete: boolean, peerState: string | undefined): boolean {
  return row.workspaceCreated ? canWrite : canDelete && peerState === "active";
}

/** 编辑器只操作直接语义关系。排序与副本投影需要完整的同类同向集合，分批读取，不预签出。 */
export function loadEditorRelations(subjectId: string, signal: AbortSignal) {
  return loadEntityRelationships(subjectId, (offset) => fetchApi<EntityLinksPage>(
    `/catalog/entities/${encodeURIComponent(subjectId)}/links?classes=semantic&limit=100&offset=${offset}`, { signal },
  ));
}

export function relationWorkspaceItems(current: Workspace, entityId: string, mainRelations: EditorRelation[]) {
  // 第三方在限定属性中被引用时也能读到这条关系，但它并非当前对象的反向关系。
  const direct = (r: EditorRelation) => r.source_id === entityId || r.target_id === entityId;
  const projected = new Map(mainRelations.filter(direct).map((relation) => [relation.id, relation]));
  for (const object of current.objects) {
    if (object.target !== "relation") continue;
    projected.delete(object.id);
    const relation = object.document as unknown as EditorRelation | null;
    if (relation && direct(relation)) {
      projected.set(object.id, { ...relation, id: object.id, version: object.base_version,
        workspaceCreated: object.base === null && object.base_version === 0 });
    }
  }
  return [...projected.values()].sort((a, b) => (a.position || 0) - (b.position || 0) || a.id.localeCompare(b.id));
}

export async function checkoutRelationObjects(current: Workspace, relationIds: string[], signal?: AbortSignal): Promise<Workspace> {
  for (let offset = 0; offset < relationIds.length; offset += 100) {
    signal?.throwIfAborted();
    current = await checkoutWorkspace(current.id, {
      expected_version: current.version, entity_ids: [], relation_ids: relationIds.slice(offset, offset + 100),
    }, signal);
  }
  signal?.throwIfAborted();
  return current;
}

/** 用用户开始操作时的副本版本签出。正式关系在浏览后有过修改时，不能将旧表单套到新版本上。 */
export async function prepareRelationWrite(
  snapshot: Workspace, rows: EditorRelation[], operations: WorkspaceOperation[], signal?: AbortSignal,
) {
  const tracked = new Set(snapshot.objects.filter((o) => o.target === "relation").map((o) => o.id));
  const missing = new Set(operations.flatMap((op) =>
    op.target === "relation" && op.id && !tracked.has(op.id) ? [op.id] : []));
  if (!missing.size) return snapshot;
  const expected = new Map(rows.map((r) => [r.id, r.version]));
  for (const id of missing) {
    if (!expected.get(id)) throw new Error("workspace_conflict");
  }
  const checked = await checkoutRelationObjects(snapshot, [...missing], signal);
  for (const id of missing) {
    const object = checked.objects.find((o) => o.id === id && o.target === "relation");
    if (!object?.document || object.base_version !== expected.get(id) || object.dirty) {
      throw new Error("workspace_conflict");
    }
  }
  return checked;
}

export function relationPeers(items: EditorRelation[], subjectId: string) {
  const groups = new Map<string, EditorRelation[]>();
  for (const r of items) {
    const key = r.type + "|" + (r.source_id === subjectId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const positions = new Map<string, { siblings: EditorRelation[]; index: number }>();
  for (const siblings of groups.values()) {
    siblings.forEach((r, index) => positions.set(r.id, { siblings, index }));
  }
  return positions;
}

/** 保持组内位置顺序。相同位置（常见于旧数据的 0）只推进必要的后续记录，避免负数或跳过同组多项。 */
export function relationMove(siblings: EditorRelation[], index: number, delta: -1 | 1): WorkspaceOperation[] {
  if (!siblings[index] || !siblings[index + delta]) return [];
  const start = Math.min(index, index + delta);
  const ordered = [...siblings];
  [ordered[start], ordered[start + 1]] = [ordered[start + 1], ordered[start]];
  const operations: WorkspaceOperation[] = [];
  let previous = start > 0 ? siblings[start - 1].position ?? 0 : -1;
  for (let i = start; i < ordered.length; i++) {
    const row = ordered[i];
    const position = Math.max(siblings[i].position ?? 0, previous + Number(i > 0 && ordered[i - 1].id.localeCompare(row.id) > 0));
    if (position !== (row.position ?? 0)) {
      operations.push({ target: "relation", action: "update", id: row.id, patch: [{ path: "/position", value: position }] });
    } else if (i > start + 1) break;
    previous = position;
  }
  return operations;
}

export function relationSearchText(row: EditorRelation, peerId: string, peer: Entity | undefined, label: string) {
  const names = Object.values(peer?.translations ?? {}).flatMap((text) =>
    [text.title, ...(text.aliases ?? []), ...(text.nonofficial_aliases ?? [])]);
  return [row.type, label, row.id, peerId, peer?.title, ...names].join(" ").toLocaleLowerCase();
}
