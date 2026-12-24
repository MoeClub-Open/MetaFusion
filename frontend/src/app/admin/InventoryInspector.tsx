"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Button, Checkbox, Segmented, Typography } from "antd";
import { ArrowUpRight, GitMerge, Pencil } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import { useAuth } from "@/lib/authContext";
import { can, canEditEntity, CATALOG_ENTITY_MERGE } from "@/lib/permissions";
import { EntityLifecycleActions } from "@/components/editor/EntityLifecycle";
import { getFieldName, getKindName, resolveLocalizedName, useDefinitions } from "@/lib/definitions";
import { isCompatibleMergeTarget } from "@/lib/mergeTarget";
import { safeExternalAuthorityURL } from "@/lib/externalAuthorityURL";
import { FieldValue } from "@/components/catalog/TemplateAttributeSections";
import { RelationshipBrowser } from "@/components/workbench/RelationshipBrowser";
import { EntryHint } from "@/components/workbench/EntryHint";
import { duplicateTitles } from "@/lib/linkBrowser";
import { equivalentValue, inventoryLanguage, type InventoryRecord } from "./entityInventory";

type InspectorProps = {
  records: InventoryRecord[];
  known: ReadonlyMap<string, InventoryRecord>;
  onMerge: (source: string, target?: string) => void;
};

