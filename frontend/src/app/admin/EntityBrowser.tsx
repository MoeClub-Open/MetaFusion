"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Button, Drawer, Grid, Input, Select, Table, Tag, type TableColumnsType } from "antd";
import { Columns3, GitCompareArrows, Plus, RefreshCw, Search, X } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import { getFieldName, getKindName, resolveKindOptions, useDefinitions } from "@/lib/definitions";
import { fetchApi } from "@/lib/api";
import { useAuth } from "@/lib/authContext";
import { can, CATALOG_ENTITY_EDIT } from "@/lib/permissions";
import { languageNativeName } from "@/lib/languages";
import { endpointHint } from "@/lib/linkBrowser";
import { searchInputLimitProps } from "@/lib/searchQuery";
import { FieldValue } from "@/components/catalog/TemplateAttributeSections";
import {
  DEFAULT_QUERY, PAGE_SIZE, inventoryAccess, updateSelection, type InventoryQuery, type InventoryRecord,
} from "./entityInventory";
import { InventoryInspector } from "./InventoryInspector";

type Page = { items: InventoryRecord[]; total: number; has_more: boolean };
type BrowserProps = {
  active: boolean;
  query: InventoryQuery;
  onQuery: (query: InventoryQuery) => void;
  onMerge: (source: string, target?: string) => void;
};

