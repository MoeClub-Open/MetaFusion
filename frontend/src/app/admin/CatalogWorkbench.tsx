"use client";

import { EntityBrowser } from "./EntityBrowser";
import { DEFAULT_QUERY } from "./entityInventory";
import { RelationshipExplorer } from "@/components/workbench/RelationshipBrowser";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/lib/authContext";
import { useI18n } from "@/i18n/I18nProvider";
import { PullRequestQueue } from "@/components/catalog/PullRequestReview";
import { AssistantAdmin } from "@/components/assistant/AssistantAdmin";
import { CuratorAdmin } from "@/components/curator/CuratorAdmin";
import { PublicSourcesAdmin } from "@/components/admin/PublicSourcesAdmin";
import { DefinitionsEditor, DefinitionDraftProvider } from "@/components/catalog/DefinitionsEditor";
import { ChangeNote } from "@/components/catalog/Fields";
import type { Source } from "@/components/catalog/api";
import { useDefinitions, getKindName } from "@/lib/definitions";
import { PageContainer } from "@/components/ui/PageShell";
import { Select } from "@/components/ui/Select";
import { TabPanel } from "@/components/ui/TabPanel";
import { ExternalDatabasesTab } from "./components/tabs/ExternalDatabasesTab";
import { RateLimitsTab } from "./components/tabs/RateLimitsTab";
import { ShelvesTab } from "./components/tabs/ShelvesTab";
import { ExchangeTab } from "./components/tabs/ExchangeTab";
import { CATALOG_LIFECYCLE_MANAGE, can } from "@/lib/permissions";
import { fetchApi } from "@/lib/api";
import { localizeCatalogError } from "@/lib/catalogErrors";
import { ConfirmDialog } from "@/components/oauth/ConfirmDialog";
import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard,
  Sliders,
  CheckSquare,
  GitMerge,
  Cpu,
  Network,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowUpRight,
  Globe,
  Gauge,
  Bot,
} from "lucide-react";

import { CatalogOverview } from "./CatalogOverview";
import { isCompatibleMergeTarget } from "@/lib/mergeTarget";
import { canUseCatalogAdminTab, type CatalogAdminTab as AdminTab } from "@/lib/catalogAdminNavigation";

const NAV_GROUPS: { labelKey: string; tabs: { id: AdminTab; labelKey: string; icon: LucideIcon }[] }[] = [
  { labelKey: "admin.nav.work", tabs: [
    { id: "overview", labelKey: "admin.tab.overview", icon: LayoutDashboard },
    { id: "reviews", labelKey: "collaboration.pullRequests", icon: CheckSquare },
    { id: "entities", labelKey: "admin.nav.entities", icon: Layers },
    { id: "relations", labelKey: "deskLinks.title", icon: Network },
    { id: "merge", labelKey: "admin.tab.merge", icon: GitMerge },
  ] },
  { labelKey: "admin.nav.catalogConfig", tabs: [
    { id: "definitions", labelKey: "admin.tab.definitions", icon: Sliders },
    { id: "shelves", labelKey: "admin.tab.shelves", icon: LayoutDashboard },
    { id: "extdb", labelKey: "admin.tab.extdb", icon: Globe },
    { id: "publicSources", labelKey: "admin.publicSources.title", icon: Globe },
  ] },
  { labelKey: "admin.nav.operations", tabs: [
    { id: "curator", labelKey: "admin.tab.curator", icon: Bot },
    { id: "assistant", labelKey: "assistant.admin.title", icon: Cpu },
    { id: "ratelimits", labelKey: "admin.tab.ratelimits", icon: Gauge },
    { id: "exchange", labelKey: "admin.tab.exchange", icon: ArrowUpRight },
  ] },
];

