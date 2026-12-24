"use client";

import Link from "next/link";
import { useEffect, useReducer, useRef, useState } from "react";
import { Button, Checkbox, Dropdown, Input, Select, Table, type TableColumnsType } from "antd";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronRight, CornerDownRight, Ellipsis, RotateCcw } from "lucide-react";
import { EntryHint } from "./EntryHint";
import { title, type Entity } from "@/components/catalog/api";
import { FieldValue } from "@/components/catalog/TemplateAttributeSections";
import { useTitleDisplayOrder } from "@/hooks/useTitleDisplayOrder";
import { useI18n } from "@/i18n/I18nProvider";
import { fetchApi } from "@/lib/api";
import { useAuth } from "@/lib/authContext";
import { canEditEntity, canUseRelationEditor } from "@/lib/permissions";
import { getFieldName, getKindName, getRelationName, resolveKindOptions, useDefinitions } from "@/lib/definitions";
import {
  duplicateTitles, edgeEditor, linksPath, navigateTrail, PAGE_LENGTH, startTrail,
  type DeskEdge, type LinkFilters, type LinkSubject,
} from "@/lib/linkBrowser";
import { validPartialISODate } from "@/lib/relationDirectory";
import { clampSearchQuery } from "@/lib/searchQuery";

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
  const [selected, setSelected] = useState<LinkSubject>();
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
  const names = choices.map(item => title(item, locale, order) || item.id!);
  const duplicates = duplicateTitles(names);
  const choiceLabel = (item: Entity, index: number) => <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 text-left whitespace-normal">
    <span className="min-w-0 flex-auto [overflow-wrap:anywhere]">{names[index]}</span>
    <span className="text-xs text-text-muted">{getKindName(kinds, item.kind, locale)}</span>
    {duplicates.has(names[index]) && <EntryHint id={item.id!} attributes={item.attributes} />}
  </span>;
  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="sr-only">{t("deskLinks.title")}</h2>
      <Select className="w-full sm:flex-1" allowClear loading={loading} aria-label={t("deskLinks.search")}
        placeholder={t("deskLinks.search")} value={selected?.id} virtual={false}
        showSearch={{ filterOption: false, onSearch: setQuery }}
        notFoundContent={t(loading ? "common.loading" : failed ? "catalog.connectionError" : "catalog.empty")}
        options={choices.map((item, i) => ({ value: item.id!, label: choiceLabel(item, i) }))}
        labelRender={() => selected?.label}
        onChange={(id?: string) => {
          const item = choices.find(choice => choice.id === id);
          setSelected(id && item ? { id, label: title(item, locale, order) } : undefined);
          setQuery("");
        }} />
    </div>
    {selected ? <RelationshipBrowser subjectId={selected.id} subjectLabel={selected.label} /> :
      <div className="divide-y divide-line-subtle text-sm">
        {choices.slice(0, 5).map((item, i) => <button type="button" key={item.id}
          className="mf-focus flex min-h-11 w-full cursor-pointer items-center gap-3 px-2 py-2 hover:bg-surfaceHover"
          onClick={() => setSelected({ id: item.id!, label: names[i] })}>
          {choiceLabel(item, i)}<ChevronRight className="size-4 shrink-0 text-text-muted" aria-hidden />
        </button>)}
        {failed && <p role="alert">{t("catalog.connectionError")}</p>}
      </div>}
  </div>;
}

type BrowserProps = { subjectId: string; subjectLabel?: string };

export function RelationshipBrowser(props: BrowserProps) {
  return <LinkNavigator key={props.subjectId} {...props} />;
}

