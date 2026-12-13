"use client";

import { useEffect, useRef, useState } from "react";
import { EntityCard } from "@/components/common/EntityCard";
import { EntityCardGrid } from "@/components/common/EntityCardGrid";
import { useTitleDisplayOrder } from "@/hooks/useTitleDisplayOrder";
import { useI18n } from "@/i18n/I18nProvider";
import { isAdultEntity } from "@/lib/adultContent";
import { displayCover } from "@/lib/cover";
import { getEntityTagLabels, getKindName, useDefinitions } from "@/lib/definitions";
import type { ShelfItem, ShelfLike } from "@/lib/homeSections";
import { pickRecordTitle } from "@/lib/titles";

/** 首页所有分区共用一次测量，完整分区跟随相同的容器断点。 */
export function useShelfColumns() {
  const feedRef = useRef<HTMLDivElement>(null);
  const [measuredColumns, setMeasuredColumns] = useState<number | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setMeasuredColumns(width < 310 ? 2 : Math.min(7, Math.max(3, Math.floor(width / 152))));
    });
    observer.observe(feedRef.current!);
    return () => observer.disconnect();
  }, []);
  return { feedRef, measuredColumns, columns: measuredColumns ?? 3 };
}

/** 保持分区预览、展开和翻页的题名、种类标记与封面一致。 */
export function ShelfCards({ shelf, items, columns, id }: {
  shelf: ShelfLike;
  items: ShelfItem[];
  columns: number;
  id?: string;
}) {
  const { tr, locale } = useI18n();
  const { definitions, kinds } = useDefinitions();
  const order = useTitleDisplayOrder();
  const mixed = (shelf.query?.kinds?.length ?? 0) > 1 || items.some((item) => item.kind !== items[0].kind);
  return (
    <EntityCardGrid id={id} columns={columns} compact>
      {items.map((item) => (
        <EntityCard
          key={item.id}
          id={item.id}
          kind={item.kind}
          badgeLabel={mixed || item.kind !== "work" ? getKindName(kinds, item.kind, locale, tr("catalog.kind." + item.kind, item.kind)) : undefined}
          title={pickRecordTitle(locale, item.translations, item.title, { order, originalLanguage: item.original_language })}
          baseTitle={item.title}
          tags={getEntityTagLabels(definitions, item.kind, item.attributes, locale)}
          pictureUrl={displayCover(item).url}
          compact
          isAdult={isAdultEntity(item)}
        />
      ))}
    </EntityCardGrid>
  );
}
