import { mapLimit, type Entity } from "@/components/catalog/api";
import { fetchApi } from "@/lib/api/client";
import type { Workspace } from "@/lib/api/collaboration";
import { normalizeEditorEntity } from "@/lib/catalogCommits";

export type ReleaseChild = {
  key: string;
  entity: Entity;
  position?: number;
  role?: string;
};

const pageSize = 100;

export function canExpandRelease(entity: Entity): boolean {
  // 即使没有收录，曲目也可能是章节或分段曲目的父节点。
  return !!entity.id && ["work", "release", "medium", "track"].includes(entity.kind);
}

/** 按正式目录的页宽前进。可见性复查后可能返回短页，不能据此认定已经读完。 */
async function readPages(filters: Record<string, string>, signal: AbortSignal) {
  const query = new URLSearchParams({ ...filters, limit: String(pageSize) });
  const entities: Entity[] = [];
  for (let offset = 0; ; offset += pageSize) {
    signal.throwIfAborted();
    query.set("offset", String(offset));
    const response = await fetchApi<{ items: Entity[]; has_more: boolean }>(`/catalog/entities?${query}`, { signal });
    signal.throwIfAborted();
    if (!Array.isArray(response?.items) || typeof response.has_more !== "boolean" ||
        response.items.some(item => !item?.id || item.kind !== filters.kind)) {
      throw new Error("invalid_response: catalog.entities");
    }
    entities.push(...response.items);
    if (!response.has_more) return entities;
  }
}

// release_id 和 medium_id 会返回该归属下的所有层级。子载体、子曲目只能出现在其直接父级下。
function directChild(parent: Entity, child: Partial<Entity>): boolean {
  switch (parent.kind) {
    case "work":
      return child.kind === "release" && !!child.subjects?.some(subject => subject.work_id === parent.id);
    case "release":
      return child.kind === "medium" && child.release_id === parent.id && !child.parent_id;
    case "medium":
      if (child.kind === "medium") return child.parent_id === parent.id && child.release_id === parent.release_id;
      return child.kind === "track" && child.medium_id === parent.id && !child.parent_id;
    case "track":
      return child.kind === "track" && child.parent_id === parent.id && child.medium_id === parent.medium_id;
    default:
      return false;
  }
}

/** 只读展开一层。父节点来自当前表单或上一层投影，不能用较早的签出快照覆盖未保存的收录。 */
export async function loadReleaseChildren(parent: Entity, workspace: Workspace, signal: AbortSignal): Promise<ReleaseChild[]> {
  signal.throwIfAborted();
  const id = parent.id;
  if (!id || !canExpandRelease(parent)) return [];
  const tracked = new Map(workspace.objects.filter(o => o.target === "entity").map(o => [o.id, o]));
  const owner = tracked.get(id);
  if (owner && !owner.document) return [];

  // 新建对象在正式目录中没有子级，但可以引用已存在的录音。
  const queries: Record<string, string>[] = [];
  if (!owner || owner.base !== null) {
    switch (parent.kind) {
      case "work": queries.push({ kind: "release", work_id: id }); break;
      case "release": queries.push({ kind: "medium", release_id: id }); break;
      case "medium": queries.push({ kind: "medium", parent_id: id }, { kind: "track", medium_id: id }); break;
      case "track": queries.push({ kind: "track", parent_id: id }); break;
    }
  }
  const contents = parent.kind === "track" ? parent.contents ?? [] : [];
  const expressions = new Set(contents.map(entry => entry.expression_id).filter(Boolean));
  const ids = [...expressions].filter(expr => !tracked.has(expr));
  for (let start = 0; start < ids.length; start += pageSize) {
    queries.push({ kind: "expression", ids: ids.slice(start, start + pageSize).join(",") });
  }

  const candidates = new Map<string, Entity>();
  const relevant = (key: string, child: Partial<Entity>) => key !== id &&
    (child.kind === "expression" ? expressions.has(key) : directChild(parent, child));
  const pages = await mapLimit(queries, 4, query => readPages(query, signal));
  signal.throwIfAborted();
  for (const page of pages) {
    for (const child of page) {
      // 副本快照是完整文档。先排除所有已签出的正式对象，再按最新归属投影，才能同时处理移入、移出和删除。
      if (child.id && !tracked.has(child.id) && relevant(child.id, child)) candidates.set(child.id, child);
    }
  }
  for (const [key, object] of tracked) {
    if (!object.document || !relevant(key, object.document)) continue;
    const entity = normalizeEditorEntity(object.document);
    candidates.set(key, { ...entity, id: key, version: object.base_version });
  }

  const children: ReleaseChild[] = [];
  for (const [key, entity] of candidates) {
    if (entity.kind === "release") {
      // 同一发行可以用不同角色多次列出同一作品，角色也是发行对象主键的一部分。
      for (const { work_id, role, position } of entity.subjects) {
        if (work_id === id) children.push({ key: `${key}:${role}`, entity, role, position });
      }
    } else if (entity.kind !== "expression") {
      children.push({ key, entity, position: entity.position });
    }
  }
  // 同一录音可被多次收录。仅请求时按 ID 去重，展示时按位置逐条恢复。
  for (const [index, { expression_id, position }] of contents.entries()) {
    const entity = candidates.get(expression_id);
    // 主表单尚未保存时位置可暂时重复，附加原始行序以免产生重复的树节点键。
    if (entity?.kind === "expression") children.push({ key: `${expression_id}:${position}:${index}`, entity, position });
  }
  const order: Record<string, number> = { release: 0, medium: 1, track: 2, expression: 3 };
  return children.sort((a, b) => order[a.entity.kind] - order[b.entity.kind] ||
    (a.position ?? 0) - (b.position ?? 0) || a.key.localeCompare(b.key));
}
