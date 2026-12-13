"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight, Disc3, FileMusic, Layers, ListTree, Music2, Pencil, RotateCcw, Undo2 } from "lucide-react";
import type { Entity } from "@/components/catalog/api";
import { editorObjectHref } from "@/components/catalog/editorChanges";
import { useI18n } from "@/i18n/I18nProvider";
import type { Workspace } from "@/lib/api/collaboration";
import { useAuth } from "@/lib/authContext";
import { getKindName, getTermName, useDefinitions } from "@/lib/definitions";
import { canEditEntity } from "@/lib/permissions";
import { canExpandRelease, loadReleaseChildren, type ReleaseChild } from "./releaseTreeData";
import { editTreeRow, treeValues, validTreePosition, type TreeDrafts, type TreeValues } from "./releaseTreeEdits";

type TreeProps = {
  root: Entity;
  workspace: Workspace;
  active: boolean;
  drafts: TreeDrafts;
  setDrafts: Dispatch<SetStateAction<TreeDrafts>>;
};
type Controls = TreeProps & { refresh: number; collapse: number };
const action = "mf-focus inline-flex shrink-0 items-center justify-center gap-1 rounded-control px-2 min-h-8 cursor-pointer hover:bg-surfaceHover hover:text-primary max-sm:min-h-10";
const inputStyle = "w-full min-w-0 rounded-control border border-line-strong bg-surface px-2 py-1.5 text-sm text-text-strong focus:border-primary aria-invalid:border-danger";
const icons: Record<string, typeof Layers> = { release: Layers, medium: Disc3, track: Music2, expression: FileMusic };

export function ReleaseTree(props: TreeProps) {
  const { t } = useI18n();
  const { root, drafts, setDrafts } = props;
  const [refresh, reload] = useState(0);
  const [collapse, fold] = useState(0);
  const [review, setReview] = useState(false);
  const controls = { ...props, refresh, collapse };
  return <div className="min-w-0 space-y-3 text-[13px] text-text-body">
    <header className="flex flex-wrap items-center gap-1">
      <h2 className="mr-auto flex items-center gap-2 text-base font-semibold text-text-strong">
        <ListTree className="size-5 text-primary" />{t("releaseTree.title")}
      </h2>
      {drafts.size > 0 && <button type="button" aria-expanded={review} className={action + " bg-primary/10 text-primary"}
        onClick={() => setReview(!review)}>{t("releaseTree.pending", { count: drafts.size })}</button>}
      <button type="button" className={action} onClick={() => fold(v => v + 1)}>{t("releaseTree.fold")}</button>
      <button type="button" className={action} title={t("common.refresh")} aria-label={t("common.refresh")}
        onClick={() => reload(v => v + 1)}><RotateCcw size={15} /></button>
    </header>
    <p className="text-xs leading-relaxed text-text-muted">{t("releaseTree.hint")}</p>
    {review && drafts.size > 0 && <ul className="divide-y divide-line-subtle rounded-control border border-line bg-surface">
      {[...drafts].map(([id, { base, values }]) => {
        const before = treeValues(base);
        return <li key={id} className="flex items-center gap-2 px-3 py-2">
          <div className="min-w-0 flex-1 break-words">
            <b>{base.title}</b> <span className="font-mono text-xs text-text-muted">{id.slice(-8)}</span>
            {(["title", "position", "number"] as const).map(key => before[key] !== values[key] &&
              <div key={key} className="text-xs">{t(`catalog.${key}`)} · <del>{before[key] || "—"}</del> → <strong className="text-primary">{values[key] || "—"}</strong></div>)}
          </div>
          <button type="button" className={action} onClick={() => setDrafts(old => { const next = new Map(old); next.delete(id); return next; })}>
            <Undo2 size={14} />{t("releaseTree.undo")}
          </button>
        </li>;
      })}
    </ul>}
    <div className="overflow-hidden rounded-control border border-line bg-surface">
      <div className="flex items-center gap-2 border-b border-line bg-surfaceSubtle px-3 py-2">
        <Disc3 className="size-4 shrink-0 text-primary" /><strong className="min-w-0 truncate">{root.title}</strong>
        <code className="ml-auto text-xs text-text-muted" title={root.id}>{root.id?.slice(-8)}</code>
      </div>
      <ChildrenList parent={root} ancestors={[root.id!]} controls={controls} />
    </div>
  </div>;
}

// 展开时按直接归属加载；保留已展开子树，切换分区、刷新数据均不丢失本地修改。
function ChildrenList({ parent, ancestors, controls }: { parent: Entity; ancestors: string[]; controls: Controls }) {
  const { t } = useI18n();
  const { workspace, active, refresh } = controls;
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ stamp: string; items?: ReleaseChild[] }>();
  const stamp = JSON.stringify([parent.id, parent.kind, parent.medium_id, parent.release_id,
    parent.kind === "track" ? parent.contents : null, workspace.version, refresh, retry]);
  const loaded = result?.stamp === stamp;
  useEffect(() => {
    if (!active || loaded) return;
    const ctrl = new AbortController();
    loadReleaseChildren(parent, workspace, ctrl.signal).then(items => {
      if (!ctrl.signal.aborted) setResult({ stamp, items });
    }).catch(() => { if (!ctrl.signal.aborted) setResult({ stamp }); });
    return () => ctrl.abort();
  }, [active, loaded, stamp, workspace, parent]);
  const items = result?.items?.filter(child => child.entity.id && !ancestors.includes(child.entity.id));
  if (loaded && !items) return <div className="px-4 py-2 text-danger" role="alert">
    {t("catalog.listFailed")} <button type="button" className={action} onClick={() => setRetry(v => v + 1)}>{t("catalog.retry")}</button>
  </div>;
  if (!items) return <p className="px-4 py-3 text-xs text-text-muted" role="status">{t("common.loading")}</p>;
  if (!items.length && loaded) return <p className="px-4 py-3 text-xs text-text-muted">{t("releaseTree.empty")}</p>;
  return <ul aria-busy={!loaded} inert={!loaded} className={loaded ? "" : "opacity-60"}>
    {items.map(item => <TreeNode key={item.key} item={item} ancestors={ancestors} controls={controls} />)}
  </ul>;
}

