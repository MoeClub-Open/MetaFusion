"use client";

import { changeOperation } from "@/lib/lifecycle";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "antd";
import { ArrowUpRight, Check, ChevronRight, FilePenLine, FileText, GitCompare, Disc3, PanelRight } from "lucide-react";
import { useI18n } from "@/i18n/I18nProvider";
import { getFieldName, getKindName, getRelationName, useDefinitions } from "@/lib/definitions";
import type { Workspace, WorkspaceObject } from "@/lib/api/collaboration";
import type { CatalogAssetContext } from "@/lib/catalogAssetPreview";
import { local, type Entity } from "./api";
import { RevisionDiffInspector } from "./RevisionDiffInspector";
import { editorChanges, editorObjectHref, type EditorChange } from "./editorChanges";
import styles from "./EditorDesk.module.css";

type DeskProps = {
  editorId: string;
  entity: Entity;
  baseline: Entity;
  workspace: Workspace;
  assetContext?: CatalogAssetContext;
  pendingCount: number;
  treeCount: number;
  dirty: boolean;
  saving: boolean;
  saved: boolean;
  saveDisabled: boolean;
  sections: { id: string; label: string }[];
  active: string;
  onSelect: (section: string, change?: EditorChange) => void;
  children: ReactNode;
};

/** 保持单一编辑器实例。分区切换只改变可见性，打开副本对象才切换文档。 */
export function EditorDesk({ editorId, entity, baseline, workspace, assetContext, pendingCount, treeCount,
  dirty, saving, saved, saveDisabled, sections, active, onSelect, children }: DeskProps) {
  const { t, locale } = useI18n();
  const { definitions, kinds } = useDefinitions();
  const [inspect, setInspect] = useState(false);
  const [diff, setDiff] = useState<WorkspaceObject | "local">();
  const changes = useMemo(() => editorChanges(baseline, entity, pendingCount), [baseline, entity, pendingCount]);
  const changeCount = changes.length + Number(treeCount > 0);
  const objects = useMemo(() => workspace.objects.filter((obj) => obj.target === "entity" && obj.document), [workspace]);
  const staged = useMemo(() => workspace.objects.filter((obj) => obj.dirty), [workspace]);
  // 窄屏直接落在「关系」或从页尾翻到下一分区时，横向滚动条也需跟上选中项。
  useEffect(() => {
    const tab = document.getElementById(`${editorId}-${active}-tab`);
    const rail = tab?.parentElement;
    if (!tab || !rail) return;
    const reveal = () => {
      if (rail.scrollWidth <= rail.clientWidth) return;
      const area = rail.getBoundingClientRect(), item = tab.getBoundingClientRect();
      if (item.left < area.left) rail.scrollLeft += item.left - area.left;
      else if (item.right > area.right) rail.scrollLeft += item.right - area.right;
    };
    reveal();
    // 跨过三栏断点或切换界面语言后，当前分区仍需在横向导航的可见区内。
    const observer = new ResizeObserver(reveal);
    observer.observe(rail);
    observer.observe(tab);
    return () => observer.disconnect();
  }, [active, editorId, locale]);
  const currentTitle = entity.title.trim() || t("editor.untitled");
  const kind = getKindName(kinds, entity.kind, locale);
  const workspaceLabel = workspace.name || t("collaboration.unnamedWorkspace");
  const fieldLabels: Record<string, string> = {
    kind: t("catalog.kindLabel"), title: t("catalog.title"), original_language: t("catalog.originalLanguage"),
    translations: t("catalog.translations"), body: t("catalog.article.body"), pictures: t("catalog.pictures"),
    external_links: t("catalog.externalLinks"), subjects: t("catalog.subjects"), contents: t("catalog.contents"),
    position: t("catalog.position"), number: t("catalog.number"), relations: t("editor.section.relations"),
  };
  const labelFor = ({ field, attribute }: EditorChange) => {
    if (attribute === "tags") return t("catalog.tagsLabel");
    if (attribute) return getFieldName(definitions, attribute, locale);
    const structural = definitions?.structure?.[entity.kind]?.fields?.find((item) => item.code === field);
    return local(structural?.names, locale, "", fieldLabels[field] || field);
  };
  const select = (id: string, change?: EditorChange) => {
    setInspect(false);
    onSelect(id, change);
  };
  const tabs = <div role="tablist" aria-label={t("editor.sections")} className={styles.tabs}>
    {sections.map((section, index) => {
      return <button key={section.id} type="button" role="tab"
        id={`${editorId}-${section.id}-tab`} aria-controls={`${editorId}-${section.id}-panel`}
        aria-selected={active === section.id} tabIndex={active === section.id ? 0 : -1}
        onClick={() => select(section.id)}
        onKeyDown={(event) => {
          let next = index;
          if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % sections.length;
          else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index + sections.length - 1) % sections.length;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = sections.length - 1;
          else return;
          event.preventDefault();
          select(sections[next].id);
          document.getElementById(`${editorId}-${sections[next].id}-tab`)?.focus();
        }}>
        {section.label}
        <span className={`size-1.5 shrink-0 rounded-full bg-primary ${(section.id === "tree" && treeCount > 0) || changes.some((item) => item.section === section.id) ? "" : "invisible"}`} aria-label={t("editor.unsaved")} />
      </button>;
    })}
  </div>;

  // 使用完整页面导航，切换同一路由的新建对象也会重读对应副本，并触发未保存离开保护。
  const workspaceLink = <a className={styles.workspace} href={`/workspaces/${workspace.id}`} title={t("collaboration.editor.openWorkspace")}>
    <span className="min-w-0 flex-1 truncate">{workspaceLabel}</span><ArrowUpRight size={14} aria-hidden />
  </a>;
  const documents = <div className={styles.group}>
    <h3>{t("editor.desk.documents")}</h3>
    {objects.map((obj) => {
      const label = String(obj.document?.title || obj.id);
      return obj.id === entity.id ?
        <div key={obj.id} className={styles.current} aria-current="page"><FilePenLine size={14} /><span className="truncate">{currentTitle}</span></div> :
        <a key={obj.id} title={label} href={editorObjectHref(workspace.id, obj) ?? undefined} className={styles.line}>
          <FileText size={14} /><span className="truncate">{label}</span>
        </a>;
    })}
    <a className={styles.line} href={`/new?workspace=${workspace.id}`}><FilePenLine size={14} />{t("collaboration.createRecord")}</a>
  </div>;

  return <div className={styles.root}>
    <header className={styles.header} aria-label={t(entity.id ? "catalog.edit" : "catalog.create")}>
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h1 className="truncate text-base font-semibold text-text-strong" title={currentTitle}>{currentTitle}</h1>
        <span className={styles.kind}>{kind}</span>
      </div>
      <span role="status" className={styles.status}>
        {dirty ? t("editor.unsaved") : saved && <><Check size={14} aria-hidden />{t("collaboration.editor.saved")}</>}
      </span>
      <button type="button" className={styles.inspectButton} aria-label={t("editor.desk.inspector")}
        aria-expanded={inspect} aria-controls={`${editorId}-inspect`} onClick={() => setInspect((value) => !value)}>
        <PanelRight size={16} aria-hidden />{changeCount > 0 && <span>{changeCount}</span>}
      </button>
      <Button type="primary" htmlType="submit" disabled={saveDisabled} loading={saving}>
        {t(saving ? "catalog.saving" : "collaboration.editor.save")}
      </Button>
    </header>
    <div className={styles.columns}>
      <aside className={styles.navigation}>
        <div className={styles.desktop}>{workspaceLink}</div>
        {tabs}
        <div className={styles.desktop}>{documents}</div>
      </aside>

      <div className={styles.content}>{children}</div>

      <aside className={styles.inspector} data-open={inspect} id={`${editorId}-inspect`} aria-label={t("editor.desk.inspector")}>
        <div className={styles.small}>{workspaceLink}</div>
        {changeCount > 0 && <section className={styles.group}>
          <h3>{t("editor.desk.unsaved")}</h3>
          {treeCount > 0 && <button type="button" onClick={() => select("tree")} className={styles.line}>
            <Disc3 size={14} /><span className="flex-1">{t("releaseTree.pending", { count: treeCount })}</span><ChevronRight size={13} />
          </button>}
          {changes.map((item) => <button type="button" key={JSON.stringify(item)}
            onClick={() => select(item.section, item)} className={styles.line}>
            <span className="min-w-0 flex-1 break-words">{labelFor(item)}</span>
            {item.language && <span className="text-xs text-text-muted">{item.language}</span>}
            {item.section === "relations" && <span>{pendingCount}</span>}
            <ChevronRight size={13} aria-hidden />
          </button>)}
          {changes.some((item) => item.section !== "relations") && <Button onClick={() => setDiff("local")} block icon={<GitCompare size={14} />}>{t("editor.desk.compare")}</Button>}
        </section>}

        {staged.length > 0 && <section className={styles.group}>
          <h3>{t("editor.desk.staged")}</h3>
          {staged.map((obj) => {
            const doc = obj.document ?? obj.committed ?? obj.base;
            const label = obj.target === "relation" && typeof doc?.type === "string" ?
              getRelationName(definitions, doc.type, true, locale) : String(doc?.title || obj.id);
            return <button key={obj.id} type="button" className={styles.line} onClick={() => setDiff(obj)}
              title={`${t("collaboration.viewDiff")}\n${label}\n${obj.id}`}>
              <GitCompare size={14} aria-hidden />
              <span className="flex-1 truncate">{label}</span>
              <span className="text-xs text-text-muted">{t(changeOperation(obj.committed, obj.document))}</span>
            </button>;
          })}
        </section>}
        {entity.id && <section className={styles.group} aria-label={t("editor.desk.current")}>
          <div className="flex items-center justify-between text-xs text-text-muted">
            <span>{t("admin.entities.colVersion")} {entity.version}</span>
            <span>{entity.original_language}</span>
          </div>
          <p className="select-all font-mono text-[11px] text-text-muted [overflow-wrap:anywhere]">{entity.id}</p>
        </section>}
        <div className={styles.small}>{documents}</div>
      </aside>
    </div>
    {diff && <RevisionDiffInspector allowOps assetContext={assetContext} onClose={() => setDiff(undefined)}
      base={diff === "local" ? { label: t("collaboration.editor.base"), snapshot: baseline, version: baseline.version } :
        diff.committed === null ? null : { label: t("collaboration.committedVersion"), snapshot: diff.committed, version: diff.base_version }}
      current={diff === "local" ? { label: t("collaboration.editor.proposed"), snapshot: entity, version: entity.version } :
        { label: t("collaboration.workingCopy"), snapshot: diff.document ?? {}, version: diff.base_version + 1 }} />}
  </div>;
}
