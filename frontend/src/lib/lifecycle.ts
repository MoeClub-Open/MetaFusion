import type { LifecycleAction, LifecycleImpactItem } from "./api/catalog";
import type { CatalogObject } from "./api/collaboration";

export const lifecycleLabels = {
  delete: "editor.lifecycle.delete",
  restore: "editor.lifecycle.restore",
  merge: "admin.console.mergeTitle",
} as const;

export interface StagedLifecycle {
  action: LifecycleAction;
  target_id?: string;
  expected_version: number;
  impact_fingerprint: string;
  items: LifecycleImpactItem[];
  sources?: unknown[];
}

// 冻结提交只读自身快照。未知格式仍交给通用字段差异展示，不猜测具体操作。
export function isStagedLifecycle(value: unknown): value is StagedLifecycle {
  const op = value as Partial<StagedLifecycle> | null;
  return !!op && typeof op.action === "string" && Object.hasOwn(lifecycleLabels, op.action)
    && typeof op.expected_version === "number" && typeof op.impact_fingerprint === "string"
    && (op.action !== "merge" || !!op.target_id && typeof op.target_id === "string")
    && Array.isArray(op.items) && op.items.every((item) => item && typeof item.id === "string"
      && typeof item.kind === "string" && typeof item.title === "string" && typeof item.version === "number"
      && (item.target === "entity" || item.target === "relation")
      && ["delete", "restore", "rewrite", "target", "block", "detach"].includes(item.action));
}

/** 预览、工作副本、提交和 PR 使用相同的操作名，避免把删除标成一般字段修改。 */
export function changeOperation(before: CatalogObject | null, after: CatalogObject | null) {
  if (isStagedLifecycle(after?._lifecycle)) return lifecycleLabels[after._lifecycle.action];
  if (!after) return "collaboration.deleted";
  return before ? "collaboration.modified" : "collaboration.created";
}
