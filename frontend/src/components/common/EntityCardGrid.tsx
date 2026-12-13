"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { balancedShelfColumns } from "@/lib/shelfLayout";

/** 按卡片实际高度排布；DOM 顺序保留接口排序，图片加载与断点变化时重新计算。 */
export function EntityCardGrid({ children, className = "", id, columns, compact }: {
  children: ReactNode;
  className?: string;
  id?: string;
  columns?: number;
  compact?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    const cards = Array.from(grid.children) as HTMLElement[];
    const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
    grid.style.gridAutoRows = "1px";
    grid.style.rowGap = "0px";
    // 先读完所有尺寸再写样式；同一帧内多张封面解码只重排一次。
    const spanOf = (card: HTMLElement) => Math.max(1, Math.ceil(card.getBoundingClientRect().height + gap));
    const layout = (entries?: ResizeObserverEntry[]) => {
      // 探索页可能有上百项，只更新尺寸发生变化的卡片。
      if (entries && !compact) {
        const changed = entries.map(({ target }) => target as HTMLElement);
        const spans = changed.map(spanOf);
        changed.forEach((card, index) => { card.style.gridRowEnd = `span ${spans[index]}`; });
        return;
      }
      const spans = cards.map(spanOf);
      const plan = compact && columns ? balancedShelfColumns(spans, columns) : null;
      let row = 1;
      cards.forEach((card, index) => {
        if (plan && plan[index] !== plan[index - 1]) row = 1;
        card.style.gridColumnStart = plan ? String(plan[index] + 1) : "";
        card.style.gridRowStart = plan ? String(row) : "";
        card.style.gridRowEnd = `span ${spans[index]}`;
        row += spans[index];
      });
    };
    layout();
    const observer = new ResizeObserver(layout);
    cards.forEach((card) => observer.observe(card));
    return () => {
      observer.disconnect();
      grid.style.gridAutoRows = "";
      grid.style.rowGap = "";
      cards.forEach((card) => {
        card.style.gridColumnStart = "";
        card.style.gridRowStart = "";
        card.style.gridRowEnd = "";
      });
    };
  }, [children, columns, compact]);

  return (
    <div
      ref={ref}
      id={id}
      style={columns ? { gridTemplateColumns: `repeat(${columns}, minmax(0,1fr))` } : undefined}
      className={`grid items-start ${compact ? "gap-x-2.5 gap-y-3" : "gap-x-3 gap-y-6"} ${className}`}
    >
      {children}
    </div>
  );
}
