"use client";

import { useId, useMemo, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ArrowLeft, ArrowRight, LayoutGrid, Network, Search, Table2 } from "lucide-react";
import type { GraphLink, GraphNode } from "@/lib/api/catalog";
import { groupRelationSections } from "@/lib/relationFilters";
import { StaffCharacterSection, type StaffCredit } from "./StaffCharacterSection";
import { Select } from "@/components/ui/Select";
import { type Entity, type Relation, title } from "@/components/catalog/api";
import { EntityCover } from "@/components/common/EntityCover";
import { FieldValue } from "@/components/catalog/TemplateAttributeSections";
import { useI18n } from "@/i18n/I18nProvider";
import { useTitleDisplayOrder } from "@/hooks/useTitleDisplayOrder";
import { getFieldName, getKindName, getRelationName, useDefinitions } from "@/lib/definitions";
import { coverUrl } from "@/lib/cover";
import { isDistinctOriginalTitle } from "@/lib/titles";
import { ENTITY_KINDS } from "@/lib/kinds.generated";
import {
  filterRelationDirectoryTemporal,
  hasTemporalQualifiers,
  relationDirectoryRows,
  searchRelationRows,
  relationGraphSubset,
  validPartialISODate,
  type RelationDirectoryRow,
} from "@/lib/relationDirectory";
import { RelationFilterBar, useRelationFilter } from "./RelationFilterBar";

const BUCKET_COLLAPSED_LIMIT = 20;

const InteractiveRelationGraph = dynamic(
  () => import("@/components/graph/InteractiveRelationGraph").then((m) => m.InteractiveRelationGraph),
  { ssr: false },
);

export type RelationView = "cards" | "table" | "graph";
type GraphData = { nodes: GraphNode[]; links: GraphLink[]; centerEntityType: string };

