"use client";

import { changeOperation } from "@/lib/lifecycle";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, FileText, GitCompare, Network, Pencil, Search, X } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import { useTitleDisplayOrder } from "@/hooks/useTitleDisplayOrder";
import { getKindName, getRelationName, useDefinitions } from "@/lib/definitions";
import type { Workspace, WorkspaceChange } from "@/lib/api/collaboration";
import { Select } from "@/components/ui/Select";
import { changeRows, filterChangeRows, type ObjectFilter } from "./changeDesk";

const pageSize = 20;
const initial: ObjectFilter = { target: "all", status: "all", query: "" };
const action = "mf-focus inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium text-text-body hover:bg-surfaceHover hover:text-primary disabled:opacity-40 max-sm:min-h-11";

/** 本面板只读副本快照，提交表单始终由父组件按完整副本处理。 */
export function WorkspaceChanges({ workspace, editable, openDiff }: {
  workspace: Workspace;
  editable: boolean;
  openDiff: (change: WorkspaceChange, oldLabel: string, newLabel: string) => void;
}) {
  const { t, locale } = useI18n();
  const order = useTitleDisplayOrder();
  const { definitions, kinds, relationshipRules } = useDefinitions();
  const [filter, setFilter] = useState(initial);
  const [page, setPage] = useState(1);
  const rows = useMemo(() => changeRows(workspace.id, workspace.objects, {
    locale, order,
    kind: code => getKindName(kinds, code, locale),
    relation: code => getRelationName(definitions, code, true, locale, relationshipRules),
  }), [workspace.id, workspace.objects, definitions, kinds, relationshipRules, locale, order]);
  const records = useMemo(() => filterChangeRows(rows, filter), [rows, filter]);
  const counts = useMemo(() => {
    const result = { all: rows.length, uncommitted: 0, committed: 0, unchanged: 0, entity: 0, relation: 0 };
    for (const row of rows) { result[row.status]++; result[row.object.target]++; }
    return result;
  }, [rows]);
  const pages = Math.max(1, Math.ceil(records.length / pageSize));
  const current = Math.min(pages, page);
  const visible = records.slice((current - 1) * pageSize, current * pageSize);
  const hidden = counts.uncommitted - visible.filter(row => row.object.dirty).length;
  const statusLabels = {
    all: t("common.all"), uncommitted: t("collaboration.uncommitted"),
    committed: t("collaboration.committed"), unchanged: t("changeDesk.unchanged"),
  };
  const update = (patch: Partial<ObjectFilter>) => { setFilter({ ...filter, ...patch }); setPage(1); };

  return <div className="@container mt-4 min-w-0 space-y-2.5">
    <div className="flex flex-wrap gap-1" role="group" aria-label={t("changeDesk.status")}>
      {(["all", "uncommitted", "committed", "unchanged"] as const).map(value => (
        <button type="button" key={value} aria-pressed={filter.status === value}
          onClick={() => update({ status: value })}
          className={`${action} ${filter.status === value ? "bg-primary/10 text-primary" : ""}`}>
          {statusLabels[value]} <span className="tabular-nums">{counts[value]}</span>
        </button>
      ))}
    </div>
    <div className="grid min-w-0 gap-2 @md:grid-cols-[minmax(0,1fr)_auto]">
      <label className="flex min-w-0 items-center gap-2 rounded-control border border-line bg-background px-2.5 focus-within:border-primary">
        <Search className="size-4 shrink-0 text-text-muted" aria-hidden />
        <input type="search" className="min-h-9 w-full min-w-0 bg-transparent text-sm text-text-strong"
          value={filter.query} aria-label={t("changeDesk.search")} placeholder={t("changeDesk.search")}
          onChange={event => update({ query: event.target.value })} />
      </label>
      <Select aria-label={t("changeDesk.target")} value={filter.target}
        onChange={value => update({ target: value as ObjectFilter["target"] })}
        options={([
          ["all", t("changeDesk.target")], ["entity", t("collaboration.entity")], ["relation", t("collaboration.relation")],
        ] as const).map(([value, name]) => ({ value, label: `${name} · ${counts[value]}` }))} />
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
      <span role="status">{t("changeDesk.count", { shown: records.length, total: rows.length })}</span>
      {(filter.query || filter.status !== "all" || filter.target !== "all") &&
        <button type="button" className={action} onClick={() => update(initial)}>
          <X className="size-3.5" aria-hidden />{t("catalog.emptyAction")}
        </button>}
    </div>
    {!records.length ? <p className="py-4 text-center text-sm text-text-muted">{t("catalog.empty")}</p> :
      <ul className="max-h-[52dvh] divide-y divide-line-subtle overflow-y-auto border-y border-line"
        key={JSON.stringify([current, filter.target, filter.status, filter.query])}>
        {visible.map(({ object, title, href, type, status }) => {
          const Icon = object.target === "relation" ? Network : FileText;
          const before = object.dirty ? object.committed : object.base;
          const operation = changeOperation(before, object.document);
          return <li key={`${object.target}:${object.id}`}
            className="flex min-w-0 flex-col gap-1 px-1.5 py-2 hover:bg-surfaceSubtle @lg:flex-row @lg:items-center @lg:justify-between">
            <div className="flex min-w-0 gap-2">
              <Icon className="mt-0.5 size-4 shrink-0 text-text-muted" aria-label={t(`collaboration.${object.target}`)} />
              <div className="min-w-0">
                <p className="text-sm font-medium break-words text-text-strong">{title}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
                  <span className="break-all">{type}</span>
                  <span className={object.dirty ? "text-warn-soft" : ""}>{statusLabels[status]}</span>
                  {status !== "unchanged" && <span className={!object.document || operation === "editor.lifecycle.delete" ? "text-danger" : "text-text-body"}>{t(operation)}</span>}
                  <span title={object.id} className="font-mono text-[11px] text-text-faint">{object.id.slice(-8)}</span>
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
              {status !== "unchanged" && <button type="button" className={action}
                onClick={() => openDiff({
                  target: object.target, id: object.id, base_version: object.base_version,
                  base: object.base, before, after: object.document,
                }, t(object.dirty ? "collaboration.committedVersion" : "collaboration.base"),
                t(object.dirty ? "collaboration.workingCopy" : "collaboration.committedVersion"))}>
                <GitCompare className="size-3.5" aria-hidden />{t("collaboration.viewDiff")}
              </button>}
              {href && editable && <Link href={href} prefetch={false} className={action}>
                <Pencil className="size-3.5" aria-hidden />{t("collaboration.edit")}
              </Link>}
            </div>
          </li>;
        })}
      </ul>}
    {pages > 1 && <nav className="flex items-center justify-end gap-2 text-xs text-text-muted" aria-label={t("pagination.label")}>
      <button type="button" className={action} disabled={current === 1} onClick={() => setPage(current - 1)}
        aria-label={t("pagination.prev")}><ChevronLeft className="size-4" /></button>
      <span className="tabular-nums">{current} / {pages}</span>
      <button type="button" className={action} disabled={current === pages} onClick={() => setPage(current + 1)}
        aria-label={t("pagination.next")}><ChevronRight className="size-4" /></button>
    </nav>}
    {editable && hidden > 0 && <p role="status" className="text-xs text-warn-soft">
      {t("changeDesk.scope", { count: counts.uncommitted, hidden })}
    </p>}
  </div>;
}