function TreeNode({ item, ancestors, controls }: { item: ReleaseChild; ancestors: string[]; controls: Controls }) {
  const { t, locale } = useI18n();
  const { kinds, definitions } = useDefinitions();
  const { user } = useAuth();
  const { workspace, drafts, setDrafts, collapse } = controls;
  const { entity, role } = item;
  const id = entity.id!;
  const [openedAt, setOpenedAt] = useState<number>();
  const expanded = openedAt === collapse;
  const [editing, setEditing] = useState(false);
  const original = drafts.get(id);
  const values = original?.values ?? treeValues(entity);
  const editable = canEditEntity(user, entity);
  const ordered = entity.kind === "medium" || entity.kind === "track";
  const expandable = canExpandRelease(entity);
  const obj = workspace.objects.find(o => o.id === id && o.target === "entity");
  const href = obj ? editorObjectHref(workspace.id, obj) : `/catalog/${id}?edit=1&workspace=${workspace.id}`;
  const Icon = icons[entity.kind] ?? Layers;
  const kind = getKindName(kinds, entity.kind, locale);
  const label = values.title || t("editor.untitled");
  const attrs = entity.attributes ?? {};
  const detail = [kind, role && getTermName(definitions, "release_role", role, locale),
    entity.kind === "release" && attrs.edition_date, entity.kind === "release" && attrs.platform,
    entity.kind === "medium" && typeof attrs.format === "string" && getTermName(definitions, "format", attrs.format, locale),
    ordered && values.number, id.slice(-8)].filter(v => typeof v === "string" && v).join(" · ");
  const update = (patch: Partial<TreeValues>) => setDrafts(old => editTreeRow(old, entity, patch));
  const toggle = () => setOpenedAt(expanded ? undefined : collapse);
  return <li className="min-w-0 border-b border-line-subtle last:border-b-0">
    <div className={`flex items-center gap-1 py-1 pr-2 hover:bg-surfaceHover ${editing || original ? "bg-primary/5" : ""}`}>
      {expandable ? <button type="button" className={action} aria-expanded={expanded}
        aria-label={`${t(expanded ? "common.collapse" : "common.expand")} · ${label} · ${id.slice(-8)}`} onClick={toggle}>
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button> : <span className="w-8 shrink-0" />}
      <Icon className="mr-1 size-4 shrink-0 text-text-muted max-sm:hidden" />
      {(ordered || entity.kind === "expression") && <span className="min-w-5 text-xs tabular-nums text-text-muted">
        {ordered ? values.position : item.position}</span>}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {(original || obj?.dirty) && <span className={`size-1.5 shrink-0 rounded-full ${original ? "bg-primary" : "bg-success"}`}
            title={t(original ? "editor.unsaved" : "collaboration.uncommitted")} />}
          {expandable ? <button type="button" className="mf-focus min-w-0 cursor-pointer truncate text-left font-medium text-text-strong hover:text-primary"
            onClick={toggle} aria-expanded={expanded} title={label}>{label}</button> :
            <span className="truncate font-medium text-text-strong" title={label}>{label}</span>}
        </div>
        <p className="truncate text-xs text-text-muted" title={detail}>{detail}</p>
      </div>
      {editable && <button type="button" className={action} aria-expanded={editing}
        aria-label={`${t("common.edit")} · ${label} · ${id.slice(-8)}`} title={t("common.edit")}
        onClick={() => setEditing(!editing)}><Pencil size={14} /></button>}
      {href && editable && <a className={action} href={href} title={t("releaseTree.open")}
        aria-label={`${t("releaseTree.open")} · ${label}`}><ArrowUpRight size={15} /></a>}
    </div>
    {editing && editable && <div className="flex flex-wrap items-end gap-2 border-y border-line-subtle bg-surfaceSubtle p-3 text-xs">
      <label className="min-w-0 flex-[3_1_12rem] space-y-1">
        <span>{t("catalog.title")}</span>
        <input className={inputStyle} value={values.title} aria-invalid={!values.title.trim()}
          onChange={event => update({ title: event.target.value })} />
      </label>
      {ordered && <>
        <label className="min-w-0 flex-[1_1_6rem] space-y-1">
          <span>{t("catalog.number")}</span>
          <input value={values.number} className={inputStyle} onChange={event => update({ number: event.target.value })} />
        </label>
        <label className="min-w-0 flex-[1_1_5rem] space-y-1">
          <span>{t("catalog.position")}</span>
          <input value={values.position} className={inputStyle} inputMode="numeric" aria-invalid={!validTreePosition(values.position)}
            onChange={event => update({ position: event.target.value })} />
        </label>
      </>}
      {original && <button type="button" className={action} onClick={() => update(treeValues(original.base))}>
        <Undo2 size={14} />{t("releaseTree.undo")}</button>}
      <button type="button" className={action} onClick={() => setEditing(false)}>{t("common.collapse")}</button>
      {entity.kind === "expression" && <span className="basis-full text-text-muted">{t("releaseTree.shared")}</span>}
    </div>}
    {expanded && <div className="ml-4 border-l border-line-strong sm:ml-6">
      <ChildrenList parent={entity} ancestors={[...ancestors, id]} controls={controls} />
    </div>}
  </li>;
}
