import { fetchApi } from "./api/client";
import type { EntityAsOfResponse, TemporalAgentFact } from "./api/temporal";
import {
  loadEntityRelationships,
  type EntityLinksPage,
  type EntityRelationships,
  type RelationshipRecord,
} from "./catalogRelationships";
import { edgeEditor } from "./linkBrowser";
import { title } from "@/components/catalog/api";
import type { TranslateFn } from "@/i18n/I18nProvider";
import { getTermName, type DynamicDefinitions } from "./definitions";

export const RELEASE_RESPONSIBILITIES = ["published_by", "operated_by"] as const;
export type ReleaseResponsibility = typeof RELEASE_RESPONSIBILITIES[number];
export type ReleaseAgentFact = TemporalAgentFact & { editHref?: string };

function isResponsibility(rel: RelationshipRecord, releaseId: string) {
  return rel.class === "semantic" && rel.source_id === releaseId &&
    RELEASE_RESPONSIBILITIES.some((type) => rel.type === type);
}

/** 请求失败时端点和其他关系仍可用，但截断的职责必须隐藏。 */
export function withoutReleaseResponsibilities(preview: EntityRelationships): EntityRelationships {
  return { ...preview, items: preview.items.filter((rel) => !isResponsibility(rel, preview.subject_id)) };
}

/** 只有预览截断时才补读这两种职责。按关系 ID 保留同一主体的不同地区、时间和职位。 */
export async function completeReleaseResponsibilities(
  preview: EntityRelationships,
  signal?: AbortSignal,
  readPage = (path: string) => fetchApi<EntityLinksPage>(path, { signal }),
): Promise<EntityRelationships> {
  if (!preview.truncated) return preview;
  const id = preview.subject_id;
  const complete = await loadEntityRelationships(id, (offset) => {
    const query = new URLSearchParams({
      classes: "semantic", direction: "outgoing",
      rule_codes: RELEASE_RESPONSIBILITIES.map((type) => `relation:${type}`).join(","),
      limit: "100", offset: String(offset),
    });
    return readPage(`/catalog/entities/${encodeURIComponent(id)}/links?${query}`);
  });
  // 服务器可能在两次读取之间修改或移除关系，不能把预览中的旧职责并回去。
  return {
    ...preview,
    items: [...withoutReleaseResponsibilities(preview).items, ...complete.items],
    entities: { ...preview.entities, ...complete.entities },
  };
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** 历史视图只接受时点接口按有效期和范围计算出的事实，不能回填当前关系。 */
export function releaseAgentFacts(
  type: ReleaseResponsibility,
  snapshot: Pick<EntityAsOfResponse, "publishers" | "operators"> | null,
  current: EntityRelationships | null,
  locale: string,
  titleOrder: string[],
  editable: boolean,
): ReleaseAgentFact[] {
  if (snapshot) return type === "published_by" ? snapshot.publishers : snapshot.operators;
  if (!current) return [];
  return current.items.filter((rel) => rel.type === type && isResponsibility(rel, current.subject_id)).map((rel) => {
    const agent = current.entities[rel.target_id];
    const attrs = rel.attributes || {};
    return {
      agent_id: rel.target_id,
      title: agent ? title(agent, locale, titleOrder) : "",
      relation_id: rel.id,
      source_origin: "relation",
      role: text(attrs.role),
      credit_role: text(attrs.credit_role),
      region: text(attrs.region),
      platform: text(attrs.platform),
      channel: text(attrs.channel),
      valid_from: text(attrs.valid_from),
      valid_to: text(attrs.valid_to),
      begin_date: text(attrs.begin_date),
      end_date: text(attrs.end_date),
      ended: attrs.ended === true,
      earliest_date: text(attrs.earliest_date),
      latest_date: text(attrs.latest_date),
      date_precision: text(attrs.date_precision),
      editHref: editable ? edgeEditor({ ...rel, class: "semantic", key: rel.id, direction: "outgoing" }).href : undefined,
    };
  });
}

/** valid_to 为开区间，end_date 包含当天；已结束但日期不详时不得声称仍在持续。 */
export function responsibilityInterval(fact: TemporalAgentFact, openEnd: string, ended: string) {
  const from = fact.valid_from || fact.begin_date;
  const to = fact.valid_to || fact.end_date;
  if (!from && !to) return fact.ended ? ended : "";
  const right = fact.end_date && !fact.valid_to ? "]" : ")";
  return `[${from || "?"}..${to || (fact.ended ? "?" : openEnd)}${right}`;
}

/** 署名卡片和详情用相同的限定条件区分同名主体。 */
export function responsibilityScope(
  fact: TemporalAgentFact,
  defs: DynamicDefinitions | null | undefined,
  locale: string,
  t: TranslateFn,
) {
  return [
    fact.region && `${t("temporal.filterRegion")} ${fact.region}`,
    fact.platform && `${t("temporal.filterPlatform")} ${fact.platform}`,
    fact.channel && `${t("temporal.channelLabel")} ${fact.channel}`,
    responsibilityInterval(fact, t("temporal.presentOpenEnd"), t("relations.temporal.ended")),
    fact.earliest_date && `${t("temporal.earliestDateLabel")} ${fact.earliest_date}`,
    fact.latest_date && `${t("temporal.latestDateLabel")} ${fact.latest_date}`,
    fact.date_precision && `${t("temporal.datePrecisionLabel")} ${getTermName(defs, "date_precision", fact.date_precision, locale)}`,
  ].filter(Boolean).join(" · ");
}
