"use client";
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Drawer, Input, Popconfirm } from "antd";
import { ArrowRight, EyeOff, ListChecks, Plus, RefreshCw, Save, Search, Trash2 } from "lucide-react";
import { definitionChanges, definitionSections, fieldRelations, matchesDefinition, type DefinitionSection } from "@/lib/definitionDesk";
import { useI18n } from "@/i18n/I18nProvider";
import {
  api,
  Definitions,
  Field,
  Names,
  local,
} from "./api";
import { CATALOG_DEFINITIONS_MANAGE, can } from "@/lib/permissions";
import { useCatalog } from "./CatalogProvider";
import { useAuth } from "@/lib/authContext";
import {
  getKindName,
  getDefinitionETag,
  refreshDefinitions,
  resolveKindOptions,
  useDefinitions,
} from "@/lib/definitions";
import type { DynamicDefinitions } from "@/lib/definitions";
import { ErrorMessage, NamesEditor } from "./Fields";
import { TemplateRulesEditor } from "./TemplateRulesEditor";
import { RelationRulesEditor } from "./RelationRulesEditor";
import { localizeCatalogError } from "@/lib/catalogErrors";

// 同一份服务端定义文档在前端有两个方向不同的类型：lib/definitions.ts 的 DynamicDefinitions
// 是只读消费视图，./api 的 Definitions 是写入视图。
// 已发布文档就是写入视图的输入，这里按写入视图收窄，免得编辑器整篇跟着换类型。
const asEditableDefinitions = (d: DynamicDefinitions): Definitions =>
  d as unknown as Definitions;