/** 在当前面板沿边移动。每次访问都可以从历史中恢复，切换搜索起点时重新开始。 */
function LinkNavigator({ subjectId, subjectLabel }: BrowserProps) {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const order = useTitleDisplayOrder();
  const { definitions, kinds, relationshipRules } = useDefinitions();
  const [{ visits, index }, navigate] = useReducer(navigateTrail, { id: subjectId, label: subjectLabel ?? "" }, startTrail);
  const { entity, filters, page } = visits[index];
  const location = useRef<HTMLAnchorElement>(null);
  const previousIndex = useRef(index);
  const panel = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    // 桌面端的检查抽屉也可能很窄，按实际面板宽度决定是否合并关系列。
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 560));
    observer.observe(panel.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    // 从较长表格的末端跳转时，把焦点带回当前条目。首次打开面板或输入筛选时不抢焦点。
    if (previousIndex.current !== index) location.current?.focus();
    previousIndex.current = index;
  }, [index]);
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
  const here = data?.entities[entity.id] ? label(entity.id) : entity.label || entity.id;
  const duplicates = duplicateTitles(Object.keys(data?.entities ?? {}).map(label));
  const currentKind = data?.entities[entity.id]?.kind ?? entity.kind;
  const follow = (id: string) => navigate({
    type: "follow", target: { id, label: label(id), kind: data?.entities[id]?.kind }, currentLabel: here, currentKind,
  });
  const change = (patch: LinkFilters) => navigate({ type: "filter", patch });
  const jump = (index: number) => navigate({ type: "jump", index });
  const visitName = (i: number) => {
    const { label, id, kind } = visits[i].entity;
    return [label, kind && getKindName(kinds, kind, locale), id.slice(-8)].filter(Boolean).join("\n");
  };
  const crumb = (i: number) => (
    <li className="flex min-w-0 max-w-[25%] items-center gap-1">
      <button type="button" className="mf-focus min-w-0 py-1 text-left text-text-body hover:text-primary hover:underline"
        aria-label={visitName(i)} title={visitName(i)} onClick={() => jump(i)}>
        <span className="block truncate">{visits[i].entity.label}</span>
        <code className="block truncate text-[11px] text-text-muted">{visits[i].entity.id.slice(-8)}</code>
      </button>
      <ChevronRight className="size-3 shrink-0 text-text-muted" aria-hidden />
    </li>
  );
  const endpoint = (id: string) => (
    <div className="min-w-0 text-[13px]">
      {id === entity.id ? <span className="font-medium [overflow-wrap:anywhere]">{here}</span> :
        <button type="button" className="mf-focus inline-flex max-w-full items-center gap-1 text-left text-primary hover:underline"
          title={t("deskLinks.follow")} onClick={event => { event.stopPropagation(); follow(id); }}>
          <span className="min-w-0 [overflow-wrap:anywhere]">{label(id)}</span><CornerDownRight className="size-3 shrink-0" aria-hidden />
        </button>}
      {data?.entities[id] && <div className="flex flex-wrap gap-x-2 break-words text-xs text-text-muted" title={id}>
        {getKindName(kinds, data.entities[id].kind, locale)}
        {duplicates.has(label(id)) && <EntryHint id={id} attributes={data.entities[id].attributes} />}
      </div>}
    </div>
  );
  const ruleName = (code: string) => getRelationName(definitions, code, true, locale, relationshipRules);
  const categoryName = (code: string) => code === "reference" ? t("relationView.reference") : t(`catalog.relationshipClass.${code}`);
  const expand = (row: DeskEdge) => {
    const target = edgeEditor(row);
    const subject = data?.entities[target.id];
    const editable = row.class === "semantic" ? canUseRelationEditor(user, subject) : canEditEntity(user, subject);
    return <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text-muted">{categoryName(row.class)}</span>
        {row.position > 0 && <span className="text-text-muted">{t("catalog.position")} {row.position}</span>}
        {row.role && <span>{row.role}</span>}
      </div>
      {row.field && <span className="break-words">{getFieldName(definitions, row.field, locale)}</span>}
      {row.via?.map(path => <div key={path}>{t("deskLinks.via")} <code className="break-all">{path}</code></div>)}
      {row.references?.map((ref, i) => <div key={i} className="flex flex-wrap gap-2">
        <span>{getFieldName(definitions, ref.field, locale)}</span>{endpoint(ref.entity_id)}
      </div>)}
      {Object.entries({ ...row.locator, ...row.attributes }).map(([code, value]) => (
        <div key={code} className="flex flex-wrap gap-2"><span className="text-text-muted">{getFieldName(definitions, code, locale)}</span>
          <FieldValue code={code} value={value} defs={definitions} locale={locale} resolveReferences={false} includeHidden />
        </div>
      ))}
      <div className="flex flex-wrap gap-3">
        {[...new Set([row.source_id, row.target_id])].map(id => <Link key={id} className="text-primary hover:underline" href={`/catalog/${id}`} target="_blank" rel="noopener noreferrer">
          {label(id)} {duplicates.has(label(id)) && <code>{id.slice(-8)}</code>} <ArrowUpRight className="inline size-3" aria-hidden />
        </Link>)}
        {editable && <Link prefetch={false} target="_blank" rel="noopener noreferrer" href={target.href} className="font-medium text-primary hover:underline [overflow-wrap:anywhere]"
          title={t(target.section === "attributes" ? "catalog.attributes" : target.section === "relations" ? "editor.section.relations" : "catalog.structure")}>
          {t("deskLinks.edit", { name: label(target.id) })} <ArrowUpRight className="inline size-3" aria-hidden />
        </Link>}
      </div>
    </div>;
  };
  // 窄屏保留关系的实际方向与两端，第三方属性引用也不能简化成“当前对象 → 对端”。
  const columns: TableColumnsType<DeskEdge> = narrow ? [
    { title: t("editor.relation.addType"), key: "edge", render: (_, row) => (
      <div className="space-y-1 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{ruleName(row.rule_code)}</span>
          <span className="text-xs text-text-muted">{t(`relationView.${row.direction}`)}</span>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2">
          <div className="min-w-0"><span className="sr-only">{t("relationView.source")}</span>{endpoint(row.source_id)}</div>
          <ArrowRight className="mt-0.5 size-3.5 text-text-muted" aria-hidden />
          <div className="min-w-0"><span className="sr-only">{t("editor.relation.addTarget")}</span>{endpoint(row.target_id)}</div>
        </div>
      </div>
    ) },
  ] : [
    { title: t("relationView.source"), key: "source", render: (_, row) => endpoint(row.source_id) },
    { title: t("editor.relation.addType"), key: "rule", width: "30%", render: (_, row) => (
      <div className="text-xs break-words">
        <div className="flex items-center gap-1"><ArrowRight className="size-3 shrink-0 text-text-muted" aria-hidden />{ruleName(row.rule_code)}</div>
        <span className="text-text-muted">{t(`relationView.${row.direction}`)}</span>
      </div>
    ) },
    { title: t("editor.relation.addTarget"), key: "target", render: (_, row) => endpoint(row.target_id) },
  ];
  const rules = relationshipRules.filter(rule => !filters.category || filters.category === rule.class);
  return <div ref={panel} className="min-w-0 space-y-3">
    <nav aria-label={t("deskLinks.path")} className="@container flex flex-wrap items-center gap-2">
      {visits.length > 1 && <div className="flex gap-1">
        <Button disabled={index === 0} aria-label={t("common.back")} title={index ? visitName(index - 1) : t("common.back")}
          icon={<ArrowLeft className="size-4" />} onClick={() => jump(index - 1)} />
        <Button disabled={index === visits.length - 1} aria-label={t("deskLinks.forward")}
          title={index < visits.length - 1 ? visitName(index + 1) : t("deskLinks.forward")}
          icon={<ArrowRight className="size-4" />} onClick={() => jump(index + 1)} />
      </div>}
      {/* 在窄抽屉里单独成行；长路径保留起点、上一跳与当前对象，中间节点按访问顺序收起。 */}
      <ol className={`flex min-w-0 flex-1 items-center gap-1 text-sm ${visits.length > 1 ? "@max-2xl:order-last @max-2xl:basis-full" : ""}`}>
        {index > 0 && crumb(0)}
        {index > 2 && <li className="flex shrink-0 items-center gap-1">
          <Dropdown trigger={["click"]} menu={{
            style: { maxHeight: "50vh", overflowY: "auto" },
            items: visits.slice(1, index - 1).map(({ entity }, i) => ({
              key: String(i + 1),
              label: <span className="flex max-w-[min(18rem,70vw)] items-center gap-2" title={visitName(i + 1)}>
                <span className="truncate">{entity.label}</span>
                <code className="ml-auto text-xs text-text-muted">{entity.id.slice(-8)}</code>
              </span>,
            })),
            onClick: ({ key }) => jump(Number(key)),
          }}>
            <Button type="text" size="small" aria-label={t("deskLinks.moreSteps")} title={t("deskLinks.moreSteps")}
              icon={<Ellipsis className="size-4" />} />
          </Dropdown>
          <ChevronRight className="size-3 text-text-muted" aria-hidden />
        </li>}
        {index > 1 && crumb(index - 1)}
        <li className="min-w-0 flex-1" aria-live="polite">
          <Link ref={location} className="mf-focus inline-flex max-w-full items-center gap-1 align-middle font-semibold text-primary hover:underline"
            target="_blank" rel="noopener noreferrer" href={`/catalog/${entity.id}`} aria-current="location" title={`${here}\n${entity.id}`}>
            <span className="min-w-0">
              <span className="block [overflow-wrap:anywhere]">{here}</span>
              <span className="flex flex-wrap gap-x-2 text-xs font-normal text-text-muted">
                {currentKind && getKindName(kinds, currentKind, locale)}
                {duplicates.has(here) && <code>{entity.id.slice(-8)}</code>}
              </span>
            </span>
            <ArrowUpRight className="size-3 shrink-0" aria-hidden />
          </Link>
        </li>
      </ol>
      {Object.values(filters).some(Boolean) && <Button className="ml-auto" size="small" type="text" icon={<RotateCcw className="size-3.5" />}
        onClick={() => navigate({ type: "clear" })}>{t("catalog.emptyAction")}</Button>}
    </nav>
    <div className="grid gap-2" style={{gridTemplateColumns: "repeat(auto-fit,minmax(min(100%, 9rem),1fr))"}}>
      <Select allowClear value={filters.direction} placeholder={t("relationView.direction")} aria-label={t("relationView.direction")}
        onChange={direction => change({ direction })} options={["incoming","outgoing"].map(value => ({value, label: t(`relationView.${value}`)}))} />
      <Select allowClear value={filters.category} placeholder={t("deskLinks.category")} aria-label={t("deskLinks.category")}
        onChange={category => change({ category, rule: undefined })} options={categories.map(value => ({ value, label: categoryName(value) }))} />
      <Select allowClear showSearch={{ optionFilterProp: ["label", "value"] }} value={filters.rule} placeholder={t("editor.relation.addType")} aria-label={t("editor.relation.addType")}
        popupMatchSelectWidth={false} onChange={rule => change({ rule })} options={rules.map(({ code }) => ({ value: code, label: ruleName(code) }))} />
      <Select allowClear value={filters.peer} placeholder={t("deskLinks.peer")} aria-label={t("deskLinks.peer")}
        onChange={peer => change({ peer })} options={resolveKindOptions(kinds).map(value => ({ value, label: getKindName(kinds, value, locale) }))} />
      <Input allowClear placeholder={t("relations.temporal.asOf")} title={t("relations.temporal.asOfPlaceholder")} aria-label={t("relations.temporal.asOf")} value={filters.asOf ?? ""}
        status={valid ? undefined : "error"} onChange={e => change({ asOf: e.target.value.trim() })} />
      <Checkbox checked={Boolean(filters.activeOnly)} onChange={e => change({ activeOnly: e.target.checked })}>{t("relations.temporal.activeOnly")}</Checkbox>
    </div>
    {!valid ? <div role="alert" className="text-sm text-danger">{t("deskLinks.dateError")}</div> :
      !loading && !data ? <div role="alert" className="flex items-center gap-3 text-sm text-danger">
        {t("editor.relation.loadFailed")}<Button onClick={() => { setResult(undefined); setRetry(retry + 1); }}>{t("common.retry")}</Button>
      </div> : <>
        <Table key={path} size="small" rowKey="key" columns={columns} tableLayout="fixed" loading={loading}
          locale={{ emptyText: loading ? t("common.loading") : t("editor.relation.none") }}
          rowClassName="cursor-pointer" expandable={{ expandedRowRender: expand, expandRowByClick: true, columnWidth: 36 }}
          dataSource={data?.items ?? []} pagination={false} />
        {(page > 1 || data?.has_more) && <div className="flex flex-wrap items-center justify-end gap-2 text-xs text-text-muted">
          {!!data?.items.length && <span>{t("catalog.showingPage", { start: (page - 1) * PAGE_LENGTH + 1, end: (page - 1) * PAGE_LENGTH + data.items.length })}</span>}
          <Button disabled={loading || page === 1} onClick={() => navigate({ type: "page", page: page - 1 })}>{t("catalog.previous")}</Button>
          <Button disabled={!data?.has_more} onClick={() => navigate({ type: "page", page: page + 1 })}>{t("catalog.next")}</Button>
        </div>}
      </>}
  </div>;
}
