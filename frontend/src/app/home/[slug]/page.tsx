"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Navbar } from "@/components/Navbar";
import { Pagination } from "@/components/common/Pagination";
import { ShelfCards, useShelfColumns } from "@/components/home/ShelfCards";
import { PageShell } from "@/components/ui/PageShell";
import { useI18n } from "@/i18n/I18nProvider";
import { isAdultEntity, useAdultContentMode } from "@/lib/adultContent";
import { ApiError, fetchApi } from "@/lib/api";
import { useAuth } from "@/lib/authContext";
import {
  iconFor, isValidSlug, readShelfPage, SHELF_PAGE_SIZE, shelfPageEndpoint, shelfPageHref,
  shelfPageNumber, shelfTitle, type FeedSection, type ShelfFeed,
} from "@/lib/homeSections";

export default function ShelfPage({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { slug } = use(params);
  const page = shelfPageNumber(use(searchParams).page);
  const { t } = useI18n();
  const { user, loading } = useAuth();
  const { mode } = useAdultContentMode();
  const hideAdult = mode === "hide";
  const valid = isValidSlug(slug);

  // 同一 slug 对不同用户可指向完全不同的规则。切换身份、页码或可见范围时立即卸载旧结果。
  return (
    <div className="min-h-screen flex flex-col text-text-strong">
      <Navbar />
      <PageShell>
        <Link href={valid ? `/home#shelf-${slug}` : "/home"}
          className="mf-focus inline-flex min-h-9 items-center gap-1 text-sm text-primary hover:underline">
          <ArrowLeft className="size-4" aria-hidden />{t("navigation.home")}
        </Link>
        {!valid ? <h1>{t("notFound.title")}</h1> : loading ? <p role="status">{t("catalog.loading")}</p> :
          <ShelfResults key={`${slug}:${page}:${user?.id ?? ""}:${hideAdult}`} slug={slug} page={page} hideAdult={hideAdult} />}
      </PageShell>
    </div>
  );
}

function ShelfResults({ slug, page, hideAdult }: { slug: string; page: number; hideAdult: boolean }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { feedRef, columns } = useShelfColumns();
  const [section, setSection] = useState<FeedSection>();
  const [error, setError] = useState<"notFound" | "failed">();
  const [retry, setRetry] = useState(0);
  const offset = (page - 1) * SHELF_PAGE_SIZE;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetchApi<ShelfFeed>(shelfPageEndpoint(slug, offset), { signal, cache: "no-store" })
      .then((feed) => {
        if (signal.aborted) return;
        const result = readShelfPage(feed, slug, offset);
        // 收藏的深链接可能因管理员调整规则而越界，回到最后一页，避免陷入空页。
        const last = Math.max(1, Math.ceil(result.total / SHELF_PAGE_SIZE));
        if (page > last) router.replace(shelfPageHref(slug, last));
        else setSection(result);
      })
      .catch((err) => {
        if (!signal.aborted) setError(err instanceof ApiError && err.status === 404 ? "notFound" : "failed");
      });
    return () => controller.abort();
  }, [slug, offset, page, retry, router]);

  const items = section?.items.filter((item) => !hideAdult || !isAdultEntity(item)) ?? [];
  const Icon = section && iconFor(section.shelf);
  return (
    <div ref={feedRef} className="space-y-4">
      {error === "notFound" ? <h1>{t("notFound.title")}</h1> : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          {t("catalog.listFailed")}
          <button type="button" className="mf-focus min-h-10 px-2 text-primary hover:underline"
            onClick={() => { setError(undefined); setRetry(retry + 1); }}>{t("catalog.retry")}</button>
        </div>
      ) : !section ? <p role="status" className="text-sm text-text-muted">{t("catalog.loading")}</p> : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="flex min-w-0 items-center gap-2 text-xl font-semibold">
              {Icon && <Icon className="size-5 shrink-0 text-primary" aria-hidden />}
              <span className="[overflow-wrap:anywhere]">{shelfTitle(section.shelf, locale)}</span>
              <span className="whitespace-nowrap text-xs font-normal tabular-nums text-text-muted">
                {t("home.itemCount", { count: section.total.toLocaleString(locale) })}
              </span>
            </h1>
            {items.length > 0 && <span className="text-xs text-text-muted" role="status">
              {t("catalog.showingPage", { start: offset + 1, end: offset + section.items.length })}
            </span>}
          </div>
          {items.length
            ? <ShelfCards columns={columns} shelf={section.shelf} items={items} />
            : <p className="py-8 text-center text-sm text-text-muted">{t("catalog.emptyTitle")}</p>}
          <Pagination page={page} totalPages={Math.ceil(section.total / SHELF_PAGE_SIZE)}
            className="justify-center text-xs" onChange={(next) => router.push(shelfPageHref(slug, next))} />
        </>
      )}
    </div>
  );
}