export function EntityBrowser({ active, query, onQuery, onMerge }: BrowserProps) {
  const { t, tr, locale } = useI18n();
  const { user } = useAuth();
  const { states, state, path } = inventoryAccess(user, query);
  const { definitions, kinds } = useDefinitions();
  const { xl } = Grid.useBreakpoint();
  const [search, setSearch] = useState(query.q);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<Page>();
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<InventoryRecord[]>([]);
  const [preview, setPreview] = useState<string>();
  const [extra, setExtra] = useState<string[]>(["language"]);
  const refreshPage = () => setRefresh((value) => value + 1);
  const focused = data?.items.find((row) => row.id === preview);
  const comparing = preview === "compare" && selected.length === 2;
  const records = comparing ? selected : focused ? [focused] : [];
  // 已选记录可能来自另一页。复用当前数据解析结构引用，不为每行额外发起详情请求。
  const known = new Map([...selected, ...(data?.items ?? [])].map((row) => [row.id, row]));
  const titles = new Map<string, number>();
  for (const row of known.values()) titles.set(row.title, (titles.get(row.title) ?? 0) + 1);
  const hint = (row: InventoryRecord) => (titles.get(row.title) ?? 0) > 1 ? endpointHint(row.id, row.attributes) : "";
  const close = () => setPreview(undefined);
  const kindName = (code: string) => getKindName(kinds, code, locale, tr("catalog.kind." + code, code));
  const statusName = (state: string) => state === "active" ? t("admin.entities.stateActive") : tr("catalog.state." + state, state);
  const filter = (change: Partial<InventoryQuery>) => onQuery({ ...query, page: 1, ...change });

  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setFailed(false);
    setPreview(undefined);
    if (!path) return;
    fetchApi<Page>(path, { signal: controller.signal })
      .then((page) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(page.items) || !Number.isFinite(page.total) || typeof page.has_more !== "boolean") throw new Error("invalid_response");
        setData(page);
        setSelected((rows) => updateSelection(rows, page.items, rows.map((row) => row.id)));
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [path, refresh]);

  // 动态列跟随 definitions，不展开后台隐藏字段；隐藏值仍可在原始记录中核查。
  const fieldOptions = useMemo(() => Object.entries(definitions?.fields ?? {})
    .filter(([, field]) => field.enabled && !field.hidden)
    .map(([code]) => ({ label: getFieldName(definitions, code, locale), value: "field:" + code }))
    .sort((a, b) => a.label.localeCompare(b.label, locale)), [definitions, locale]);
  const options = [
    { label: t("catalog.originalLanguage"), value: "language" },
    { label: t("admin.browser.id"), value: "id" },
    ...fieldOptions,
  ];
  const labels = new Map(options.map(({ value, label }) => [value, label]));
  const dynamic = extra.filter((key) => labels.has(key));
  const columns: TableColumnsType<InventoryRecord> = [
    {
      key: "title", title: t("admin.entities.colTitle"),
      render: (_, row) => <button type="button" aria-expanded={focused?.id === row.id}
        className="mf-focus block w-full cursor-pointer text-left font-medium break-words text-text-strong hover:text-primary"
        onClick={() => setPreview(row.id === preview ? undefined : row.id)}>
        <span className="line-clamp-2" title={row.title}>{row.title || row.id}</span>
        {hint(row) && <span className="block truncate text-xs font-normal text-text-muted" title={row.id}>{hint(row)}</span>}
      </button>,
    },
    { key: "kind", title: t("admin.entities.colKind"), width: 112, render: (_, row) => kindName(row.kind) },
    { key: "state", title: t("admin.entities.colStatus"), width: 110, render: (_, row) =>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${row.state === "active" ? "bg-success" : row.state === "deleted" ? "bg-danger" : "bg-alt"}`} />
        {statusName(row.state)}
      </span> },
    ...dynamic.map((key) => ({
      key, title: labels.get(key), width: 148,
      render: (_: unknown, row: InventoryRecord) => {
        if (key === "language") return languageNativeName(row.original_language) || "—";
        if (key === "id") return <span title={row.id} className="font-mono break-all text-xs">{row.id}</span>;
        const code = key.slice(6);
        // 一页可同时出现 50 行，引用只读展示，避免按单元格发起请求。
        return <div className="line-clamp-2 break-words">
          <FieldValue code={code} value={row.attributes?.[code]} defs={definitions} locale={locale} resolveReferences={false} />
        </div>;
      },
    })),
    { key: "version", title: t("admin.entities.colVersion"), width: 80, render: (_, row) => <span className="font-mono text-xs text-text-muted">{row.version}</span> },
    { key: "actions", title: t("admin.entities.colActions"), width: 112, render: (_, row) =>
      <Button type="link" onClick={() => setPreview(row.id)}>{t("admin.entities.record")}</Button> },
  ];

  const panel = records.length > 0 && active &&
    <InventoryInspector key={preview} records={records} known={known} onMerge={onMerge} />;
  return <section className="min-w-0 space-y-3">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-baseline gap-2 text-lg font-semibold text-text-strong">
        {t("admin.entities.title")}
        {data && <span className="text-xs font-normal text-text-muted tabular-nums">{t("admin.browser.count", { count: data.total.toLocaleString(locale) })}</span>}
      </h2>
      <div className="flex gap-2">
        <Button onClick={refreshPage} icon={<RefreshCw size={14} />} aria-label={t("common.refresh")} title={t("common.refresh")} />
        {can(user, CATALOG_ENTITY_EDIT) && <Link href={query.kind === "all" ? "/new" : `/new?kind=${encodeURIComponent(query.kind)}`}
          className="mf-focus inline-flex min-h-8 items-center gap-1 rounded-control bg-primary px-3 text-[13px] font-medium text-primary-foreground">
          <Plus size={15} />{t("catalog.newEntity")}
        </Link>}
      </div>
    </header>
    <div className="flex flex-wrap items-center gap-2">
      <form onSubmit={(event) => {
        event.preventDefault();
        if (query.q === search.trim() && query.page === 1) refreshPage();
        else filter({ q: search.trim() });
      }} className="flex min-w-0 basis-full items-center gap-1.5 sm:flex-1 sm:min-w-60">
        <Input aria-label={t("admin.entities.search")} placeholder={t("admin.entities.search")} value={search} prefix={<Search size={15} />}
          {...searchInputLimitProps(setSearch)} />
        <Button htmlType="submit">{t("catalog.searchAction")}</Button>
      </form>
      <Select aria-label={t("catalog.kindLabel")} value={query.kind} className="min-w-32 flex-1 sm:flex-none"
        options={[{ value: "all", label: t("catalog.kind.all") }, ...resolveKindOptions(kinds).map((k) => ({ value: k, label: kindName(k) }))]}
        onChange={(kind) => filter({ kind })} />
      <Select aria-label={t("admin.entities.colStatus")} value={state} disabled={states.length === 1} className="min-w-32 flex-1 sm:flex-none"
        options={states.map((state) => ({ value: state, label: state === "all" ? t("admin.entities.allStates") : statusName(state) }))}
        onChange={(state) => filter({ state })} />
      <Select mode="multiple" allowClear maxTagCount={0} maxTagPlaceholder={() => t("admin.browser.columns") + " · " + dynamic.length}
        aria-label={t("admin.browser.columns")} placeholder={t("admin.browser.columns")} className="w-40"
        prefix={<Columns3 size={14} />} popupMatchSelectWidth={264} showSearch={{ optionFilterProp: "label" }}
        value={dynamic} options={options} onChange={setExtra} />
      {(query.q || query.kind !== "all" || state !== states[0]) && <Button type="text" onClick={() => {
        setSearch(""); onQuery(DEFAULT_QUERY);
      }}>{t("admin.browser.reset")}</Button>}
    </div>

    {selected.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-control bg-primary/10 px-2 py-1.5 text-xs">
      <span className="text-text-body">{t("admin.browser.selected", { count: selected.length })}</span>
      {selected.map((row) => <Tag key={row.id} closable onClose={() => setSelected((rows) => rows.filter((item) => item.id !== row.id))}>
        <span className="inline-block max-w-40 truncate align-middle" title={row.title}>{row.title}</span>
        {hint(row) && <span className="ml-1 font-mono" title={row.id}>{row.id.slice(-8)}</span>}
      </Tag>)}
      <Button icon={<GitCompareArrows size={14} />} disabled={selected.length !== 2} onClick={() => setPreview("compare")}>{t("admin.browser.compare")}</Button>
      <Button type="text" onClick={() => setSelected([])}>{t("admin.browser.clear")}</Button>
      <span className="text-text-muted">{t("admin.browser.compareHint")}</span>
    </div>}
    <div className="flex min-w-0 items-start gap-3">
      <div className="min-w-0 flex-1 space-y-2">
        {failed ? <div className="rounded-control border border-line p-6 text-center" role="alert">
          <p className="mb-3 text-sm text-danger">{t("catalog.listFailed")}</p>
          <Button onClick={refreshPage}>{t("catalog.retry")}</Button>
        </div> : <Table<InventoryRecord> size="small" rowKey="id" tableLayout="fixed"
          loading={!data} dataSource={data?.items} pagination={false}
          scroll={{ x: 680 + dynamic.length * 148 }} columns={columns}
          locale={{ emptyText: data ? t("catalog.emptyTitle") : t("catalog.loading") }}
          rowClassName={(row) => row.id === focused?.id ? "bg-primary/10" : ""}
          rowSelection={{
            selectedRowKeys: selected.map((row) => row.id), preserveSelectedRowKeys: true,
            hideSelectAll: true, columnWidth: 40,
            getCheckboxProps: (row) => ({ "aria-label": [row.title, hint(row)].filter(Boolean).join(" · "), disabled: selected.length >= 2 && !selected.some((item) => item.id === row.id) }),
            onChange: (keys) => setSelected((rows) => updateSelection(rows, data?.items ?? [], keys.map(String))),
          }}
        />}
        {data && data.total > 0 && <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
          <span>{t("admin.pagination", { page: query.page, pages: Math.ceil(data.total / PAGE_SIZE), total: data.total })}</span>
          <div className="flex gap-2">
            <Button disabled={query.page <= 1} onClick={() => filter({ page: query.page - 1 })}>{t("catalog.prevPage")}</Button>
            <Button disabled={!data.has_more} onClick={() => filter({ page: query.page + 1 })}>{t("catalog.nextPage")}</Button>
          </div>
        </footer>}
      </div>
      {xl && focused && <aside aria-label={t("admin.entities.record")}
        className="sticky top-24 max-h-[calc(100dvh-7rem)] w-[38%] min-w-96 overflow-y-auto rounded-control border border-line bg-surface px-3 pb-3">
        <div className="sticky top-0 z-10 mb-3 flex items-center justify-between border-b border-line bg-surface py-2 text-sm font-semibold">
          {t("admin.entities.record")}
          <Button type="text" icon={<X size={16} />} aria-label={t("revisions.close")} onClick={close} />
        </div>
        {panel}
      </aside>}
    </div>
    <Drawer open={active && (comparing || (!xl && !!focused))} size={comparing ? 820 : 560} destroyOnHidden
      onClose={close} title={t(comparing ? "admin.browser.compare" : "admin.entities.record")}>
      {(!xl || comparing) && panel}
    </Drawer>
  </section>;
}
