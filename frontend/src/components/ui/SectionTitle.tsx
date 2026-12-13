import React from "react";

/**
 * 区块标题：统一的字号 + 分隔线 + 下内边距（pb-2.5 与既有密度口径一致）。
 * 页面里不要再各写 text-sm font-semibold + border-b + pb-* 的组合。
 */
export function SectionTitle({
  id,
  icon,
  children,
  actions,
  variant = "default",
  className = "",
}: {
  id?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  actions?: React.ReactNode;
  /** 首页分区由封面行分隔，标题与总数可以在窄屏分行。 */
  variant?: "default" | "shelf";
  className?: string;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-2 ${variant === "default" ? "border-b border-line-subtle pb-2.5" : ""} ${className}`}
    >
      <h2 id={id} className={`font-semibold text-text-strong flex items-center gap-1.5 min-w-0 ${variant === "shelf" ? "text-lg sm:text-xl" : "text-sm"}`}>
        {icon}
        <span className={variant === "shelf" ? "flex min-w-0 flex-wrap items-baseline gap-x-2" : "truncate"}>{children}</span>
      </h2>
      {actions ? <div className="flex items-center gap-2 shrink-0">{actions}</div> : null}
    </div>
  );
}