export function InventoryInspector({ records, known, onMerge }: InspectorProps) {
  const { t, tr, locale } = useI18n();
  const { user } = useAuth();
  const { definitions, kinds } = useDefinitions();
  const [tab, setTab] = useState("fields");
  const [differences, setDifferences] = useState(false);
  const [left, right] = records;
  const compare = Boolean(right);
  const active = left.state === "active";
  const canMerge = can(user, CATALOG_ENTITY_MERGE) && active && (!compare || isCompatibleMergeTarget(left, right));
  const duplicates = duplicateTitles([...known.values()].map(row => row.title));
  const reference = (id: string) => {
    const entry = known.get(id);
    return <Link className="text-primary hover:underline" prefetch={false}
      href={`/catalog/${id}`} title={id}>{entry?.title || id}
      {entry && duplicates.has(entry.title) && <EntryHint id={id} attributes={entry.attributes} />}
    </Link>;
  };
  const rows: { key: string; label: string; cells: ReactNode[]; changed: boolean }[] = [];

  // 预览和对比共用一套字段定义。比较原始值，防止丢失本地化名称相同的不同枚举项。
  function add<T>(key: string, label: string, read: (row: InventoryRecord) => T, render: (value: T) => ReactNode) {
    const values = records.map(read);
    const changed = compare && !equivalentValue(values[0], values[1]);
    if (compare && differences && !changed) return;
    rows.push({ key, label, changed, cells: values.map(render) });
  }

  add("kind", t("admin.entities.colKind"), (row) => row.kind,
    (code) => getKindName(kinds, code, locale, tr("catalog.kind." + code, code)));
  add("state", t("admin.entities.colStatus"), (row) => row.state,
    (state) => state === "active" ? t("admin.entities.stateActive") : tr("catalog.state." + state, state));
  add("version", t("admin.entities.colVersion"), (row) => row.version, (version) => version);
  add("language", t("catalog.originalLanguage"), (row) => row.original_language, inventoryLanguage);
  const structureFields = new Map(records.flatMap((row) => definitions?.structure?.[row.kind]?.fields ?? [])
    .map((field) => [field.code, field]));
  for (const [code, field] of structureFields) {
    add("structure:" + code, resolveLocalizedName(field.names, locale, code),
      (row) => (row as Record<string, unknown>)[code], (id) => typeof id === "string" && id ? reference(id) : "—");
  }
  if (records.some((row) => row.number || row.position)) {
    add("number", t("catalog.number"), (row) => row.number, (value) => value || "—");
    add("position", t("catalog.position"), (row) => row.position, (value) => value ?? "—");
  }
  if (records.some((row) => row.redirect_id)) {
    add("redirect", t("admin.browser.redirect"), (row) => row.redirect_id,
      (id) => id ? <Link className="text-primary hover:underline" href={`/catalog/${id}`}>{id}</Link> : "—");
  }
  // 发行对象和实际收录都是有序关系，单看普通属性会把不同版次的收录内容漏掉。
  for (const key of ["subjects", "contents"] as const) {
    if (!records.some((row) => row[key]?.length)) continue;
    add(key, t(`catalog.${key}`), (row) => row[key], (entries) => !entries?.length ? "—" :
      entries.map((entry, index) => {
        const id = "work_id" in entry ? entry.work_id : entry.expression_id;
        const qualifiers = "work_id" in entry ? entry.role : entry.locator;
        return <div key={index} className="mb-1 [overflow-wrap:anywhere]">
          <div className="flex gap-2"><span className="text-text-muted tabular-nums">{entry.position}</span>{reference(id)}</div>
          {typeof qualifiers === "string" && <div>{qualifiers}</div>}
          {Object.entries({ ...(typeof qualifiers === "object" ? qualifiers : {}), ...entry.attributes }).map(([code, value]) =>
            <div key={code} className="flex flex-wrap gap-x-2"><span className="text-text-muted">{getFieldName(definitions, code, locale)}</span><FieldValue code={code} value={value}
              defs={definitions} locale={locale} resolveReferences={false} includeHidden /></div>)}
        </div>;
      }));
  }
  const languages = new Set(records.flatMap((row) => Object.keys(row.translations ?? {})));
  for (const language of languages) {
    add("title:" + language, inventoryLanguage(language), (row) => {
      const item = row.translations?.[language];
      return item && { title: item.title, nonofficial: !!item.nonofficial, aliases: item.aliases ?? [], other: item.nonofficial_aliases ?? [] };
    }, (names) => names ? <>
      <div>{names.title || "—"} {names.nonofficial && <span className="text-text-muted">{t("entity.titles.nonofficialBadge")}</span>}</div>
      {!!names.aliases.length && <ul className="text-text-muted">{names.aliases.map((name, i) => <li key={i}>{name}</li>)}</ul>}
      {!!names.other.length && <div><span className="text-text-muted">{t("catalog.nonofficialAliasesShort")}</span>
        <ul>{names.other.map((name, i) => <li key={i}>{name}</li>)}</ul></div>}
    </> : "—");
  }
  for (const key of new Set(records.flatMap((row) => Object.keys(row.attributes ?? {})))) {
    add("attribute:" + key, getFieldName(definitions, key, locale), (row) => row.attributes?.[key], (value) =>
      <FieldValue code={key} value={value} defs={definitions} locale={locale} resolveReferences={false} includeHidden />);
  }
  if (records.some((row) => row.external_links?.length)) {
    add("links", t("catalog.externalLinks"), (row) => row.external_links?.map(({ kind, external_id, url }) => ({ kind, external_id, url })),
      (links) => !links?.length ? "—" : links.map(({ kind, external_id, url }, i) => (
        <div key={i} className="flex flex-wrap gap-x-2 [overflow-wrap:anywhere]"><span className="text-text-muted">{kind}</span>
          {url && safeExternalAuthorityURL(url)
            ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{external_id || url}</a>
            : <span>{external_id || url}</span>}</div>
      )));
  }

  return <div className="space-y-3 text-[13px]">
    <div className={compare ? "grid grid-cols-2 gap-3" : ""}>
      {records.map((item) => <div className="min-w-0 space-y-1.5" key={item.id}>
        <h3 className="font-semibold text-base text-text-strong break-words">{item.title}</h3>
        <Typography.Text className="break-all" type="secondary" copyable={{ text: item.id, tooltips: [t("common.copy"), t("common.copied")] }}>
          <span className="font-mono text-xs">{item.id}</span>
        </Typography.Text>
        {item.state === "active" && <div className="flex flex-wrap items-center gap-3 pt-1">
          <Link className="mf-focus inline-flex items-center gap-1 text-primary hover:underline" href={`/catalog/${item.id}`}><ArrowUpRight size={14} />{t("admin.entities.open")}</Link>
          {canEditEntity(user, item) && <Link className="mf-focus inline-flex items-center gap-1 text-primary hover:underline" prefetch={false} href={`/catalog/${item.id}?edit=1`}><Pencil size={13} />{t("catalog.edit")}</Link>}
        </div>}
      </div>)}
    </div>
    {compare ? <Checkbox checked={differences} onChange={(event) => setDifferences(event.target.checked)}>{t("admin.browser.different")}</Checkbox> :
      <div className="overflow-x-auto"><Segmented value={tab} onChange={setTab} options={[
        { value: "fields", label: t("admin.browser.preview") },
        ...(active ? [{ value: "relations", label: t("entity.page.relationsTitle") }] : []),
        { value: "raw", label: t("admin.browser.raw") },
      ]} /></div>}
    {tab === "relations" && active && <RelationshipBrowser subjectId={left.id} subjectLabel={left.title} />}
    {tab === "raw" && <pre className="whitespace-pre-wrap break-all bg-surfaceSubtle rounded-control p-3 text-xs">{JSON.stringify(left, null, 2)}</pre>}
    {tab === "fields" && <div className="divide-y divide-line-subtle border-y border-line-subtle">
      {!rows.length && <p className="py-3 text-text-muted">{t("admin.browser.noChanges")}</p>}
      {rows.map(({ key, label, cells, changed }) => <div key={key} className={`grid gap-x-3 gap-y-1 py-2 ${compare ? "grid-cols-2" : "grid-cols-[minmax(5rem,30%)_minmax(0,1fr)]"} ${changed ? "bg-primary/5" : ""}`}>
        <div className={`break-words text-xs ${compare ? "col-span-2" : ""} ${changed ? "font-semibold text-primary" : "text-text-muted"}`}>{label}</div>
        {cells.map((cell, i) => <div className="min-w-0 break-words text-text-strong" key={records[i].id}>{cell}</div>)}
      </div>)}
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      {!compare && <EntityLifecycleActions source={left} hideMerge />}
      {canMerge && <Button icon={<GitMerge size={14} />} onClick={() => onMerge(left.id, right?.id)}>
        {compare ? t("admin.browser.mergePair") : t("admin.entities.merge")}
      </Button>}
    </div>
  </div>;
}