export function CatalogWorkbench({ active }: { active: boolean }) {
  const { user } = useAuth();
  const { t, tr, locale } = useI18n();

  const { kinds } = useDefinitions();

  // 层级名与可选项：服务端 definitions.kinds 优先，服务端未给时退回内置骨架清单，
  // 字典只作名称兜底（缺键退原始码）。
  const kindLabel = (code: string) => getKindName(kinds, code, locale, tr(`catalog.kind.${code}`, code));
  const [compactNav, setCompactNav] = useState(false);
  const [query, setQuery] = useState(DEFAULT_QUERY);

  const [activeTab, setActiveTab] = useState<AdminTab>("overview");
  const visibleGroups = useMemo(() => NAV_GROUPS.map((group) => ({
    ...group, tabs: group.tabs.filter((item) => canUseCatalogAdminTab(user, item.id)),
  })).filter((group) => group.tabs.length > 0), [user]);
  const visibleTabs = visibleGroups.flatMap((group) => group.tabs);
  const visibleTabsKey = visibleTabs.map((item) => item.id).join(",");
  const currentTab = visibleTabs.some((item) => item.id === activeTab) ? activeTab : (visibleTabs[0]?.id || "overview");
  const mayManageLifecycle = can(user, CATALOG_LIFECYCLE_MANAGE);
  const selectTab = (tab: AdminTab) => {
    if (!canUseCatalogAdminTab(user, tab)) return;
    setActiveTab(tab);
    if (window.location.hash !== `#${tab}`) window.history.pushState(null, "", `#${tab}`);
  };
  useEffect(() => {
    if (!active) return;
    const syncFromUrl = () => {
      const hash = window.location.hash.slice(1);
      setActiveTab(visibleTabs.some((item) => item.id === hash) ? hash as AdminTab : (visibleTabs[0]?.id || "overview"));
    };
    syncFromUrl();
    window.addEventListener("popstate", syncFromUrl);
    window.addEventListener("hashchange", syncFromUrl);
    return () => {
      window.removeEventListener("popstate", syncFromUrl);
      window.removeEventListener("hashchange", syncFromUrl);
    };
  }, [visibleTabsKey, active]);
  // Merge form states
  const [mergeSource, setMergeSource] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");
  const [mergeNote, setMergeNote] = useState("");
  const [mergeMessage, setMergeMessage] = useState("");
  // 合并结果的成功/失败由状态位决定配色：原先靠 "Error: " 前缀判定，等于把英文前缀写进流程。
  const [mergeError, setMergeError] = useState(false);
  const [merging, setMerging] = useState(false);
  const mergeBusy = useRef(false);
  const [mergePreview, setMergePreview] = useState<{source: Record<string, any>; target: Record<string, any>; note: string; sources: Source[]} | null>(null);
  const handleMergeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const sourceId = mergeSource.trim();
    const targetId = mergeTarget.trim();
    if (mergeBusy.current || !mayManageLifecycle) return;
    mergeBusy.current = true;
    setMerging(true);
    setMergeMessage("");
    setMergeError(false);
    try {
      // 前置校验与 lifecycle.go 的合并约束同一口径：源与目标要读得到、同 kind、
      // 同归属（作品/发行版/载体/父级/内容单元）、目标已发布、源不是已删除/已合并。
      // 少任何一条，服务端只会回 invalid_merge_target / invalid_state——先在本地讲清楚。
      const pair = await Promise.all([
        fetchApi<Record<string, any>>(`/catalog/entities/${encodeURIComponent(sourceId)}`),
        fetchApi<Record<string, any>>(`/catalog/entities/${encodeURIComponent(targetId)}`),
      ]);
      const [source, target] = pair;
      if (source.state === "deleted" || source.state === "merged") {
        setMergeError(true);
        setMergeMessage(t("admin.console.mergeSourceRetired"));
        return;
      }
      if (!isCompatibleMergeTarget(source, target)) {
        setMergeError(true);
        setMergeMessage(t("admin.console.mergeInvalidTarget"));
        return;
      }
      setMergePreview({source, target, note: mergeNote.trim(), sources: []});
    } catch (err) {
      setMergeError(true);
      setMergeMessage(localizeCatalogError(String((err as Error).message || err), t));
    } finally {
      mergeBusy.current = false;
      setMerging(false);
    }
  };

  const confirmMerge = async () => {
    if (!mergePreview || mergeBusy.current || !mayManageLifecycle) return;
    const {source, target, note, sources} = mergePreview;
    mergeBusy.current = true;
    setMerging(true);
    try {
      await fetchApi(`/catalog/entities/${encodeURIComponent(source.id)}/lifecycle`, {
        method: "POST",
        body: JSON.stringify({ target_id: target.id, expected_version: source.version,
          edit_note: note, sources }),
      });
      setMergeError(false);
      setMergeMessage(t("admin.console.mergeSuccess"));
      setMergeSource(""); setMergeTarget(""); setMergeNote("");
    } catch (err) {
      setMergeError(true);
      setMergeMessage(localizeCatalogError(String((err as Error).message || err), t));
    } finally {
      setMergePreview(null);
      mergeBusy.current = false;
      setMerging(false);
    }
  };

  return (
    <div className="flex flex-col bg-background text-text-strong [--radius-control:0px] [--radius-card:0px]">
      <PageContainer width="workspace" className="py-4 flex-1 flex flex-col lg:flex-row gap-4">
        {/* Left Sidebar */}
        <aside className={`w-full shrink-0 lg:sticky lg:top-24 lg:self-start lg:max-h-[calc(100vh-7rem)] lg:overflow-y-auto lg:border-r lg:border-line lg:bg-surface ${compactNav ? "lg:w-14" : "lg:w-56"}`}>
          <div className="lg:hidden">
            <label htmlFor="admin-section" className="sr-only">
              {t("admin.nav.section")}
            </label>
            <Select
              id="admin-section"
              value={currentTab}
              onChange={(v) => selectTab(v as AdminTab)}
              options={visibleGroups.flatMap((group) =>
                group.tabs.map((item) => ({ value: item.id, label: t(item.labelKey) }))
              )}
              aria-label={t("admin.nav.section")}
            />
          </div>
          {/* 目录导航避开管理中心顶栏与工作区切换行。 */}
          <nav aria-label={t("admin.nav.section")} className="hidden lg:block space-y-2">
            <button type="button" aria-label={t("admin.browser.toggleNav")} title={t("admin.browser.toggleNav")}
              aria-expanded={!compactNav} onClick={() => setCompactNav(!compactNav)}
              className={`mf-focus flex h-10 w-full items-center px-4 text-xs font-medium text-text-muted hover:bg-surfaceHover ${compactNav ? "justify-center" : "justify-between"}`}>
              {!compactNav && t("admin.nav.section")}
              {compactNav ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
            </button>
            {visibleGroups.map((group) => (
              <div key={group.labelKey} className="border-t border-line pt-2">
                <div className={compactNav ? "sr-only" : "px-4 py-1 text-xs font-medium text-text-muted"}>
                  {t(group.labelKey)}
                </div>
                {group.tabs.map((item) => {
                  const Icon = item.icon;
                  const active = currentTab === item.id;
                  return (
                    <button
                      key={item.id}
                      title={compactNav ? t(item.labelKey) : undefined}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => selectTab(item.id)}
                      className={`mf-focus w-full flex min-h-10 items-center gap-3 px-4 py-2 text-sm text-left transition-colors ${compactNav ? "justify-center" : ""} ${active ? "bg-surfaceHover text-text-strong font-semibold shadow-[inset_4px_0_var(--primary-color)]" : "text-text-body hover:text-text-strong hover:bg-surfaceHover"}`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className={compactNav ? "sr-only" : "flex-1"}>{t(item.labelKey)}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

        </aside>

        {/* Right Main Workbench */}
        {/* key 让每次切换页签都重放进入动画；外层统一包裹层保证各页签的首元素落在同一纵向位置 */}
        <DefinitionDraftProvider key={user?.id}>
        <TabPanel activeKey={currentTab} spacing="none" className="flex-1 min-w-0">
          {/* 工作台控件使用统一的紧凑主题，避开旧后台按标签名覆盖尺寸的样式。 */}
          <div data-mf-admin-content={currentTab === "entities" || currentTab === "relations" ? undefined : ""}
            className="space-y-3 [&>*:first-child]:mt-0">
          {currentTab === "overview" && <CatalogOverview />}

          {currentTab === "entities" && mayManageLifecycle && (
            <EntityBrowser active={active} query={query} onQuery={setQuery}
              onMerge={(source, target) => {
                setMergeSource(source);
                setMergeTarget(target ?? "");
                setMergeMessage("");
                setMergeNote("");
                selectTab("merge");
              }} />
          )}
          {currentTab === "relations" && <RelationshipExplorer />}

          {currentTab === "definitions" && <DefinitionsEditor />}

          {currentTab === "extdb" && <ExternalDatabasesTab />}

          {currentTab === "shelves" && <ShelvesTab />}

          {currentTab === "ratelimits" && <RateLimitsTab />}

          {currentTab === "reviews" && <PullRequestQueue />}

          {currentTab === "merge" && (
            <div className="space-y-3">
              <div className="flex min-h-8 items-center">
                <h2 className="text-base font-semibold text-text-strong mb-1">
                  {t("admin.console.mergeTitle")}
                </h2>
              </div>

              <form onSubmit={handleMergeSubmit} className="space-y-3 max-w-2xl">
                <div>
                  <label htmlFor="merge-source" className="block text-xs font-medium text-text-body mb-1">
                    {t("admin.console.sourceUuid")}
                  </label>
                  <input
                    type="text"
                    required
                    id="merge-source"
                    value={mergeSource}
                    onChange={(e) => setMergeSource(e.target.value)}
                    placeholder={t("admin.entityUuidPlaceholder")}
                    className="w-full p-2.5 rounded-lg bg-surfaceSubtle border border-line text-xs font-mono text-text-strong placeholder:text-text-faint focus:border-primary outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="merge-target" className="block text-xs font-medium text-text-body mb-1">
                    {t("admin.console.targetUuid")}
                  </label>
                  <input
                    type="text"
                    required
                    id="merge-target"
                    value={mergeTarget}
                    onChange={(e) => setMergeTarget(e.target.value)}
                    placeholder={t("admin.entityUuidPlaceholder")}
                    className="w-full p-2.5 rounded-lg bg-surfaceSubtle border border-line text-xs font-mono text-text-strong placeholder:text-text-faint focus:border-primary outline-none"
                  />
                </div>

                <div className="catalog-v2">
                  <ChangeNote note={mergeNote} setNote={setMergeNote} />
                </div>

                {mergeMessage && (
                  <div role={mergeError ? "alert" : "status"} className={`p-3 rounded-lg text-xs font-mono ${
                    mergeError ? "bg-rose-500/20 text-danger" : "bg-emerald-500/20 text-success"
                  }`}>
                    {mergeMessage}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={merging}
                  className="px-5 py-2.5 rounded-lg bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-xs font-semibold transition-all shadow-xs cursor-pointer"
                >
                  {merging ? t("admin.console.merging") : t("admin.console.previewMerge")}
                </button>
              </form>
            </div>
          )}

          {currentTab === "exchange" && <ExchangeTab />}
          {currentTab === "curator" && <CuratorAdmin />}
          {currentTab === "assistant" && <AssistantAdmin />}
          {currentTab === "publicSources" && <PublicSourcesAdmin />}
          </div>
        </TabPanel>
        </DefinitionDraftProvider>
      </PageContainer>

      <ConfirmDialog open={mergePreview != null} title={t("admin.console.mergeTitle")}
        message={<div className="space-y-3">
          <p>{t("admin.console.mergeConfirm")}</p>
          {[ ["admin.console.sourceUuid", mergePreview?.source], ["admin.console.targetUuid", mergePreview?.target] ].map(([label, entity]) => {
            const row = entity as Record<string, any> | undefined;
            return <div key={String(label)} className="rounded-lg border border-line p-2 text-text-body">
              <div className="text-text-muted">{t(String(label))}</div>
              <div className="font-semibold break-words">{row?.title} · {row ? kindLabel(row.kind) : ""} · v{row?.version}</div>
              <div className="font-mono break-all">{row?.id}</div>
            </div>;
          })}
          <p className="break-words">{mergePreview?.note}</p>
        </div>}
        confirmLabel={t("admin.console.executeMerge")} busy={merging}
        onClose={() => { if (!merging) setMergePreview(null); }} onConfirm={() => void confirmMerge()} />

    </div>
  );
}
