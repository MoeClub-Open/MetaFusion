"use client";

import { useState } from "react";
import { Pagination } from "antd";
import { useI18n } from "@/i18n/I18nProvider";
import type { LifecycleImpactItem } from "@/lib/api/catalog";
import { lifecycleLabels, type StagedLifecycle } from "@/lib/lifecycle";
import { getKindName, getRelationName, useDefinitions } from "@/lib/definitions";

export function LifecycleImpactList({ items }: { items: LifecycleImpactItem[] }) {
  const { t, tr, locale } = useI18n();
  const { definitions, kinds } = useDefinitions();
  if (!items.length) return null;
  return <ul className="max-h-52 overflow-y-auto divide-y divide-line-subtle border-y border-line-subtle">
    {items.map((item) => <li key={item.target + item.id + item.action} className="flex items-start gap-3 py-1.5">
      <span className={item.action === "block" ? "text-danger" : "text-text-muted"}>{t(`editor.lifecycle.effect.${item.action}`)}</span>
      <div className="min-w-0 flex-1 break-words">
        {item.target === "entity" ? getKindName(kinds, item.kind, locale, tr(`catalog.kind.${item.kind}`, item.kind))
          : getRelationName(definitions, item.kind, true, locale)} · {item.title}
        <div className="font-mono text-xs break-all text-text-muted">{item.id} · v{item.version}</div>
      </div>
    </li>)}
  </ul>;
}

// 审核的是不可变提交里的完整影响集合，不向当前目录重新请求预览。
export function LifecycleSnapshot({ operation }: { operation: StagedLifecycle }) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const limit = 50;
  return <div className="space-y-2">
    <strong className={operation.action === "delete" ? "text-danger" : ""}>
      {t(lifecycleLabels[operation.action])} · v{operation.expected_version}
    </strong>
    {operation.target_id && <p>{t("admin.console.targetUuid")} · <span className="font-mono break-all">{operation.target_id}</span></p>}
    <p>{t("editor.lifecycle.impact", { count: operation.items.length })}</p>
    <LifecycleImpactList key={page} items={operation.items.slice((page - 1) * limit, page * limit)} />
    <Pagination simple hideOnSinglePage current={page} total={operation.items.length} pageSize={limit} onChange={setPage} />
  </div>;
}