/** 搜索、方向、时间与分面都归本组件。切换视图只替换结果区，筛选器保持挂载。 */
export function EntityRelationDirectory({ subjectId, relations, entities, groupOrder, graph, credits, view, onViewChange }: {
  subjectId: string;
  relations: Omit<Relation, "version">[];
  entities: Record<string, Entity>;
  groupOrder?: string[];
  graph: GraphData;
  credits?: StaffCredit[];
  view: RelationView;
  onViewChange: (view: RelationView) => void;
}) {
  const { t, tr, locale } = useI18n();
  const { definitions: defs, kinds, relationshipRules } = useDefinitions();
  const titleOrder = useTitleDisplayOrder();
  const searchId = useId();
  const asOfId = useId();
  const [search, setSearch] = useState("");
  const [direction, setDirection] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);
  const [asOfInput, setAsOfInput] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => relationDirectoryRows(subjectId, relations, entities), [subjectId, relations, entities]);
  const showTemporalControls = useMemo(() => hasTemporalQualifiers(rows) || activeOnly || Boolean(asOfInput.trim()), [rows, activeOnly, asOfInput]);
  const trimmedAsOf = asOfInput.trim();
  const asOfInvalid = Boolean(trimmedAsOf) && !validPartialISODate(trimmedAsOf);
  const effectiveAsOf = trimmedAsOf && !asOfInvalid ? trimmedAsOf : "";
  const temporalRows = useMemo(
    () => filterRelationDirectoryTemporal(rows, { activeOnly, asOf: effectiveAsOf }),
    [rows, activeOnly, effectiveAsOf],
  );
  const directions = useMemo(() => Array.from(new Set(rows.map((row) => row.direction))), [rows]);
  const filterRows = useMemo(() => {
    const labeled = temporalRows.filter((row) => !direction || row.direction === direction).map((row) => ({
      ...row,
      label: row.direction === "incoming" && row.type.startsWith("attribute:")
        ? t("relations.directory.referencedAs", { field: getRelationName(defs, row.type, true, locale, relationshipRules) })
        : getRelationName(defs, row.type, row.direction !== "incoming", locale, relationshipRules),
    }));
    return searchRelationRows(labeled, search);
  }, [temporalRows, direction, search, defs, locale, relationshipRules, t]);
  const filter = useRelationFilter(filterRows, groupOrder);
  const name = (entity: Entity | undefined, id: string) => entity ? title(entity, locale, titleOrder) || entity.title || id : id;
  const count = filter.visible.reduce((sum, row) => sum + row.records.length, 0);
  const filtered = Boolean(search.trim() || direction || activeOnly || effectiveAsOf || Object.keys(filter.selection).length);
  const graphOnly = !relations.length && graph.links.length > 0;
  const mode = graphOnly ? "graph" : view === "graph" && !graph.links.length ? "cards" : view;
  const { nodes, links, centerEntityType } = graph;
  // 默认保留完整的上下级结构。筛选后或在署名页，仅展示相应的关系记录。
  const exactGraph = filtered || Boolean(credits);
  const visibleGraph = useMemo(() => mode === "graph" && exactGraph
    ? relationGraphSubset(subjectId, filter.visible, nodes, links)
    : { nodes, links }, [mode, exactGraph, subjectId, filter.visible, nodes, links]);

  const { cardSections, cardCredits } = useMemo(() => {
    if (!credits?.length || mode !== "cards") return { cardSections: filter.sections, cardCredits: [] };
    const visibleIds = new Set(filter.visible.flatMap((row) => row.records.map((r) => r.id)));
    const cardCredits = credits.filter((credit) => visibleIds.has(credit.id));
    const cardIds = new Set(cardCredits.map((credit) => credit.id));
    // 非直接署名或第三方引用无法呈现为角色卡，仍保留其原始两端与限定属性。
    const remainder = filter.visible.map((row) => ({
      ...row, records: row.records.filter((r) => !r.id || !cardIds.has(r.id)),
    })).filter((row) => row.records.length);
    return { cardCredits, cardSections: groupRelationSections(remainder, filter.vocab) };
  }, [credits, mode, filter.visible, filter.sections, filter.vocab]);

  const directionLabels = {
    incoming: t("relationView.incoming"), outgoing: t("relationView.outgoing"), reference: t("relationView.reference"),
  };
  const reset = () => {
    setSearch("");
    setDirection("");
    setActiveOnly(false);
    setAsOfInput("");
    filter.setSelection({});
  };

  const endpoint = (id: string) => id === subjectId
    ? <span className="font-medium text-text-strong">{name(entities[id], id)}</span>
    : <Link href={`/catalog/${id}`} className="mf-focus text-primary hover:underline">{name(entities[id], id)}</Link>;

  const qualifiers = (records: RelationDirectoryRow["records"]) => records.map((record, index) => {
    const fields = Object.entries(record.attributes || {}).filter(([code, value]) =>
      value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length) && !defs?.fields?.[code]?.hidden);
    if (!fields.length) return null;
    return <dl key={record.id || index} className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-text-body">
      {fields.map(([code, value]) => <div key={code} className="min-w-0 flex flex-wrap gap-x-1">
        <dt className="text-text-muted">{getFieldName(defs, code, locale)}:</dt>
        <dd className="m-0 min-w-0 break-words"><FieldValue code={code} defs={defs} locale={locale}
          value={defs?.fields?.[code]?.type === "entity" && typeof value === "string" && entities[value]
            ? { id: value, title: name(entities[value], value) } : value} /></dd>
      </div>)}
    </dl>;
  }).filter(Boolean);

  return <div className="min-w-0 space-y-4">
    {!graphOnly && <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t("relationView.switch")} className="flex flex-wrap gap-0.5 rounded-control border border-line bg-surfaceSubtle p-0.5">
          {([
            ["cards", LayoutGrid, t("relations.directory.view")],
            ["table", Table2, t("relationView.table")],
            ["graph", Network, t("entity.page.viewGraph")],
          ] as const).map(([key, Icon, label]) => key !== "graph" || graph.links.length ? (
            <button key={key} type="button" aria-pressed={mode === key} onClick={() => onViewChange(key)}
              className={`mf-focus inline-flex cursor-pointer items-center gap-1 rounded px-2 min-h-9 sm:min-h-8 text-xs font-medium transition-colors ${mode === key
                ? "bg-surface text-primary shadow-xs" : "text-text-muted hover:text-text-strong hover:bg-surfaceHover"}`}>
              <Icon aria-hidden className="size-3.5" />{label}
            </button>
          ) : null)}
        </div>
        <label htmlFor={searchId} className="flex min-h-10 min-w-0 flex-1 basis-52 items-center gap-2 rounded-control border border-line bg-surface px-3 py-1.5 focus-within:border-primary">
          <Search className="h-3.5 w-3.5 shrink-0 text-text-muted" aria-hidden="true" />
          <span className="sr-only">{t("relations.directory.search")}</span>
          <input id={searchId} type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder={t("relations.directory.search")} className="w-full min-w-0 !border-0 !bg-transparent !p-0 text-xs sm:text-sm outline-none" />
        </label>
        {(directions.length > 1 || direction) && <Select
          aria-label={t("relationView.direction")} fullWidth={false} className="text-xs"
          options={[{ value: "", label: t("relationView.anyDirection") }, ...directions.map((d) => ({ value: d, label: directionLabels[d] }))]}
          value={direction} onChange={setDirection}
        />}
      </div>
      {showTemporalControls && <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setActiveOnly((prev) => !prev)} aria-pressed={activeOnly}
          className={`rounded-control border px-2.5 py-1 text-xs transition-colors cursor-pointer ${activeOnly ? "border-primary bg-primary text-primary-foreground font-medium" : "border-line bg-surfaceSubtle text-text-body hover:border-primary/40"}`}>
          {t("relations.temporal.activeOnly")}
        </button>
        <label htmlFor={asOfId} className={`inline-flex items-center gap-1.5 rounded-control border bg-surfaceSubtle px-2.5 py-1 text-xs ${asOfInvalid ? "border-danger text-danger" : "border-line text-text-muted"}`}>
          <span>{t("relations.temporal.asOf")}</span>
          <input id={asOfId} type="text" inputMode="numeric" value={asOfInput} onChange={(event) => setAsOfInput(event.target.value)}
            aria-invalid={asOfInvalid || undefined} placeholder={t("relations.temporal.asOfPlaceholder")}
            className={`w-36 !border-0 !bg-transparent !p-0 font-mono text-xs outline-none ${asOfInvalid ? "text-danger" : "text-text-strong"}`} />
        </label>
      </div>}
      <RelationFilterBar facets={filter.facets} selection={filter.selection} onToggle={filter.toggle} />
      <div className="flex items-center justify-between gap-2 text-xs text-text-muted">
        <p role="status">{mode === "graph" && !exactGraph
          ? t("relationView.graphContext")
          : t("relations.directory.count", { count: filter.visible.length, records: count })}</p>
        {(filtered || asOfInvalid) && <button type="button" onClick={reset} className="mf-focus shrink-0 cursor-pointer text-primary hover:underline">
          {t("work.detail.clearFilters")}
        </button>}
      </div>
    </div>}
    {!filter.visible.length && !graphOnly && <p className="text-sm text-text-muted" role="status">{t("relations.filterEmpty")}</p>}
    {mode === "graph" && visibleGraph.links.length > 0 && (
      <InteractiveRelationGraph embedded height="clamp(360px, 60dvh, 620px)"
        centerEntityId={subjectId} centerEntityType={centerEntityType}
        directoryScope={graphOnly ? undefined : exactGraph ? "filtered" : "context"}
        orientation={["release", "medium", "track"].includes(centerEntityType) ? "release" : centerEntityType === "agent" ? "agent" : "work"}
        nodes={visibleGraph.nodes} links={visibleGraph.links} />
    )}
    {mode === "table" && count > 0 && (
      <div className="mf-focus max-h-[65dvh] overflow-auto rounded-control border border-line" role="region" tabIndex={0} aria-label={t("relationView.table")}>
        <table className="w-full min-w-[36rem] table-fixed text-left text-xs text-text-body">
          <thead className="sticky top-0 z-10 bg-surfaceSubtle text-text-muted">
            <tr>
              <th scope="col" className="w-20 px-3 py-2 font-medium">{t("relationView.direction")}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t("relationView.source")}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t("catalog.relationType")}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t("editor.relation.addTarget")}</th>
              <th scope="col" className="px-3 py-2 font-medium">{t("catalog.attributes")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {filter.visible.flatMap((row) => row.records.map((r, index) => {
              const fields = qualifiers([r]);
              return <tr key={r.id || `${row.key}:${index}`} className="break-words align-top hover:bg-surfaceHover">
                <td className="px-3 py-2 text-text-muted">{directionLabels[row.direction]}</td>
                <td className="px-3 py-2">{endpoint(r.source_id)}</td>
                <td className="px-3 py-2">{getRelationName(defs, r.type, true, locale, relationshipRules)}</td>
                <td className="px-3 py-2">{endpoint(r.target_id)}</td>
                <td className="px-3 py-2">{fields.length ? fields : <span className="text-text-faint">—</span>}</td>
              </tr>;
            }))}
          </tbody>
        </table>
      </div>
    )}
    {cardCredits.length > 0 && <StaffCharacterSection sharedFilters credits={cardCredits} />}
    {mode === "cards" && cardSections.map((section) => <section key={section.key} className="space-y-3">
      <h3 className="border-b border-line pb-1.5 text-sm font-semibold text-text-strong">{section.label}</h3>
      {section.types.map((type) => {
        const byKind = new Map<string, typeof type.rows>();
        for (const row of type.rows) byKind.set(row.kind, [...(byKind.get(row.kind) || []), row]);
        const kindOrder = (kind: string) => { const index = (ENTITY_KINDS as readonly string[]).indexOf(kind); return index < 0 ? ENTITY_KINDS.length : index; };
        return Array.from(byKind).sort(([left], [right]) => kindOrder(left) - kindOrder(right)).map(([kind, entries]) => {
          const kindName = kind ? getKindName(kinds, kind, locale, tr(`catalog.kind.${kind}`, kind)) : t("relations.directory.unknown");
          const bucketKey = `${type.type}:${kind}`;
          const limited = !search.trim() && !expanded.has(bucketKey);
          const shown = limited ? entries.slice(0, BUCKET_COLLAPSED_LIMIT) : entries;
          return <div key={bucketKey} className="space-y-2">
            <h4 className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-text-body">
              <span className="font-semibold text-text-strong">{type.label}</span>
              <span className="rounded bg-surfaceSubtle px-1.5 py-0.5 text-[11px] text-text-muted border border-line-subtle">{kindName}</span>
              <span className="text-[11px] font-mono tabular-nums text-text-faint">{entries.length}</span>
            </h4>
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {shown.map((row) => {
                const label = name(row.entity, row.entityId);
                const thumb = coverUrl(row.entity);
                const quals = qualifiers(row.records);
                return <li key={row.key} className="min-w-0 flex items-start gap-2.5 rounded-control border border-line-subtle bg-surfaceSubtle/60 hover:border-primary/40 px-2.5 py-2 transition-colors">
                  {thumb ? (
                    <Link href={`/catalog/${row.entityId}`} tabIndex={-1} aria-hidden="true"
                      className="block w-9 h-11 shrink-0 overflow-hidden rounded border border-line-subtle bg-background/50">
                      <EntityCover key={row.entityId} src={thumb} title={label} id={row.entityId} alt="" compact
                        imgClassName="h-full w-full object-contain" className="h-full w-full" />
                    </Link>
                  ) : (
                    <span aria-hidden="true" className="w-7 h-7 mt-0.5 shrink-0 rounded border border-line-subtle bg-background/60 grid place-items-center text-text-faint">
                      {row.direction === "incoming" ? (
                        <ArrowLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-success" />
                      ) : (
                        <ArrowRight className="w-3.5 h-3.5 text-primary" />
                      )}
                    </span>
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-baseline gap-1.5 min-w-0">
                      {thumb && (
                        <span aria-hidden="true" className="font-mono text-[11px] shrink-0 text-text-faint">
                          {row.direction === "incoming" ? "←" : row.direction === "reference" ? "⇢" : "→"}
                        </span>
                      )}
                      <Link href={`/catalog/${row.entityId}`} className="min-w-0 break-words text-xs sm:text-sm font-semibold leading-snug text-text-strong hover:text-primary">
                        {label}
                      </Link>
                    </div>
                    {row.label !== type.label && <p className="text-[11px] font-medium text-primary">{row.label}</p>}
                    {row.entity && isDistinctOriginalTitle(row.entity.title, label) && (
                      <p className="break-words text-[11px] text-text-muted line-clamp-1">{row.entity.title}</p>
                    )}
                    {row.direction === "reference" && row.records[0]?.target_id && (
                      <p className="text-[11px] text-text-muted">
                        {type.label} → <Link className="text-primary hover:underline" href={`/catalog/${row.records[0].target_id}`}>{name(row.target, row.records[0].target_id)}</Link>
                      </p>
                    )}
                    {quals.length > 0 && <div className="pt-0.5 space-y-0.5">{quals}</div>}
                  </div>
                </li>;
              })}
            </ul>
            {!search.trim() && entries.length > BUCKET_COLLAPSED_LIMIT && <button type="button" className="rounded-control border border-line px-2.5 py-1 text-xs text-primary hover:bg-surfaceSubtle cursor-pointer"
              aria-expanded={!limited} onClick={() => setExpanded((previous) => { const next = new Set(previous); if (next.has(bucketKey)) next.delete(bucketKey); else next.add(bucketKey); return next; })}>
              {t(limited ? "relations.directory.more" : "relations.directory.less", { count: entries.length - shown.length })}
            </button>}
          </div>;
        });
      })}
    </section>)}
  </div>;
}