const newField = (): Field => ({ names: {}, type: "text", enabled: true, applicable_kinds: [] });
function Checks({
  values,
  selected,
  onChange,
  label,
}: {
  values: Record<string, string>;
  selected: string[];
  onChange: (v: string[]) => void;
  label: string;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const entries = Object.entries(values);
  const large = entries.length > 15;
  const visible = !large ? entries : entries.filter(([key, text]) =>
    `${key} ${text}`.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <fieldset>
      <legend>{label}</legend>
      {large && <div className="flex items-center gap-2">
        <input type="search" aria-label={`${t("common.search")} · ${label}`} placeholder={t("catalog.definitionSearch")}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="shrink-0 text-xs tabular-nums text-text-muted">{selected?.length ?? 0} / {entries.length}</span>
      </div>}
      <div className={large ? "cv-checks max-h-48 overflow-y-auto" : "cv-checks"}>
        {visible.map(([k, name]) => (
          <label key={k} className="!flex-row" title={k}>
            <input
              type="checkbox"
              checked={(selected || []).includes(k)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...(selected || []), k]
                    : (selected || []).filter((x) => x !== k),
                )
              }
            />
            {name}
          </label>
        ))}
        {!visible.length && large && <p className="text-xs text-text-muted">{t("catalog.definitionEmpty")}</p>}
      </div>
    </fieldset>
  );
}
function TextList({
  value,
  onChange,
  label,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  label: string;
}) {
  // 输入过程中保留结尾的逗号和空格，避免受控输入把分隔符立即删除。
  const [editing, setEditing] = useState<string>();
  return (
    <label>
      {label}
      <input
        value={editing ?? (value || []).join(", ")}
        onBlur={() => setEditing(undefined)}
        onChange={(e) => {
          setEditing(e.target.value);
          onChange(
            e.target.value
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean),
          );
        }}
      />
    </label>
  );
}
function Dictionary<T extends { names: Names; enabled?: boolean }>({
  value, onChange, create, render, section, context,
}: {
  value: Record<string, T>;
  onChange: (v: Record<string, T>) => void;
  create: () => T;
  render: (item: T, change: (v: T) => void, key: string) => React.ReactNode;
  section?: DefinitionSection;
  context?: (item: T, key: string) => React.ReactNode;
}) {
  const { t, locale } = useI18n();
  const desk = useDefinitionDraft();
  const [code, setCode] = useState("");
  const [adding, setAdding] = useState(false);
  const [localView, setLocalView] = useState(emptyView);
  const view = section ? desk.views[section] ?? emptyView : localView;
  const updateView = (patch: Partial<typeof view>) => {
    if (section) desk.setViews((all) => ({ ...all, [section]: { ...(all[section] ?? emptyView), ...patch } }));
    else setLocalView((prev) => ({ ...prev, ...patch }));
  };
  const changes = new Map(desk.changes.filter((c) => c.section === section).map((c) => [c.code, c.action]));
  const visibleEntries = Object.entries(value).filter(([key, item]) => matchesDefinition(key, item, view.search));
  // 已定位的定义改名后即使不再命中搜索，也必须保留当前表单和输入焦点。
  const activeKey = view.selected && Object.hasOwn(value, view.selected) ? view.selected : visibleEntries[0]?.[0] ?? "";
  const activeItem = activeKey ? value[activeKey] : undefined;
  const label = (key: string, item: T) => local(item.names, locale, "", key);
  const valid = /^[a-z][a-z0-9_]*$/.test(code) && !Object.hasOwn(value, code);
  const add = () => {
    if (!valid) return;
    onChange({ ...value, [code]: create() });
    updateView({ selected: code, search: "" });
    setCode("");
    setAdding(false);
  };
  const remove = () => {
    const next = { ...value };
    delete next[activeKey];
    onChange(next);
    updateView({ selected: "" });
  };
  return (
    <div className={section ? "grid min-w-0 gap-3 md:grid-cols-[minmax(12rem,23%)_minmax(0,1fr)]" : "min-w-0 space-y-2"}>
      <aside className={section ? "min-w-0 self-start space-y-2 md:sticky md:top-40" : "space-y-2"}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-text-muted">{t("catalog.definitionCount", { count: visibleEntries.length })}</span>
          <Button size="small" icon={<Plus size={14} />} onClick={() => setAdding(!adding)} aria-expanded={adding}>
            {t("catalog.add")}
          </Button>
        </div>
        {adding && <div className="space-y-1 rounded-control border border-line bg-surfaceSubtle p-2">
          <label className="block text-xs text-text-muted">{t("catalog.code")}
            <Input autoFocus value={code} status={code && !valid ? "error" : undefined} onChange={(e) => setCode(e.target.value)}
              onPressEnter={(event) => { if (!event.nativeEvent.isComposing) add(); }} />
          </label>
          {Object.hasOwn(value, code) && <p className="text-xs text-danger-soft">{t("definitions.desk.duplicate")}</p>}
          <div className="flex gap-1">
            <Button size="small" type="primary" disabled={!valid} onClick={add}>{t("catalog.add")}</Button>
            <Button size="small" type="text" onClick={() => { setAdding(false); setCode(""); }}>{t("common.cancel")}</Button>
          </div>
        </div>}
        <Input allowClear prefix={<Search size={14} aria-hidden />} aria-label={t("definitions.desk.search")}
          value={view.search} onChange={(e) => updateView({ search: e.target.value, selected: "" })}
          placeholder={t("catalog.definitionSearch")} />
        <div className={section ? "max-h-44 overflow-y-auto md:max-h-[calc(100dvh-19rem)]" : "max-h-32 overflow-y-auto"}>
          {visibleEntries.map(([key, item]) => (
            <button key={key} type="button" onClick={() => updateView({ selected: key })} aria-current={activeKey === key ? "true" : undefined}
              className={`mf-focus flex w-full cursor-pointer items-center gap-2 border-l-2 px-2 py-1.5 text-left text-[13px] ${activeKey === key
                ? "border-primary bg-primary/10 text-primary" : "border-transparent text-text-body hover:bg-surfaceHover"}`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{label(key, item)}</span>
                <span className="block truncate font-mono text-[11px] text-text-muted">{key}</span>
              </span>
              {item.enabled === false && <EyeOff size={13} aria-label={t("definitions.desk.disabled")} />}
              {changes.has(key) && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label={t("editor.unsaved")} />}
            </button>
          ))}
          {!visibleEntries.length && <p className="p-3 text-sm text-text-muted">{t("catalog.definitionEmpty")}</p>}
        </div>
      </aside>
      {activeItem && (
        <section key={activeKey} className={section ? "min-w-0 space-y-3 border-line md:border-l md:pl-4" : "min-w-0 space-y-2"}>
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle pb-2">
            <h2 className="min-w-0 break-all text-sm font-semibold text-text-strong">
              {label(activeKey, activeItem)} <span className="font-mono text-xs font-normal text-text-muted">{activeKey}</span>
            </h2>
            <Popconfirm title={label(activeKey, activeItem)} description={t("catalog.removeDefinition")} okText={t("catalog.remove")}
              cancelText={t("common.cancel")} onConfirm={remove}>
              <Button type="text" danger size="small" icon={<Trash2 size={14} />}>{t("catalog.remove")}</Button>
            </Popconfirm>
          </header>
          {context?.(activeItem, activeKey)}
          <div className="cv-form min-w-0">
            {render(activeItem, (next) => {
              if (view.selected !== activeKey) updateView({ selected: activeKey });
              onChange({ ...value, [activeKey]: next });
            }, activeKey)}
          </div>
        </section>
      )}
    </div>
  );
}
function FieldDefinition({
  value,
  onChange,
  d,
  code = "",
  groupFields,
}: {
  value: Field;
  onChange: (v: Field) => void;
  d: Definitions;
  /** 本字段在所属组/字典中的码，用于排除"自己当自己的起点"。 */
  code?: string;
  /** 所属 group 的子字段集合：number 子字段可从中选区间起点。 */
  groupFields?: Record<string, Field>;
}) {
  const { t, tr, locale } = useI18n();
  const { kinds: serverKinds } = useDefinitions();
  const patch = (v: Partial<Field>) => onChange({ ...value, ...v });
  // 允许种类：可选项取服务端 definitions.kinds（未停用），名称服务端优先、字典兜底。
  const kindNames = useMemo(
    () =>
      Object.fromEntries(
        resolveKindOptions(serverKinds).map((k) => [
          k,
          getKindName(serverKinds, k, locale, tr(`catalog.kind.${k}`, k)),
        ]),
      ),
    [serverKinds, locale, tr],
  );
  return (
    <>
      <NamesEditor value={value.names} onChange={(names) => patch({ names })} />
      <label>
        {t("catalog.fieldType")}
        <select
          value={value.type}
          onChange={(e) =>
            onChange({
              ...newField(),
              names: value.names,
              applicable_kinds: value.applicable_kinds,
              type: e.target.value,
              ...(e.target.value === "list"
                ? { items: newField() }
                : e.target.value === "group"
                  ? { fields: {} }
                  : {}),
            })
          }
        >
          {[
            "text",
            "multilingual",
            "number",
            "date",
            "boolean",
            "url",
            "enum",
            "entity",
            "list",
            "group",
          ].map((k) => (
            <option key={k} value={k}>
              {t(`catalog.fieldTypeNames.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <div className="cv-checks">
        {(["enabled", "required", "searchable", "comparable", "hidden"] as const).map(
          (k) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={!!value[k]}
                onChange={(e) => patch({ [k]: e.target.checked })}
              />
              {t(`catalog.${k}`)}
            </label>
          ),
        )}
      </div>
      {!groupFields && (
        <Checks
          label={tr("catalog.applicableKinds", "适用实体层级")}
          values={kindNames}
          selected={value.applicable_kinds || []}
          onChange={(applicable_kinds) => patch({ applicable_kinds })}
        />
      )}
      {value.type === "date" && <label>
        <input type="checkbox" checked={!!value.allow_yearless} onChange={(event) => patch({ allow_yearless: event.target.checked })} />
        {t("catalog.allowYearlessDate")}
      </label>}
      {/* 对比语义：闭集选择，只提供系统真正实现的规则，避免自由填写出不生效的配置。 */}
      <label>
        {t("catalog.semantics")}
        <select
          value={value.semantics || ""}
          onChange={(e) => patch({ semantics: e.target.value || undefined })}
        >
          <option value="">{t("catalog.semanticsDefault")}</option>
          <option value="content">{t("catalog.semanticsContent")}</option>
          <option value="locating">{t("catalog.semanticsLocating")}</option>
        </select>
      </label>
      {/* 锚点子字段：仅 group 字段有意义——组内其它子字段有值时该子字段必填。 */}
      {value.type === "group" && Object.keys(value.fields || {}).length > 0 && (
        <label>
          {t("catalog.anchorKey")}
          <select
            value={value.anchor_key || ""}
            onChange={(e) => patch({ anchor_key: e.target.value || undefined })}
          >
            <option value="">{t("catalog.none")}</option>
            {Object.keys(value.fields || {}).map((k) => (
              <option key={k} value={k}>
                {local(value.fields?.[k]?.names, locale, "", k)}
              </option>
            ))}
          </select>
        </label>
      )}
      {/* 区间顺序只认显式声明：number 子字段指定同组起点字段后才校验大小关系，
          后台新增数字字段不会因命名碰巧相似而触发隐含规则。 */}
      {value.type === "number" &&
        groupFields &&
        Object.keys(groupFields).filter((k) => k !== code).length > 0 && (
          <label>
            {t("catalog.rangeStart")}
            <select
              value={value.range_start || ""}
              onChange={(e) => patch({ range_start: e.target.value || undefined })}
            >
              <option value="">{t("catalog.none")}</option>
              {Object.keys(groupFields)
                .filter((k) => k !== code)
                .map((k) => (
                  <option key={k} value={k}>
                    {local(groupFields[k]?.names, locale, "", k)}
                  </option>
                ))}
            </select>
          </label>
        )}
      <label>{t("catalog.unit")}</label>
      <NamesEditor
        value={value.unit || {}}
        onChange={(unit) => patch({ unit })}
      />
      <div className="cv-grid">
        {(["min", "max"] as const).map((k) => (
          <label key={k}>
            {t(`catalog.${k}`)}
            <input
              type="number"
              step="any"
              value={value[k] ?? ""}
              onChange={(e) =>
                patch({
                  [k]:
                    e.target.value === "" ? undefined : Number(e.target.value),
                })
              }
            />
          </label>
        ))}
      </div>
      {value.type === "enum" && (
        <label>
          {t("catalog.vocabulary")}
          <select
            value={value.vocabulary || ""}
            onChange={(e) => patch({ vocabulary: e.target.value })}
          >
            <option value="">{t("catalog.select")}</option>
            {Object.entries(d.vocabularies).map(([k, v]) => (
              <option key={k} value={k}>
                {local(v.names, locale, "", k)}
              </option>
            ))}
          </select>
        </label>
      )}
      {value.type === "entity" && (
        <Checks
          label={t("catalog.allowedKinds")}
          values={kindNames}
          selected={value.kinds || []}
          onChange={(kinds) => patch({ kinds })}
        />
      )}{" "}
      {value.type === "list" && (
        <fieldset>
          <legend>{t("catalog.listItem")}</legend>
          <FieldDefinition
            value={value.items || newField()}
            onChange={(items) => patch({ items })}
            d={d}
          />
        </fieldset>
      )}
      {value.type === "group" && (
        <Dictionary
          value={value.fields || {}}
          onChange={(fields) => patch({ fields })}
          create={newField}
          render={(f, change, key) => (
            <FieldDefinition
              value={f}
              onChange={change}
              d={d}
              code={key}
              groupFields={value.fields}
            />
          )}
        />
      )}
    </>
  );
}
type DefinitionImpact = {
  issues: string[];
  dangling_references?: { id: string; field?: string; relation_type?: string; value: string }[];
};
const emptyView = { selected: "", search: "" };
type Views = Partial<Record<DefinitionSection, typeof emptyView>>;

// 放到管理菜单的 TabPanel 外，切换分区保留草稿；由帐号 key 隔离，离开管理台后不落盘。
function useDraftState() {
  const [draft, setDraft] = useState<{ original: Definitions; document: Definitions; etag: string }>();
  const [impact, setImpact] = useState<DefinitionImpact>();
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"preview" | "save" | "refresh" | null>(null);
  const [tab, setTab] = useState<DefinitionSection>("fields");
  const [views, setViews] = useState<Views>({});
  const [saved, setSaved] = useState(false);
  const changes = useMemo(() => draft ? definitionChanges(draft.original, draft.document) : [], [draft]);
  const dirty = changes.length > 0 || !!note;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return { draft, setDraft, impact, setImpact, error, setError, note, setNote, busy, setBusy,
    tab, setTab, views, setViews, saved, setSaved, changes, dirty };
}

const DraftContext = createContext<ReturnType<typeof useDraftState> | null>(null);
export function DefinitionDraftProvider({ children }: { children: React.ReactNode }) {
  const state = useDraftState();
  return <DraftContext.Provider value={state}>{children}</DraftContext.Provider>;
}

function useDefinitionDraft() {
  const state = useContext(DraftContext);
  if (!state) throw new Error("DefinitionDraftProvider");
  return state;
}

export function DefinitionsEditor() {
  const { t, tr, locale } = useI18n();
  const { modules } = useCatalog();
  const { user } = useAuth();
  const moduleList = Array.isArray(modules) ? modules : [];
  const { definitions: published, kinds: serverKinds, relationshipRules, etag, loading } = useDefinitions();
  const { draft, setDraft, tab, setTab, note, setNote, changes, saved, setSaved, error, setError,
    busy, setBusy, impact, setImpact, setViews, dirty } = useDefinitionDraft();
  const [review, setReview] = useState(false);
  const [ruleSearch, setRuleSearch] = useState("");
  const toolbar = useRef<HTMLDivElement>(null);
  const manageDefinitions = can(user, CATALOG_DEFINITIONS_MANAGE);
  useEffect(() => {
    // 仅首次进入或无改动时同步新版本。保留草稿最初的 ETag，避免后台刷新绕过并发校验。
    if (manageDefinitions && published && etag && !busy && !dirty && !(saved && error) && draft?.etag !== etag) {
      const original = structuredClone(asEditableDefinitions(published));
      setDraft({ original, document: original, etag });
      setImpact(undefined);
      setSaved(false);
    }
  }, [manageDefinitions, published, etag, busy, dirty, saved, error, draft?.etag, setDraft, setImpact, setSaved]);
  if (!manageDefinitions) return <p>{t("catalog.adminRequired")}</p>;
  if (!draft) return loading || published && etag ? <p>{t("catalog.loading")}</p> :
    <div className="flex items-center gap-2 text-sm">
      {t("catalog.connectionError")}<Button onClick={() => void refreshDefinitions()}>{t("common.retry")}</Button>
    </div>;
  const d = draft.document;
  const change = (next: Definitions) => {
    if (busy) return;
    setDraft({ ...draft, document: next });
    setImpact(undefined);
    setSaved(false);
    setError("");
  };
  const locate = (section: DefinitionSection, code: string) => {
    setTab(section);
    setViews((all) => ({ ...all, [section]: { search: "", selected: code } }));
    setReview(false);
    toolbar.current?.scrollIntoView({ block: "start" });
  };
  const run = async (action: "preview" | "save" | "refresh") => {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      if (action === "preview") {
        setImpact(undefined);
        setImpact(await api<DefinitionImpact>("/admin/catalog-definitions/impact", "POST", { document: d }));
        return;
      }
      if (action === "save") {
        const result = await api<{ document: Definitions; etag: string }>("/admin/catalog-definitions", "PUT", {
          document: d, expected_etag: draft.etag, edit_note: note, sources: [],
        });
        // 落库和刷新是两步。即使刷新失败也不能再次使用旧 ETag 提交同一份文档。
        setDraft({ original: result.document, document: result.document, etag: result.etag });
        setNote("");
        setImpact(undefined);
        setSaved(true);
      }
      const current = await refreshDefinitions();
      const currentETag = getDefinitionETag();
      if (!current || !currentETag) {
        setError(t(action === "save" ? "definitions.desk.refreshFailed" : "catalog.connectionError"));
        return;
      }
      const original = asEditableDefinitions(current);
      setDraft({ original, document: original, etag: currentETag });
      setNote("");
      setImpact(undefined);
      setSaved(action === "save");
      setReview(false);
    } catch (err) {
      setError(localizeCatalogError((err as Error).message, t));
    } finally {
      setBusy(null);
    }
  };
  const outdated = !!etag && draft.etag !== etag;
  const names = (items: Record<string, { names: Names }>) =>
    Object.fromEntries(
      Object.entries(items).map(([k, v]) => [k, local(v.names, locale, "", k)]),
    );
  // 骨架层级名：服务端 definitions.kinds 优先，字典只作兜底（缺键退原始码）。
  const kindNames = Object.fromEntries(
    resolveKindOptions(serverKinds).map((k) => [
      k,
      getKindName(serverKinds, k, locale, tr(`catalog.kind.${k}`, k)),
    ]),
  );
  const fixedRules = relationshipRules.filter((r) => r.read_only);
  const kindList = (keys: string[]) => keys.map((kind) => kindNames[kind] ?? kind).join(" · ");
  const changeCount = t("definitions.desk.changes", { count: changes.length });
  const reload = <Button size="small" loading={busy === "refresh"} disabled={!!busy} icon={<RefreshCw size={14} />}
    onClick={dirty ? undefined : () => void run("refresh")}>
    {t("common.refresh")}
  </Button>;
  const refresh = dirty ? (
    <Popconfirm title={t("definitions.desk.discard")} onConfirm={() => run("refresh")}
      okText={t("common.refresh")} cancelText={t("common.cancel")}>{reload}</Popconfirm>
  ) : reload;
  return (
    <div className="min-w-0 space-y-3">
      <div ref={toolbar} className="sticky top-[5.5rem] z-10 scroll-mt-[5.5rem] border-b border-line bg-background py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-base font-semibold text-text-strong">{t("admin.tab.definitions")}</h1>
          <div className="flex flex-wrap items-center gap-2">
            {saved && !error && <span role="status" className="text-xs text-success-soft">{t("definitions.desk.saved")}</span>}
            {refresh}
            <Button size="small" icon={<ListChecks size={15} />} onClick={() => { setReview(true); void run("preview"); }} disabled={!!busy}>
              {t("catalog.impact")}
            </Button>
            <Button size="small" type={changes.length ? "primary" : "default"} icon={<Save size={14} />}
              onClick={() => setReview(true)}>{changes.length ? changeCount : t("definitions.desk.review")}</Button>
          </div>
        </div>
        <nav aria-label={t("catalog.configure")} className="mt-2 flex gap-1 overflow-x-auto">
          {definitionSections.map((key) => (
            <button type="button" key={key} aria-current={tab === key ? "page" : undefined} onClick={() => setTab(key)}
              className={`mf-focus flex shrink-0 cursor-pointer items-center gap-2 rounded-control px-2 text-[13px] ${tab === key
                ? "bg-primary/10 font-semibold text-primary" : "text-text-body hover:bg-surfaceHover"}`}>
              {t(`catalog.${key}`)}
              <span className="font-mono text-[11px] text-text-muted">{Object.keys(d[key] || {}).length}</span>
              {changes.some((c) => c.section === key) && <span className="size-1.5 rounded-full bg-primary" aria-label={t("editor.unsaved")} />}
            </button>
          ))}
        </nav>
      </div>
      {outdated && !busy && <Alert type="warning" showIcon title={t("definitions.desk.stale")} />}
      {!review && <ErrorMessage error={error} />}
      <div inert={!!busy} className="min-w-0 space-y-3">
      {tab === "fields" && (
        <Dictionary
          section="fields"
          context={(field, code) => {
            const related = fieldRelations(d.relations, code);
            const vocab = field.vocabulary;
            return <div className="space-y-1 text-xs text-text-muted">
              <div className="flex flex-wrap items-center gap-2">
                <span>{t(`catalog.fieldTypeNames.${field.type}`)}</span>
                {!!field.applicable_kinds?.length && <span>{kindList(field.applicable_kinds)}</span>}
                {vocab && d.vocabularies[vocab] && <button type="button" className="mf-focus cursor-pointer text-primary hover:underline"
                  onClick={() => locate("vocabularies", vocab)}>{local(d.vocabularies[vocab].names, locale, "", vocab)} ↗</button>}
              </div>
              {!!related.length && <div className="flex flex-wrap items-center gap-x-2">
                <span>{t("definitions.desk.usedBy")}</span>
                {related.map(([key, rule]) => <button type="button" key={key} className="mf-focus cursor-pointer text-primary hover:underline"
                  onClick={() => locate("relations", key)}>{local(rule.names, locale, "", key)}</button>)}
              </div>}
            </div>;
          }}
          value={d.fields}
          onChange={(fields) => change({ ...d, fields })}
          create={newField}
          render={(v, set) => (
            <FieldDefinition value={v} onChange={set} d={d} />
          )}
        />
      )}
      {tab === "vocabularies" && (
        <Dictionary
          section="vocabularies"
          value={d.vocabularies}
          onChange={(vocabularies) => change({ ...d, vocabularies })}
          create={() => ({ names: {}, terms: {} })}
          render={(v, set, vocabularyCode) => (
            <>
              <NamesEditor
                value={v.names}
                onChange={(names) => set({ ...v, names })}
              />
              <Dictionary<Definitions["vocabularies"][string]["terms"][string]>
                value={v.terms}
                onChange={(terms) => set({ ...v, terms })}
                create={() => ({ names: {}, enabled: true, is_bonus: false })}
                render={(term, change) => (
                  <>
                    <NamesEditor
                      value={term.names}
                      onChange={(names) => change({ ...term, names })}
                    />
                    <label className="cv-check">
                      <input
                        type="checkbox"
                        checked={term.enabled}
                        onChange={(e) =>
                          change({ ...term, enabled: e.target.checked })
                        }
                      />
                      {t("catalog.enabled")}
                    </label>
                    {vocabularyCode === "role" && (
                      <label className="cv-check">
                        <input
                          type="checkbox"
                          checked={term.is_bonus === true}
                          onChange={(e) => change({ ...term, is_bonus: e.target.checked })}
                        />
                        {t("catalog.bonusContent")}
                      </label>
                    )}
                  </>
                )}
              />
            </>
          )}
        />
      )}
      {tab === "relations" && (
        <>
        <details className="space-y-2 rounded-control border border-line-subtle bg-surface px-3 py-2">
          <summary className="cursor-pointer text-sm font-semibold">{t("catalog.structuralRules")} ({fixedRules.length})</summary>
          <p className="text-xs text-text-muted">{t("catalog.structuralRulesHint")}</p>
          <Input allowClear value={ruleSearch} onChange={(event) => setRuleSearch(event.target.value)} prefix={<Search size={14} aria-hidden />}
            placeholder={t("catalog.definitionSearch")} aria-label={t("catalog.structuralRules")} />
          <ul className="max-h-72 divide-y divide-line-subtle overflow-y-auto">
            {fixedRules.filter((rule) => matchesDefinition(rule.code, rule, ruleSearch)).map((rule) => (
              <li key={rule.code} className="grid items-center gap-1 py-2 text-xs sm:grid-cols-3">
                <span className="min-w-0 break-all">
                  <strong>{local(rule.names, locale, "", rule.code)}</strong> · {rule.class === "reference"
                    ? t("catalog.entityReference") : t(`catalog.relationshipClass.${rule.class}`)}
                  <code className="block text-text-muted">{rule.code}</code>
                </span>
                <span>{kindList(rule.source_kinds)} → {kindList(rule.target_kinds)}</span>
                <span className="text-text-muted">
                  {t("catalog.ruleParentLimit")} {rule.max_incoming || t("catalog.ruleUnbounded")}
                  {rule.scope && <> · {t("catalog.ruleScope")} {getKindName(serverKinds, rule.scope, locale, rule.scope)}</>}
                  {rule.ordered && <> · {t("catalog.ruleOrdered")}</>}
                </span>
              </li>
            ))}
          </ul>
        </details>
        <Dictionary
          section="relations"
          context={(relation) => (
            <div className="space-y-1 text-xs text-text-muted">
              <div className="flex flex-wrap items-center gap-2">
                <span>{kindList(relation.source_kinds)}</span><ArrowRight size={14} aria-hidden /><span>{kindList(relation.target_kinds)}</span>
              </div>
              {!!relation.fields?.length && <div className="flex flex-wrap items-center gap-x-2">
                <span>{t("catalog.fields")}</span>
                {relation.fields.map((code) => <button key={code} type="button" className="mf-focus cursor-pointer text-primary hover:underline"
                  disabled={!d.fields[code]} onClick={() => locate("fields", code)}>{local(d.fields[code]?.names, locale, "", code)}</button>)}
              </div>}
            </div>
          )}
          value={d.relations}
          onChange={(relations) => change({ ...d, relations })}
          create={() => ({
            names: {},
            reverse_names: {},
            source_kinds: ["agent"],
            target_kinds: ["work"],
            fields: [],
            symmetric: false,
            acyclic: false,
            aggregate: false,
            participant_slot: "peer",
            counts_as_credit: false,
            max_outgoing: 0,
            max_incoming: 0,
            group: "",
            enabled: true,
          })}
          render={(v, set, relCode) => (
            <>
              <NamesEditor
                value={v.names}
                onChange={(names) => set({ ...v, names })}
              />
              <label>{t("catalog.reverseNames")}</label>
              <NamesEditor
                value={v.reverse_names}
                onChange={(reverse_names) => set({ ...v, reverse_names })}
              />
              {(
                [
                  "source_kinds",
                  "target_kinds",
                  "fields",
                ] as const
              ).map((k) => (
                <Checks
                  key={k}
                  label={t(`catalog.${k}`)}
                  values={
                    k.endsWith("kinds") ? kindNames : names(d.fields)
                  }
                  selected={v[k]}
                  onChange={(values) => set({ ...v, [k]: values })}
                />
              ))}
              <div className="cv-checks">
                {(["enabled", "symmetric", "acyclic", "aggregate"] as const).map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={v[k] === true}
                      onChange={(e) => set({ ...v, [k]: e.target.checked })}
                    />
                    {t(`catalog.${k}`)}
                  </label>
                ))}
                {/* 署名聚合声明：口径只看它，不看分组码（见 lib/definitions.ts 的
                    RelationDef 注释）。字典键缺省时 tr 给英文回退，四语字典同步后即本地化
                    （messages 不在本文件改动范围，见提交说明）。 */}
                <label>
                  <input
                    type="checkbox"
                    checked={v.counts_as_credit === true}
                    onChange={(e) =>
                      set({ ...v, counts_as_credit: e.target.checked })
                    }
                  />
                  {tr("catalog.countsAsCredit", "Count as credit")}
                </label>
              </div>
              <RelationRulesEditor value={v} onChange={set} definitions={d} />
              <label>
                {tr("catalog.participantSlot", "Participant slot")}
                <select
                  value={v.participant_slot}
                  onChange={(e) =>
                    set({ ...v, participant_slot: e.target.value })
                  }
                >
                  {/* 闭集与后端 Validate 的 invalid_participant_slot 同源。 */}
                  <option value="person">
                    {tr("catalog.participantSlotPerson", "Person / organization")}
                  </option>
                  <option value="character">
                    {tr("catalog.participantSlotCharacter", "Fictional character")}
                  </option>
                  <option value="peer">
                    {tr("catalog.participantSlotPeer", "Peer object (no credit)")}
                  </option>
                </select>
              </label>
              <p className="cv-hint">
                {tr(
                  "catalog.creditDeclHint",
                  "Credit display follows these two declarations, not the display group: moving a relation to another group never changes who counts as a credit."
                )}
              </p>
              {!v.usage && <p className="cv-hint">{t("catalog.aggregateHint")}</p>}
              {/* F04 样例预览：aggregate 开关的目录效果就地可见，与 WorkContentDirectory
                  的 componentEntries(isAggregate) 同口径（aggregate 才收进组成/所属区块）。
                  文案走字典插值，不硬编码关系码与区块名。 */}
              <p className="cv-hint" aria-live="polite">
                {v.usage === "expression_composition" ? t("catalog.compositionPreview")
                  : v.usage === "release_group" ? t("catalog.editionGroupPreview")
                  : v.aggregate === true
                  ? t("catalog.aggregatePreviewOn", {
                      type: relCode,
                      forward: local(v.names, locale, "", relCode),
                    })
                  : t("catalog.aggregatePreviewOff", { type: relCode })}
              </p>
              {(["max_outgoing", "max_incoming"] as const).map((k) => (
                <label key={k}>
                  {t(`catalog.${k}`)}
                  <input
                    type="number"
                    min="0"
                    value={v[k]}
                    onChange={(e) => set({ ...v, [k]: Number(e.target.value) })}
                  />
                </label>
              ))}
              <label>
                {t("catalog.displayGroup")}
                <input
                  value={v.group}
                  onChange={(e) => set({ ...v, group: e.target.value })}
                />
              </label>
              <label>{t("catalog.groupNames")}</label>
              <NamesEditor
                value={v.group_names || {}}
                onChange={(group_names) => set({ ...v, group_names })}
              />
            </>
          )}
        />
        </>
      )}
      {tab === "structure" && (
        <div className="cv-form">
          <p className="cv-hint">{t("catalog.structuralRulesHint")}</p>
          {Object.entries(d.structure || {}).map(([kind, rule]) => {
            const update = (next: typeof rule) => change({
              ...d,
              structure: { ...d.structure, [kind]: next },
            });
            return (
              <fieldset key={kind} className="rounded-md border border-line p-4 space-y-4">
                <legend className="font-semibold">{kindNames[kind] || kind}</legend>
                <label className="cv-check">
                  <input type="checkbox" checked={rule.resources === true}
                    onChange={(e) => update({ ...rule, resources: e.target.checked })} />
                  {t("entity.detail.resourcesTitle")}
                </label>
                {(rule.fields || []).map((field, index) => (
                  <div key={field.code} className="rounded border border-line-subtle p-3 space-y-2">
                    <strong className="text-sm">{field.code}</strong>
                    <div className="text-xs text-text-faint">
                      {(field.target_kinds?.length ? field.target_kinds : [kind])
                        .map((target) => kindNames[target] || target).join(", ")}
                    </div>
                    <NamesEditor value={field.names || {}} onChange={(names) => update({
                      ...rule, fields: (rule.fields || []).map((item, i) => i === index ? { ...item, names } : item),
                    })} />
                    <label>{t("catalog.reverseNames")}</label>
                    <NamesEditor value={field.reverse_names || {}} onChange={(reverse_names) => update({
                      ...rule, fields: (rule.fields || []).map((item, i) => i === index ? { ...item, reverse_names } : item),
                    })} />
                  </div>
                ))}
                {rule.subjects && <div className="rounded border border-line-subtle p-3 space-y-2">
                  <strong>{t("catalog.subjects")}</strong>
                  <NamesEditor value={rule.subject_names || {}} onChange={(subject_names) => update({ ...rule, subject_names })} />
                  <label>{t("catalog.reverseNames")}</label>
                  <NamesEditor value={rule.subject_reverse_names || {}} onChange={(subject_reverse_names) => update({ ...rule, subject_reverse_names })} />
                </div>}
                {rule.contents && <div className="rounded border border-line-subtle p-3 space-y-2">
                  <strong>{t("catalog.contents")}</strong>
                  <NamesEditor value={rule.content_names || {}} onChange={(content_names) => update({ ...rule, content_names })} />
                  <label>{t("catalog.reverseNames")}</label>
                  <NamesEditor value={rule.content_reverse_names || {}} onChange={(content_reverse_names) => update({ ...rule, content_reverse_names })} />
                </div>}
              </fieldset>
            );
          })}
        </div>
      )}
      {tab === "templates" && (
        <Dictionary
          section="templates"
          value={d.templates}
          onChange={(templates) => change({ ...d, templates })}
          create={() => ({
            names: {},
            kinds: [],
            sections: [],
            columns: [],
            relation_groups: [],
            directory: "tree",
            modules: [],
          })}
          render={(v, set) => (
            <>
              <NamesEditor
                value={v.names}
                onChange={(names) => set({ ...v, names })}
              />
              <Checks
                label={t("catalog.allowedKinds")}
                values={kindNames}
                selected={v.kinds || []}
                onChange={(kinds) => set({ ...v, kinds })}
              />
              <TemplateRulesEditor value={v} onChange={set} definitions={d} />
              {v.sections.map((s, i) => (
                <fieldset key={i}>
                  <legend>
                    {t("catalog.section")} {i + 1}
                  </legend>
                  <NamesEditor
                    value={s.names}
                    onChange={(names) =>
                      set({
                        ...v,
                        sections: v.sections.map((x, j) =>
                          i === j ? { ...x, names } : x,
                        ),
                      })
                    }
                  />
                  <TextList
                    label={t("catalog.fieldOrder")}
                    value={s.fields}
                    onChange={(fields) =>
                      set({
                        ...v,
                        sections: v.sections.map((x, j) =>
                          i === j ? { ...x, fields } : x,
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    onClick={() =>
                      set({
                        ...v,
                        sections: v.sections.filter((_, j) => i !== j),
                      })
                    }
                  >
                    {t("catalog.remove")}
                  </button>
                </fieldset>
              ))}
              <button
                type="button"
                onClick={() =>
                  set({
                    ...v,
                    sections: [...v.sections, { names: {}, fields: [] }],
                  })
                }
              >
                {t("catalog.addSection")}
              </button>
              <TextList
                label={t("catalog.columns")}
                value={v.columns}
                onChange={(columns) => set({ ...v, columns })}
              />
              <TextList
                label={t("catalog.relationGroups")}
                value={v.relation_groups}
                onChange={(relation_groups) => set({ ...v, relation_groups })}
              />
              <label>
                {t("catalog.directoryMode")}
                <select
                  value={v.directory}
                  onChange={(e) => set({ ...v, directory: e.target.value })}
                >
                  {["tree", "list", "discs"].map((k) => (
                    <option key={k} value={k}>
                      {t(`catalog.directoryModes.${k}`)}
                    </option>
                  ))}
                </select>
              </label>
              <TextList
                label={t("catalog.badgeFields")}
                value={v.badge_fields || []}
                onChange={(badge_fields) => set({ ...v, badge_fields })}
              />
              <TextList
                label={t("catalog.facetFields")}
                value={v.facet_fields || []}
                onChange={(facet_fields) => set({ ...v, facet_fields })}
              />
              <label>
                {t("catalog.primaryDateField")}
                <input
                  value={v.primary_date_field || ""}
                  onChange={(e) =>
                    set({ ...v, primary_date_field: e.target.value })
                  }
                />
              </label>
              <Checks
                label={t("catalog.modules")}
                values={Object.fromEntries(
                  moduleList.map((m) => [m.id, t(`catalog.module.${m.id}`)]),
                )}
                selected={v.modules}
                onChange={(modules) => set({ ...v, modules })}
              />
            </>
          )}
        />
      )}
      {tab === "schemes" && (
        <Dictionary
          section="schemes"
          value={d.schemes || {}}
          onChange={(schemes) => change({ ...d, schemes })}
          create={() => ({
            names: {},
            slot: "locator",
            kinds: [],
            medium_formats: [],
            fields: [],
            required: [],
            require_range: false,
            enabled: true,
          })}
          render={(v, set) => {
            // 子字段候选：所选 slot 全局组已声明的子字段（顺序即全局声明顺序）。
            const groupFields: Record<string, string> = Object.fromEntries(
              Object.entries((d.fields as any)?.[v.slot]?.fields || {}).map(
                ([k, f]: [string, any]) => [k, local((f as any)?.names, locale, "", k)],
              ),
            );
            return (
              <>
                <NamesEditor
                  value={v.names}
                  onChange={(names) => set({ ...v, names })}
                />
                <label>
                  {t("catalog.schemeSlot")}
                  <select
                    value={v.slot}
                    onChange={(e) =>
                      set({ ...v, slot: e.target.value, fields: [], required: [] })
                    }
                  >
                    {["locator", "inclusion_attributes", "subject_attributes"].map((k) => (
                      <option key={k} value={k}>
                        {t(`catalog.schemeSlotNames.${k}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <Checks
                  label={t("catalog.allowedKinds")}
                  values={kindNames}
                  selected={v.kinds || []}
                  onChange={(kinds) => set({ ...v, kinds })}
                />
                {v.slot !== "subject_attributes" && (!v.kinds?.length || v.kinds.includes("track")) && (
                  <Checks
                    label={t("catalog.schemeMediumFormats")}
                    values={names(d.vocabularies.format?.terms || {})}
                    selected={v.medium_formats || []}
                    onChange={(medium_formats) => set({ ...v, medium_formats })}
                  />
                )}
                <Checks
                  label={t("catalog.schemeFields")}
                  values={groupFields}
                  selected={v.fields || []}
                  onChange={(fields) =>
                    set({
                      ...v,
                      fields,
                      required: (v.required || []).filter((k) => fields.includes(k)),
                    })
                  }
                />
                <Checks
                  label={t("catalog.schemeRequired")}
                  values={groupFields}
                  selected={v.required || []}
                  onChange={(required) => set({ ...v, required })}
                />
                <div className="cv-checks">
                  {(["require_range", "enabled"] as const).map((k) => (
                    <label key={k}>
                      <input
                        type="checkbox"
                        checked={!!(v as any)[k]}
                        onChange={(e) => set({ ...v, [k]: e.target.checked } as any)}
                      />
                      {t(`catalog.${k}`)}
                    </label>
                  ))}
                </div>
              </>
            );
          }}
        />
      )}
      </div>
      <details className="border-t border-line-subtle py-2">
        <summary className="cursor-pointer text-sm text-text-muted">{t("catalog.modules")} ({moduleList.length})</summary>
        <div className="mt-2 flex flex-wrap gap-3">
          {moduleList.map((m) => <span className="text-xs text-text-body" key={m.id}>
            {t(`catalog.module.${m.id}`)} {!m.enabled && t("catalog.unavailable")}
          </span>)}
        </div>
      </details>
      <Drawer title={t("definitions.desk.review")} open={review} onClose={() => setReview(false)}
        size="min(32rem, 100vw)" destroyOnHidden
        footer={<div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => setReview(false)}>{t("common.back")}</Button>
          <Button loading={busy === "preview"} disabled={!!busy} onClick={() => run("preview")}>{t("catalog.impact")}</Button>
          <Button type="primary" loading={busy === "save"} disabled={!!busy || !changes.length || outdated}
            onClick={() => run("save")}>{t("definitions.desk.publish")}</Button>
        </div>}>
        <div className="space-y-4">
          <p className="text-sm text-text-muted">{t("definitions.desk.scope")}</p>
          {outdated && !busy && <Alert type="warning" showIcon title={t("definitions.desk.stale")} />}
          <ErrorMessage error={error} />
          <h2 className="font-semibold text-text-strong">{changeCount}</h2>
          <ul className="max-h-[35dvh] divide-y divide-line-subtle overflow-y-auto">
            {changes.map(({ code, section, action }) => (
              <li key={section + "/" + code} className="flex items-center gap-2 py-2">
                <span className={action === "deleted" ? "text-danger-soft" : "text-text-muted"}>{t(`collaboration.${action}`)}</span>
                <span className="text-text-muted">{t(`catalog.${section}`)}</span>
                {action === "deleted" || section === "structure"
                  ? <code className="min-w-0 break-all">{code}</code>
                  : <button type="button" className="mf-focus min-w-0 cursor-pointer break-all text-left font-mono text-primary hover:underline"
                      onClick={() => locate(section, code)}>{code}</button>}
              </li>
            ))}
          </ul>
          <label className="block text-sm text-text-body">{t("catalog.editNote")}
            <Input.TextArea value={note} disabled={!!busy} onChange={(event) => setNote(event.target.value)} rows={3} />
          </label>
          {impact && (impact.issues.length ? <Alert type="error" showIcon title={t("catalog.impact")}
            description={<ul className="max-h-60 overflow-auto break-words">{impact.issues.map((x, i) => <li key={i}>{x}</li>)}</ul>} /> :
            <Alert type="success" showIcon title={t("catalog.noIssues")} />)}
          {!!impact?.dangling_references?.length && <details className="text-sm text-warn-soft">
            <summary className="cursor-pointer">{t("definitions.desk.dangling", { count: impact.dangling_references.length })}</summary>
            <ul className="max-h-56 divide-y divide-line-subtle overflow-y-auto text-xs text-text-body">
              {impact.dangling_references.map((item, i) => <li key={i} className="break-all py-1">
                {item.id} · {item.field || item.relation_type} → {item.value}
              </li>)}
            </ul>
          </details>}
        </div>
      </Drawer>
    </div>
  );
}
