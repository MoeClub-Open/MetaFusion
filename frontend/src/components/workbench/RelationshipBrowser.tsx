"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button, Checkbox, Input, Select, Table, type TableColumnsType } from "antd";
import { ArrowLeft, ArrowRight, ArrowUpRight, CornerDownRight, Network, RotateCcw } from "lucide-react";
import { title, type Entity } from "@/components/catalog/api";
import { FieldValue } from "@/components/catalog/TemplateAttributeSections";
import { useTitleDisplayOrder } from "@/hooks/useTitleDisplayOrder";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchApi } from "@/lib/api";
import { useAuth } from "@/lib/authContext";
import { can, canEditEntity, CATALOG_RELATION_EDIT } from "@/lib/permissions";
import { getFieldName, getKindName, getRelationName, resolveKindOptions, useDefinitions } from "@/lib/definitions";
import { edgeEditor, endpointHint, linksPath, PAGE_LENGTH, type DeskEdge, type LinkFilters } from "@/lib/linkBrowser";
import { validPartialISODate } from "@/lib/relationDirectory";
import { clampSearchQuery } from "@/lib/searchQuery";

type Subject = { id: string; label: string };
type Page = { subject_id: string; entities: Record<string, Entity>; items: DeskEdge[]; has_more: boolean };
const categories = ["ownership", "placement", "inclusion", "semantic", "reference"] as const;

