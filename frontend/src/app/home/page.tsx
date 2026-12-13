"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Navbar } from "@/components/Navbar";
import { useI18n } from "@/i18n/I18nProvider";
import { useDefinitions, getEntityTagLabels, getKindName, type KindMap } from "@/lib/definitions";
import { pickRecordTitle } from "@/lib/titles";
import { displayCover, withDisplayCovers, type CoverBearing, type ResolvedCover } from "@/lib/cover";
import { PageContainer, PageShell } from "@/components/ui/PageShell";
import { SectionTitle } from "@/components/ui/SectionTitle";
import { useTitleDisplayOrder } from "@/hooks/useTitleDisplayOrder";
import { useAuth } from "@/lib/authContext";
import { HOME_FEED_CACHE_PREFIX, hasSessionHint } from "@/lib/sessionHint";
import { isAdultEntity, useAdultContentMode } from "@/lib/adultContent";
import { EntityCard } from "@/components/common/EntityCard";
import { EntityCardGrid } from "@/components/common/EntityCardGrid";
import { fetchApi } from "@/lib/api";
import { localizeCatalogError } from "@/lib/catalogErrors";
import { HomeCustomizeModal } from "@/components/home/HomeCustomizeModal";
import {
  EMPTY_PREFERENCES,
  iconFor,
  normalizePreferences,
  shelfCoverRatio,
  shelfExploreParam,
  shelfPreview,
  shelfTitle,
  type HomePreferences,
  type ShelfLike,
} from "@/lib/homeSections";
import { ArrowRight, ChevronDown, Sparkles, Sliders } from "lucide-react";

/** 首页分区条目：图片结构复用 lib/cover 的 CoverBearing（首张即封面只在那一处定义）。 */
type EntityItem = CoverBearing & {
  id: string;
  kind: string;
  title: string;
  original_language?: string;
  translations?: Record<
    string,
    { title?: string; nonofficial?: boolean; summary?: string; aliases?: string[]; nonofficial_aliases?: string[] }
  >;
  attributes?: Record<string, unknown>;
  version?: number;
};

// 分区定义（含 source：system 只能隐藏、custom 可删除）与图标集见 lib/homeSections.ts。
type FeedSection = { shelf: ShelfLike; items: EntityItem[]; total?: number };

const HOME_FEED_CACHE_TTL_MS = 60_000;

function homeFeedCacheKey(hasSession: boolean): string {
  return HOME_FEED_CACHE_PREFIX + (hasSession ? "auth" : "anon");
}

function readHomeFeedCache(hasSession: boolean): FeedSection[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(homeFeedCacheKey(hasSession));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { sections?: FeedSection[]; savedAt?: number };
    if (Array.isArray(parsed?.sections) && typeof parsed?.savedAt === "number" && Date.now() - parsed.savedAt < HOME_FEED_CACHE_TTL_MS) {
      return parsed.sections;
    }
  } catch {}
  return null;
}

function writeHomeFeedCache(hasSession: boolean, sections: FeedSection[]): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(homeFeedCacheKey(hasSession), JSON.stringify({ sections, savedAt: Date.now() }));
  } catch {}
}

function clearHomeFeedCache(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(homeFeedCacheKey(false));
    window.sessionStorage.removeItem(homeFeedCacheKey(true));
  } catch {}
}

