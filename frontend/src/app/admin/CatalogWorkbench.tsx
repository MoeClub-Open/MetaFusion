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
import { EntityLifecycleDialog } from "@/components/editor/EntityLifecycle";
import type { InventoryRecord } from "./entityInventory";
import { PageContainer } from "@/components/ui/PageShell";
import { Select } from "@/components/ui/Select";
import { TabPanel } from "@/components/ui/TabPanel";
import { ExternalDatabasesTab } from "./components/tabs/ExternalDatabasesTab";
import { RateLimitsTab } from "./components/tabs/RateLimitsTab";
import { ShelvesTab } from "./components/tabs/ShelvesTab";
import { ExchangeTab } from "./components/tabs/ExchangeTab";
import { fetchApi } from "@/lib/api";
import { localizeCatalogError } from "@/lib/catalogErrors";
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
  const { t } = useI18n();
  const [compactNav, setCompactNav] = useState(false);
  const [query, setQuery] = useState(DEFAULT_QUERY);

  const [activeTab, setActiveTab] = useState<AdminTab>("overview");
  const visibleGroups = useMemo(() => NAV_GROUPS.map((group) => ({
    ...group, tabs: group.tabs.filter((item) => canUseCatalogAdminTab(user, item.id)),
  })).filter((group) => group.tabs.length > 0), [user]);
  const visibleTabs = visibleGroups.flatMap((group) => group.tabs);
  const visibleTabsKey = visibleTabs.map((item) => item.id).join(",");
  const currentTab = visibleTabs.some((item) => item.id === activeTab) ? activeTab : (visibleTabs[0]?.id || "overview");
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
  const [mergeMessage, setMergeMessage] = useState("");
  const [merging, setMerging] = useState(false);
  const mergeBusy = useRef(false);
  const [mergePreview, setMergePreview] = useState<{ source: InventoryRecord; target: InventoryRecord } | null>(null);
  const handleMergeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const sourceId = mergeSource.trim();
    const targetId = mergeTarget.trim();
    if (mergeBusy.current || !canUseCatalogAdminTab(user, "merge")) return;
    mergeBusy.current = true;
    setMerging(true);
    setMergeMessage("");
    try {
      // 前置校验与 lifecycle.go 的合并约束同一口径：源与目标要读得到、同 kind、
      // 同归属（作品/发行版/载体/父级/内容单元）、目标已发布、源不是已删除/已合并。
      // 少任何一条，服务端只会回 invalid_merge_target / invalid_state——先在本地讲清楚。
      const pair = await Promise.all([
        fetchApi<InventoryRecord>(`/catalog/entities/${encodeURIComponent(sourceId)}`),
        fetchApi<InventoryRecord>(`/catalog/entities/${encodeURIComponent(targetId)}`),
      ]);
      const [source, target] = pair;
      if (source.state === "deleted" || source.state === "merged") {
        setMergeMessage(t("admin.console.mergeSourceRetired"));
        return;
      }
      if (!isCompatibleMergeTarget(source, target)) {
        setMergeMessage(t("admin.console.mergeInvalidTarget"));
        return;
      }
      setMergePreview({ source, target });
    } catch (err) {
      setMergeMessage(localizeCatalogError(String((err as Error).message || err), t));
    } finally {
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

          {currentTab === "entities" && (
            <EntityBrowser active={active} query={query} onQuery={setQuery}
              onMerge={(source, target) => {
                setMergeSource(source);
                setMergeTarget(target ?? "");
                setMergeMessage("");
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
                    disabled={merging}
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
                    disabled={merging}
                    value={mergeTarget}
                    onChange={(e) => setMergeTarget(e.target.value)}
                    placeholder={t("admin.entityUuidPlaceholder")}
                    className="w-full p-2.5 rounded-lg bg-surfaceSubtle border border-line text-xs font-mono text-text-strong placeholder:text-text-faint focus:border-primary outline-none"
                  />
                </div>

                {mergeMessage && (
                  <div role="alert" className="p-3 text-xs text-danger bg-rose-500/20">
                    {mergeMessage}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={merging}
                  className="px-5 py-2.5 rounded-lg bg-primary hover:bg-primary/90 disabled:opacity-50 text-primary-foreground text-xs font-semibold transition-all shadow-xs cursor-pointer"
                >
                  {merging ? t("common.loading") : t("admin.console.previewMerge")}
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

      {mergePreview && currentTab === "merge" && <EntityLifecycleDialog source={mergePreview.source} action="merge"
        initialTarget={mergePreview.target} onClose={() => setMergePreview(null)} />}

    </div>
  );
}
