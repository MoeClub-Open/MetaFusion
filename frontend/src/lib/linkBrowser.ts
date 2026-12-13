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

// 用实际版次信息和 UUID 尾部区分同名对象。时间有序 UUID 的前缀经常相同。
export function endpointHint(id: string, attributes?: Record<string, unknown>) {
  const detail = [attributes?.disambiguation, attributes?.edition_date]
    .find((value): value is string => typeof value === "string" && !!value.trim());
  return [detail, id.slice(-8)].filter(Boolean).join(" · ");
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
