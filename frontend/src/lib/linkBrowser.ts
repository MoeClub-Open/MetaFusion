import type { RelationshipLink } from "./catalogRelationships";
import type { RelationshipRule } from "./definitions";

export type DeskEdge = RelationshipLink & {
  class: RelationshipRule["class"];
  direction: "incoming" | "outgoing";
  locator?: Record<string, unknown>;
  role?: string;
  references?: { field: string; entity_id: string }[];
};

export type LinkFilters = {
  direction?: DeskEdge["direction"];
  category?: DeskEdge["class"];
  peer?: string;
  rule?: string;
  activeOnly?: boolean;
  asOf?: string;
};

export const PAGE_LENGTH = 25;

export type LinkSubject = { id: string; label: string; kind?: string };
type Visit = { entity: LinkSubject; filters: LinkFilters; page: number };
type Trail = { visits: Visit[]; index: number };
type Navigation =
  | { type: "follow"; target: LinkSubject; currentLabel: string; currentKind?: string }
  | { type: "jump"; index: number }
  | { type: "filter"; patch: LinkFilters }
  | { type: "clear" }
  | { type: "page"; page: number };

export function startTrail(entity: LinkSubject): Trail {
  return { visits: [{ entity, filters: {}, page: 1 }], index: 0 };
}

/** 每次访问单独保存视图。A → B → A 的两个 A 可以有不同筛选与页码。 */
export function navigateTrail({ visits, index }: Trail, action: Navigation): Trail {
  if (action.type === "jump") {
    const next = action.index;
    return { visits, index: Number.isInteger(next) && visits[next] ? next : index };
  }
  const current = visits[index];
  if (action.type === "follow") {
    // 仅沿新关系跳转时舍弃前进记录。检查面板的起点没有标题，离开时补上已解析的名称。
    const previous = { ...current, entity: { ...current.entity, label: action.currentLabel } };
    if (action.currentKind) previous.entity.kind = action.currentKind;
    return {
      visits: [...visits.slice(0, index), previous, { entity: action.target, filters: {}, page: 1 }],
      index: index + 1,
    };
  }
  const next = visits.slice();
  next[index] = action.type === "page"
    ? { ...current, page: action.page }
    : { ...current, filters: action.type === "clear" ? {} : { ...current.filters, ...action.patch }, page: 1 };
  return { visits: next, index };
}

// 用界面实际显示的名称判重，避免不同语言的同名条目无法区分。
export function duplicateTitles(labels: Iterable<string>) {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
  }
  return duplicates;
}

// 版次与短 ID 分开排版。时间有序 UUID 的前缀经常相同。
export function endpointHint(id: string, attributes?: Record<string, unknown>) {
  const detail = [attributes?.disambiguation, attributes?.edition_date]
    .find((value): value is string => typeof value === "string" && !!value.trim());
  return { detail, shortId: id.slice(-8) };
}

// 所有类别都在服务端过滤后分页，不能把公开详情的 300 条预览当完整数据。
export function linksPath(subjectId: string, filters: LinkFilters, page: number) {
  const query = new URLSearchParams({ limit: String(PAGE_LENGTH), offset: String((page - 1) * PAGE_LENGTH) });
  if (filters.direction) query.set("direction", filters.direction);
  if (filters.category) query.set("classes", filters.category);
  if (filters.peer) query.set("peer_kinds", filters.peer);
  if (filters.rule) query.set("rule_codes", filters.rule);
  if (filters.activeOnly) query.set("active_only", "true");
  if (filters.asOf) query.set("as_of", filters.asOf);
  return `/catalog/entities/${encodeURIComponent(subjectId)}/links?${query}`;
}

// ownership、placement 从父指向子，外键在子对象。inclusion 和字段引用由来源对象持有。
// 以事实归属而非当前浏览方向决定编辑入口，第三方 via 引用也遵循同一规则。
export function edgeEditor(edge: DeskEdge) {
  const id = edge.class === "ownership" || edge.class === "placement" ? edge.target_id : edge.source_id;
  const section = edge.class === "semantic" ? "relations" : edge.class === "reference" ? "attributes" : "structure";
  const query = new URLSearchParams({ edit: "1", section });
  if (edge.class === "semantic") query.set("relation", edge.key);
  return { id, section, href: `/catalog/${encodeURIComponent(id)}?${query}` };
}
