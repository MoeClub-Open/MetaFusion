"use client";


import Link from "next/link";
import { AdaptiveCardCover } from "./AdaptiveCardCover";
import { NeutralCover } from "./NeutralCover";
import { GRID_COVER_ASPECT, inferCoverRatio } from "@/lib/cover";
import { useAdultContentMode } from "@/lib/adultContent";

export interface EntityCardProps {
  id: string;
  kind: string;
  badgeLabel?: string;
  /** 首页预览行对齐封面，展开列表和探索页继续按原图比例展示。 */
  previewRatio?: number;
  /** 按请求语种解析后的展示题名 */
  title: string;
  /** 基础题名：与展示题名不同时作为原文副标题 */
  baseTitle?: string;
  /** 标签（**已按请求语种解析的展示名**，由调用方走 getTagName/getTagNames）：
   *  无原文副标题可用时，作为题名下的第二行信息。原始 tag code 不进卡片，
   *  它只用于 URL/筛选参数与写库，卡片是纯展示组件、不持有 definitions。 */
  tags?: string[];
  /** 无封面占位层的副行（如首个标签） */
  fallbackSubtitle?: string;
  pictureUrl?: string;
  /** 探索页质量提示：仅 partial 显示小圆点。 */
  qualityStatus?: string;
  /** 是否 18+ 成人向内容 */
  isAdult?: boolean;
}

/**
 * 实体卡片唯一实现：首页分区与探索页网格共用。
 * 两处各写一套卡片会出现两种占位样式与两种页脚文案，用户会读成"产品不统一"。
 */
export function EntityCard({
  id,
  badgeLabel,
  previewRatio,
  title,
  baseTitle,
  tags,
  fallbackSubtitle,
  pictureUrl,
  qualityStatus,
  isAdult = false,
}: EntityCardProps) {
  const { mode } = useAdultContentMode();
  if (isAdult && mode === "hide") return null;
  const blurred = isAdult && mode === "blur";
  // 题名下第二行只放有区分度的事实：原文题名优先，否则退到标签。
  // 与展示题名同文的原题名不渲染——复读一遍只添噪音。
  const showBaseTitle = !!baseTitle && baseTitle !== title;
  const metaLine = showBaseTitle ? baseTitle : (tags || []).slice(0, previewRatio ? 1 : 3).join(" · ");
  const initial = previewRatio && !blurred ? title.match(/[\p{L}\p{N}]/u)?.[0] : undefined;

  return (
    <Link
      href={"/catalog/" + id}
      aria-label={title}
      title={showBaseTitle ? `${title}\n${baseTitle}` : title}
      className="mf-focus group flex min-w-0 flex-col self-start rounded-xl motion-safe:hover:-translate-y-1 transition-transform duration-base ease-soft"
    >
      <AdaptiveCardCover
        src={pictureUrl}
        alt={title}
        naturalAspect={previewRatio === undefined}
        blurred={blurred}
        aspectRatio={previewRatio ?? (pictureUrl ? inferCoverRatio(tags) : GRID_COVER_ASPECT)}
        badge={badgeLabel && (
          <span className="px-2 py-0.5 rounded-chip bg-black/65 dark:bg-black/75 text-emphasis keep-white backdrop-blur-md border border-emphasis/20 text-[10px] font-medium shadow-2xs flex items-center gap-1.5 leading-none">
            <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
            <span className="truncate max-w-[85px]">{badgeLabel}</span>
          </span>
        )}
        statusBadge={isAdult ? (
          <span className="px-1.5 py-0.5 rounded-chip bg-rose-600/90 text-white text-[10px] font-mono font-bold shadow-2xs leading-none">
            18+
          </span>
        ) : undefined}
        fallbackContent={
          <div className="w-full h-full relative" aria-hidden>
            {/* 预览行用题名首字区分无图条目，完整列表仍明确提示缺图。 */}
            {initial ? (
              <div className="grid size-full place-items-center bg-surfaceSubtle bg-gradient-to-br from-primary/15 to-transparent text-primary/60">
                <span className="grid w-1/2 aspect-square place-items-center rounded-full border border-primary/25 font-display text-3xl sm:text-5xl">
                  {initial}
                </span>
              </div>
            ) : <NeutralCover label={title} />}
            {fallbackSubtitle && <span className="absolute bottom-3 inset-x-3 text-center text-xs text-text-muted line-clamp-1">{fallbackSubtitle}</span>}
          </div>
        }
        className="rounded-xl shadow-sm ring-1 ring-inset ring-black/10 dark:ring-white/10 group-hover:shadow-elevated transition-shadow duration-base ease-soft"
      />

      <div className="px-0.5 pt-2.5 pb-1">
        <h3 className="font-semibold text-text-strong group-hover:text-primary transition-colors duration-fast ease-soft text-sm line-clamp-2 leading-snug mb-1">
          <span className="inline">{title}</span>
          {qualityStatus === "partial" && (
            <span
              className="ml-1.5 inline-block align-middle w-1.5 h-1.5 rounded-full bg-warn shrink-0"
              aria-hidden
            />
          )}
        </h3>
        {metaLine && (
          <p className="text-[11px] leading-5 text-text-muted line-clamp-1">{metaLine}</p>
        )}
      </div>
    </Link>
  );
}