export default function HomePage() {
  const { t, tr, locale } = useI18n();
  const { definitions, kinds } = useDefinitions();
  const titleOrder = useTitleDisplayOrder();
  const { user, loading: authLoading } = useAuth();
  const { mode: adultMode } = useAdultContentMode();

  const [sections, setSections] = useState<FeedSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const mountedSessionHintRef = useRef<boolean | null>(null);
  const hasSectionsRef = useRef(false);
  const feedRequestIdRef = useRef(0);
  const [customizing, setCustomizing] = useState(false);
  const [prefs, setPrefs] = useState<HomePreferences>(EMPTY_PREFERENCES);
  const [templates, setTemplates] = useState<ShelfLike[]>([]);
  const [prefsLoading, setPrefsLoading] = useState(false);
  const [prefsLoadFailed, setPrefsLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const loadFeed = useCallback(async (opts?: { silent?: boolean; sessionHint?: boolean }) => {
    const reqId = ++feedRequestIdRef.current;
    if (!opts?.silent) setLoading(true);
    setFailed(false);
    try {
      // 统一走 fetchApi：同域 Cookie、语言头与错误处理保持一致。
      // 用 components/catalog 的 api() 只会发 cookie，带身份的偏好不会被识别。
      const r = await fetchApi<{ items: FeedSection[]; covers?: Record<string, ResolvedCover> }>("/catalog/shelves/feed?per_shelf=14");
      if (reqId !== feedRequestIdRef.current) return;
      const next = Array.isArray(r.items) ? r.items.map((section) => ({ ...section, items: withDisplayCovers(section.items, r.covers) })) : [];
      hasSectionsRef.current = next.length > 0;
      setSections(next);
      const cacheSession = opts?.sessionHint ?? hasSessionHint();
      writeHomeFeedCache(cacheSession, next);
    } catch {
      if (reqId !== feedRequestIdRef.current) return;
      if (!opts?.silent) {
        hasSectionsRef.current = false;
        setSections([]);
        setFailed(true);
      }
    } finally {
      if (reqId === feedRequestIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // 不等待 /api/auth/me 完成再发 feed 请求：浏览器会自动随同域请求携带 mf_session Cookie，
    // 避免登录态多等一整轮串行 RTT；若本地有刚缓存的分区，首帧直接渲染并在后台刷新。
    const hint = hasSessionHint();
    mountedSessionHintRef.current = hint;
    const cached = readHomeFeedCache(hint);
    if (cached) {
      hasSectionsRef.current = cached.length > 0;
      setSections(cached);
      setLoading(false);
      void loadFeed({ silent: true, sessionHint: hint });
    } else {
      void loadFeed({ sessionHint: hint });
    }
  }, [loadFeed]);

  useEffect(() => {
    if (authLoading) return;
    const signedIn = Boolean(user);
    if (mountedSessionHintRef.current !== null && signedIn !== mountedSessionHintRef.current) {
      mountedSessionHintRef.current = signedIn;
      clearHomeFeedCache();
      void loadFeed({ silent: hasSectionsRef.current, sessionHint: signedIn });
    }
  }, [authLoading, user, loadFeed]);

  // 在选取预览和生成导航之前应用用户偏好，避免留下空分区或让隐藏条目占据预览位。
  const visibleSections = useMemo(
    () => sections.flatMap((section) => {
      if (!Array.isArray(section.items)) return [];
      const items = adultMode === "hide" ? section.items.filter((item) => !isAdultEntity(item)) : section.items;
      return items.length ? [{ ...section, items }] : [];
    }),
    [sections, adultMode],
  );

  // 同一容器只测量一次，所有分区和加载占位共用列数，小屏至少保留两列。
  const feedRef = useRef<HTMLDivElement>(null);
  const [measuredColumns, setMeasuredColumns] = useState<number | null>(null);
  const columns = measuredColumns ?? 3;
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setMeasuredColumns(width < 310 ? 2 : Math.min(6, Math.max(3, Math.floor(width / 160))));
    });
    observer.observe(feedRef.current!);
    return () => observer.disconnect();
  }, []);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  // 直接打开带分区锚点的地址时，浏览器首次定位早于异步列表挂载。只补一次，
  // 不让后台刷新、窗口变化或用户已经开始的滚动被拉回原处。
  const initialJumpHandled = useRef(false);
  useEffect(() => {
    if (initialJumpHandled.current || !measuredColumns || !visibleSections.length) return;
    initialJumpHandled.current = true;
    const id = window.location.hash.slice(1);
    if (id.startsWith("shelf-") && window.scrollY === 0) {
      document.getElementById(id)?.scrollIntoView({ behavior: "instant" });
    }
  }, [measuredColumns, visibleSections]);

  const openCustomize = async () => {
    setSaveError("");
    setPrefsLoadFailed(false);
    setCustomizing(true);
    if (!user) return;
    setPrefsLoading(true);
    try {
      // 偏好给出用户自己的分区配置；/catalog/shelves 给出系统预设——它既是「添加分区」
      // 的候选，也是隐藏分区的定义来源（feed 已按偏好把隐藏项过滤掉了）。
      const [loaded, tpl] = await Promise.all([
        fetchApi<HomePreferences>("/catalog/me/home-preferences"),
        fetchApi<{ items: ShelfLike[] }>("/catalog/shelves"),
      ]);
      setPrefs(normalizePreferences(loaded));
      setTemplates(Array.isArray(tpl.items) ? tpl.items : []);
    } catch {
      setPrefsLoadFailed(true);
      setSaveError(t("catalog.loadFailed"));
    } finally {
      setPrefsLoading(false);
    }
  };

  const savePrefs = async (payload: HomePreferences) => {
    setSaving(true);
    setSaveError("");
    try {
      await fetchApi("/catalog/me/home-preferences", { method: "PUT", body: JSON.stringify(payload) });
      clearHomeFeedCache();
      setCustomizing(false);
      await loadFeed({ sessionHint: true });
    } catch (e) {
      // 后端给的是稳定错误码（invalid_slug / too_many_sections …），翻成四语文案再显示。
      setSaveError(localizeCatalogError((e as Error).message, t));
    } finally {
      setSaving(false);
    }
  };

  // 恢复默认 = 清空偏好、回落到系统预设；不改系统货架，也不影响别人。
  const resetPrefs = async () => {
    setSaving(true);
    setSaveError("");
    try {
      await fetchApi("/catalog/me/home-preferences", {
        method: "PUT",
        body: JSON.stringify(EMPTY_PREFERENCES),
      });
      clearHomeFeedCache();
      setPrefs(EMPTY_PREFERENCES);
      setCustomizing(false);
      await loadFeed({ sessionHint: true });
    } catch (e) {
      setSaveError(localizeCatalogError((e as Error).message, t));
    } finally {
      setSaving(false);
    }
  };

  const showSkeleton = loading && sections.length === 0;

  return (
    <div className="min-h-screen flex flex-col text-text-strong relative overflow-clip ">

      <Navbar />

      <PageShell spacing="none" contentClassName="space-y-6 sm:space-y-8">
        <div ref={feedRef} className="space-y-4">
          <div className={user ? "flex flex-wrap items-center justify-between gap-3" : "sr-only"}>
            <h1 className="font-display text-xl font-bold tracking-tight">{t(user ? "home.recommended" : "navigation.home")}</h1>
            {user && (
              <button
                type="button"
                onClick={() => void openCustomize()}
                className="mf-focus inline-flex items-center gap-1.5 px-3.5 h-9 max-sm:min-h-11 rounded-lg border border-line bg-emphasis/[0.03] hover:bg-emphasis/[0.07] text-xs font-medium text-text-body hover:text-emphasis transition-colors cursor-pointer"
              >
                <Sliders className="size-3.5 shrink-0" aria-hidden />
                <span>{t("home.customize")}</span>
              </button>
            )}
          </div>
          {visibleSections.length > 1 && (
            <nav aria-label={t("home.sections")} className="grid grid-cols-3 md:grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-1 rounded-xl bg-surface/80 border border-line-subtle p-1">
              {visibleSections.map(({ shelf }) => {
                const Icon = iconFor(shelf);
                const title = shelfTitle(shelf, locale);
                return (
                  <a key={shelf.slug} href={`#shelf-${shelf.slug}`} title={title}
                    className="mf-focus flex min-w-0 items-center justify-center gap-1.5 min-h-11 rounded-lg px-1 text-sm max-[420px]:flex-col max-[420px]:gap-1 max-[420px]:py-1 max-[420px]:text-xs font-medium text-text-body hover:bg-primary/10 hover:text-primary transition-colors">
                    <Icon className="size-4 shrink-0 text-primary" aria-hidden />
                    <span className="max-w-full truncate">{title}</span>
                  </a>
                );
              })}
            </nav>
          )}
          {showSkeleton && <div aria-hidden className="h-24 sm:h-14 rounded-xl bg-emphasis/[0.04] animate-pulse" />}
        </div>

        {failed && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-warn-soft text-xs">
            <span>{t("catalog.connectionError")}</span>
            <button type="button" onClick={() => void loadFeed()} className="mf-focus shrink-0 whitespace-nowrap min-h-9 px-2 text-primary hover:underline">{t("catalog.retry")}</button>
          </div>
        )}

        {showSkeleton ? (
          <div className="space-y-5">
            {[1, 2].map((i) => (
              <div key={i} className="space-y-4">
                <div className="h-5 w-40 bg-emphasis/[0.04] rounded-md animate-pulse" />
                <div className="grid gap-3 sm:gap-4" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0,1fr))` }}>
                  {Array.from({ length: columns }).map((_, j) => (
                    <div key={j} className="space-y-2 animate-pulse">
                      <div className={`${i === 1 ? "aspect-square" : "aspect-[3/4]"} rounded-card bg-emphasis/[0.04]`} />
                      <div className="h-4 w-3/4 rounded bg-emphasis/[0.04]" />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : visibleSections.length === 0 && !failed ? (
          <div className="p-5 rounded-card border border-dashed border-line bg-emphasis/[0.01] text-center space-y-3">
            <Sparkles className="w-7 h-7 text-gray-600 mx-auto" />
            <p className="text-sm text-text-muted">{t("home.recommendEmpty")}</p>
            <Link
              href="/new"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary/10 hover:bg-primary/20 text-primary text-xs font-medium transition-colors duration-fast ease-soft"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{t("home.addFirst")}</span>
            </Link>
          </div>
        ) : (
          visibleSections.map(({ shelf, items, total }) => {
            const title = shelfTitle(shelf, locale);
            const preview = shelfPreview(items, columns);
            const canExpand = preview.length < items.length;
            const open = canExpand && expanded[shelf.slug] === true;
            const ratio = open ? undefined : shelfCoverRatio(items);
            // 少量条目保留至少四个桌面列位，防止单张封面撑满整页。
            const previewColumns = Math.min(columns, Math.max(4, preview.length));
            const gridId = `shelf-items-${shelf.slug}`;
            const mixedKinds = items.some((item) => item.kind !== items[0].kind);
            const cards = (open ? items : preview).map((item) => (
              <EntityCard
                key={item.id}
                id={item.id}
                kind={item.kind}
                badgeLabel={open || mixedKinds ? badgeFor(item.kind, kinds, locale, tr) : undefined}
                title={pickRecordTitle(locale, item.translations, item.title, {
                  order: titleOrder,
                  originalLanguage: item.original_language,
                })}
                baseTitle={item.title}
                tags={getEntityTagLabels(definitions, item.kind, item.attributes, locale)}
                pictureUrl={displayCover(item).url}
                previewRatio={ratio}
                isAdult={isAdultEntity(item)}
              />
            ));
            return (
              <section key={shelf.slug} id={`shelf-${shelf.slug}`} aria-labelledby={`shelf-title-${shelf.slug}`} className="scroll-mt-[calc(var(--mf-header-h)+1rem)] space-y-3">
                <SectionTitle
                  id={`shelf-title-${shelf.slug}`}
                  variant="shelf"
                  actions={
                    <>
                      {canExpand && (
                        <button type="button" aria-expanded={open} aria-controls={gridId}
                          onClick={() => setExpanded((prev) => ({ ...prev, [shelf.slug]: !open }))}
                          className="mf-focus inline-flex items-center gap-1 min-h-11 sm:min-h-9 px-2 rounded-lg text-xs text-text-body hover:text-primary hover:bg-primary/10 cursor-pointer">
                          {t(open ? "common.collapse" : "common.expand")}
                          <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                        </button>
                      )}
                      <Link
                        href={"/explore?" + shelfExploreParam(shelf)}
                        className="mf-focus inline-flex items-center gap-1 min-h-11 sm:min-h-9 text-sm font-medium text-primary hover:underline"
                      >
                        <span>{t("home.viewAll")}</span>
                        <ArrowRight className="w-3.5 h-3.5 shrink-0" aria-hidden />
                      </Link>
                    </>
                  }
                >
                  <span className="truncate" title={title}>{title}</span>{" "}
                  <span className="whitespace-nowrap text-xs tabular-nums font-normal text-text-muted">
                    {t("home.itemCount", { count: (total ?? items.length).toLocaleString(locale) })}
                  </span>
                </SectionTitle>

                <div id={gridId}>
                  {open ? (
                    <EntityCardGrid className="grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))]">{cards}</EntityCardGrid>
                  ) : (
                    <div className="grid gap-3 sm:gap-4" style={{ gridTemplateColumns: `repeat(${previewColumns}, minmax(0,1fr))` }}>
                      {cards}
                    </div>
                  )}
                </div>
              </section>
            );
          })
        )}
      </PageShell>

      <HomeCustomizeModal
        open={customizing}
        loading={prefsLoading}
        prefs={prefs}
        templates={templates}
        feedSections={sections}
        defs={definitions}
        saving={saving}
        loadFailed={prefsLoadFailed}
        error={saveError}
        onClose={() => setCustomizing(false)}
        onSave={(payload) => void savePrefs(payload)}
        onReset={() => void resetPrefs()}
      />

      <footer className="border-t border-line-subtle py-4 bg-surface/30 backdrop-blur-md">
        <PageContainer className="flex flex-col sm:flex-row items-center justify-between gap-4 text-xs font-mono text-text-muted">
          <div>
            <span>© 2026 MetaFusion</span>
          </div>
          {/* 这里只留顶栏没有的入口：/ 与 /explore、/community、/docs/catalog
              都已由顶栏 Logo 与主导航覆盖，不再重复。 */}
          <div className="flex items-center gap-4 flex-wrap">
            <a href="/developers" className="hover:text-emphasis transition-colors duration-fast ease-soft">
              {t("home.footerApi")}
            </a>
          </div>
        </PageContainer>
      </footer>
    </div>
  );
}

// 展开或混合类型时显示实体类型角标。业务类型仍由卡片正文中的动态标签呈现。
function badgeFor(
  kind: string,
  kinds: KindMap | null,
  loc: string,
  translate: (k: string, f: string) => string,
): string {
  return getKindName(kinds, kind, loc, translate("catalog.kind." + kind, kind));
}