/** 选对象时只读公开目录，搜索与当前检查对象分离，清空输入不影响正在查看的关系。 */
export function RelationshipExplorer() {
  const { t, locale } = useI18n();
  const { kinds } = useDefinitions();
  const order = useTitleDisplayOrder();
  const [query, setQuery] = useState("");
  const [choices, setChoices] = useState<Entity[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Subject>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setFailed(false);
    setChoices([]);
    const timer = setTimeout(async () => {
      const params = new URLSearchParams({ limit: "24" });
      if (query.trim()) params.set("q", clampSearchQuery(query.trim()));
      try {
        const result = await fetchApi<{ items: Entity[] }>(`/catalog/entities?${params}`, { signal });
        if (!signal.aborted) setChoices(result.items.filter(item => item.id));
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }, 240);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);
  return <div className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><Network className="size-5 text-primary" />{t("deskLinks.title")}</h2>
      <Select className="w-full sm:max-w-md" allowClear loading={loading} aria-label={t("catalog.searchEntity")}
        placeholder={t("catalog.searchEntity")} value={selected?.id} labelInValue={false}
        showSearch={{ filterOption: false, onSearch: setQuery }}
        notFoundContent={t(loading ? "common.loading" : failed ? "catalog.connectionError" : "catalog.empty")}
        options={choices.map(item => ({
          value: item.id!, label: [title(item, locale, order), getKindName(kinds, item.kind, locale), endpointHint(item.id!, item.attributes)].join(" · "),
        }))}
        labelRender={() => selected?.label}
        onChange={(id?: string) => {
          const item = choices.find(choice => choice.id === id);
          setSelected(id && item ? { id, label: title(item, locale, order) } : undefined);
          setQuery("");
        }} />
    </div>
    {selected ? <RelationshipBrowser subjectId={selected.id} subjectLabel={selected.label} /> :
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-line-strong px-5 py-12 text-center text-sm text-text-muted">
        <Network className="size-8 text-primary" aria-hidden />{t("deskLinks.start")}
        <div className="flex flex-wrap justify-center gap-2">
          {choices.slice(0, 5).map(item => <Button key={item.id} onClick={() => setSelected({ id: item.id!, label: title(item, locale, order) })}>
            <span className="max-w-40 truncate">{title(item, locale, order)}</span>
            <span className="text-xs text-text-muted">{getKindName(kinds, item.kind, locale)} · {item.id!.slice(-8)}</span>
          </Button>)}
        </div>
        {failed && <p role="alert">{t("catalog.connectionError")}</p>}
      </div>}
  </div>;
}

type BrowserProps = { subjectId: string; subjectLabel?: string };

export function RelationshipBrowser(props: BrowserProps) {
  return <LinkNavigator key={props.subjectId} {...props} />;
}

type Location = { entity: Subject; filters: LinkFilters; page: number };

/** 在当前面板沿边移动。返回时恢复上一层的服务端过滤条件和页码。 */
function LinkNavigator({ subjectId, subjectLabel }: BrowserProps) {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const order = useTitleDisplayOrder();
  const { definitions, kinds, relationshipRules } = useDefinitions();
  const [history, setHistory] = useState<Location[]>([]);
  const [current, setCurrent] = useState<Location>({ entity: { id: subjectId, label: subjectLabel ?? "" }, filters: {}, page: 1 });
  const { entity, filters, page } = current;
  const [result, setResult] = useState<{ path: string; data?: Page }>();
  const [retry, setRetry] = useState(0);
  const valid = !filters.asOf || validPartialISODate(filters.asOf);
  const path = linksPath(entity.id, filters, page);
  const data = valid && result?.path === path ? result.data : undefined;
  const loading = valid && result?.path !== path;
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const response = await fetchApi<Page>(path, { signal });
        if (response.subject_id !== entity.id || !Array.isArray(response.items)) throw new Error("invalid_response");
        if (!signal.aborted) setResult({ path, data: response });
      } catch {
        if (!signal.aborted) setResult({ path });
      }
    }, filters.asOf ? 320 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [entity.id, path, valid, filters.asOf, retry]);

  const label = (id: string) => {
    const entry = data?.entities[id];
    return entry ? title(entry, locale, order) || id : id;
  };
  const here = entity.label || label(entity.id);
  const follow = (id: string) => {
    setHistory([...history, { ...current, entity: { id: entity.id, label: here } }]);
    setCurrent({ entity: { id, label: label(id) }, filters: {}, page: 1 });
  };
  const change = (next: LinkFilters) => setCurrent({ entity, filters: { ...filters, ...next }, page: 1 });
  const endpoint = (id: string) => (
    <div className="min-w-0 text-xs">
      {id === entity.id ? <span className="font-medium break-all">{here}</span> :
        <button type="button" className="mf-focus inline-flex max-w-full items-center gap-1 text-left text-primary hover:underline"
          title={t("deskLinks.follow")} onClick={() => follow(id)}>
          <span className="break-all">{label(id)}</span><CornerDownRight className="size-3 shrink-0" aria-hidden />
        </button>}
      {data?.entities[id] && <div className="break-words text-text-muted" title={id}>
        {getKindName(kinds, data.entities[id].kind, locale)} · {endpointHint(id, data.entities[id].attributes)}
      </div>}
    </div>
  );
  const ruleName = (code: string) => getRelationName(definitions, code, true, locale, relationshipRules);
  const categoryName = (code: string) => code === "reference" ? t("relationView.reference") : t(`catalog.relationshipClass.${code}`);
  const expand = (row: DeskEdge) => {
    const target = edgeEditor(row);
    const editable = canEditEntity(user, data?.entities[target.id]) && (row.class !== "semantic" || can(user, CATALOG_RELATION_EDIT));
    return <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <code className="break-all">{row.rule_code}</code>
        <span className="text-text-muted">{t("catalog.position")} {row.position}</span>
        {row.role && <span>{row.role}</span>}
      </div>
      {row.field && <code className="break-all">{row.field}</code>}
      {row.via?.map(path => <div key={path}>{t("deskLinks.via")} <code className="break-all">{path}</code></div>)}
      {row.references?.map((ref, i) => <div key={i} className="flex flex-wrap gap-2">
        <code>{ref.field}</code>{endpoint(ref.entity_id)}
      </div>)}
      {Object.entries({ ...row.locator, ...row.attributes }).map(([code, value]) => (
        <div key={code} className="flex flex-wrap gap-2"><span className="text-text-muted">{getFieldName(definitions, code, locale)}</span>
          <FieldValue code={code} value={value} defs={definitions} locale={locale} resolveReferences={false} includeHidden />
        </div>
      ))}
      <div className="flex flex-wrap gap-3">
        {[...new Set([row.source_id, row.target_id])].map(id => <Link key={id} className="text-primary hover:underline" href={`/catalog/${id}`} target="_blank" rel="noopener noreferrer">
          {label(id)} <ArrowUpRight className="inline size-3" aria-hidden />
        </Link>)}
        {editable && <Link prefetch={false} target="_blank" rel="noopener noreferrer" href={target.href} className="font-medium text-primary hover:underline">
          {t("catalog.edit")} · {label(target.id)} · {t(target.section === "attributes" ? "catalog.attributes" : target.section === "relations" ? "editor.section.relations" : "catalog.structure")}
        </Link>}
      </div>
    </div>;
  };
  const columns: TableColumnsType<DeskEdge> = [
    { title: t("relationView.source"), key: "source", render: (_, row) => endpoint(row.source_id) },
    { title: t("editor.relation.addType"), key: "rule", width: "30%", render: (_, row) => (
      <div className="text-xs break-words">
        <div className="flex items-center gap-1"><ArrowRight className="size-3 shrink-0 text-text-muted" aria-hidden />{ruleName(row.rule_code)}</div>
        <span className="text-text-muted">{categoryName(row.class)} · {t(`relationView.${row.direction}`)}</span>
      </div>
    ) },
    { title: t("editor.relation.addTarget"), key: "target", render: (_, row) => endpoint(row.target_id) },
  ];
  const rules = relationshipRules.filter(rule => !filters.category || filters.category === rule.class);
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      {history.length > 0 && <Button size="small" icon={<ArrowLeft className="size-3" />} onClick={() => {
        setCurrent(history[history.length - 1]); setHistory(history.slice(0, -1));
      }}>{t("common.back")}</Button>}
      <Link className="min-w-0 truncate font-semibold text-primary hover:underline" target="_blank" rel="noopener noreferrer" href={`/catalog/${entity.id}`}>{here} <ArrowUpRight className="inline size-3" /></Link>
      <Button className="ml-auto" size="small" type="text" icon={<RotateCcw className="size-3.5" />} onClick={() => setCurrent({ entity, filters: {}, page: 1 })}>{t("catalog.emptyAction")}</Button>
    </div>
    <div className="grid gap-2" style={{gridTemplateColumns: "repeat(auto-fit,minmax(min(100%, 9rem),1fr))"}}>
      <Select allowClear value={filters.direction} placeholder={t("relationView.direction")} aria-label={t("relationView.direction")}
        onChange={direction => change({ direction })} options={["incoming","outgoing"].map(value => ({value, label: t(`relationView.${value}`)}))} />
      <Select allowClear value={filters.category} placeholder={t("deskLinks.category")} aria-label={t("deskLinks.category")}
        onChange={category => change({ category, rule: undefined })} options={categories.map(value => ({ value, label: categoryName(value) }))} />
      <Select allowClear showSearch={{ optionFilterProp: "label" }} value={filters.rule} placeholder={t("editor.relation.addType")} aria-label={t("editor.relation.addType")}
        popupMatchSelectWidth={false} onChange={rule => change({ rule })} options={rules.map(({ code }) => ({ value: code, label: ruleName(code) + " · " + code }))} />
      <Select allowClear value={filters.peer} placeholder={t("deskLinks.peer")} aria-label={t("deskLinks.peer")}
        onChange={peer => change({ peer })} options={resolveKindOptions(kinds).map(value => ({ value, label: getKindName(kinds, value, locale) }))} />
      <Input allowClear placeholder={t("relations.temporal.asOfPlaceholder")} aria-label={t("relations.temporal.asOf")} value={filters.asOf ?? ""}
        status={valid ? undefined : "error"} onChange={e => change({ asOf: e.target.value.trim() })} />
      <Checkbox checked={Boolean(filters.activeOnly)} onChange={e => change({ activeOnly: e.target.checked })}>{t("relations.temporal.activeOnly")}</Checkbox>
    </div>
    {!valid ? <div role="alert" className="text-sm text-danger">{t("deskLinks.dateError")}</div> :
      !loading && !data ? <div role="alert" className="flex items-center gap-3 text-sm text-danger">
        {t("editor.relation.loadFailed")}<Button onClick={() => { setResult(undefined); setRetry(retry + 1); }}>{t("common.retry")}</Button>
      </div> : <>
        <Table key={path} size="small" rowKey="key" columns={columns} tableLayout="fixed" loading={loading}
          locale={{ emptyText: loading ? t("common.loading") : t("editor.relation.none") }}
          expandable={{ expandedRowRender: expand, columnWidth: 36 }}
          dataSource={data?.items ?? []} pagination={false} />
        <div className="flex items-center justify-end gap-2 text-xs text-text-muted">
          {!!data?.items.length && <span>{t("catalog.showingPage", { start: (page - 1) * PAGE_LENGTH + 1, end: (page - 1) * PAGE_LENGTH + data.items.length })}</span>}
          <Button disabled={loading || page === 1} onClick={() => setCurrent({ ...current, page: page - 1 })}>{t("catalog.previous")}</Button>
          <Button disabled={!data?.has_more} onClick={() => setCurrent({ ...current, page: page + 1 })}>{t("catalog.next")}</Button>
        </div>
      </>}
  </div>;
}
