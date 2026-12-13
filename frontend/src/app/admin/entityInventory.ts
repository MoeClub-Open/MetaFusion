import type { Entity } from "@/components/catalog/api";
import { languageNativeName } from "@/lib/languages";

// 核对原始数据时保留实际存储的键，避免 ja 和 ja-JP 显示成相同的规范码。
export function inventoryLanguage(code?: string) {
  const name = languageNativeName(code);
  return name && name !== code ? `${name} (${code})` : name || "—";
}

export type InventoryRecord = Entity & { id: string };
export type InventoryQuery = { q: string; kind: string; state: string; page: number };
export const DEFAULT_QUERY: InventoryQuery = { q: "", kind: "all", state: "all", page: 1 };
export const PAGE_SIZE = 50;

/** 后台端点也包含终态记录。只下发服务端支持的全局条件，不用当前页模拟全库筛选。 */
export function inventoryParams(query: InventoryQuery) {
  const params = new URLSearchParams();
  if (query.kind !== "all") params.set("kind", query.kind);
  if (query.q.trim()) params.set("q", query.q.trim());
  if (query.state !== "all") params.set("state", query.state);
  params.set("limit", String(PAGE_SIZE));
  params.set("offset", String((query.page - 1) * PAGE_SIZE));
  return params;
}

// 选择顺序决定对比方向。跨页保留快照，重新遇到同一条目时采用服务端最新版本。
export function updateSelection<T extends { id: string }>(picked: T[], page: T[], keys: readonly string[]): T[] {
  const rows = new Map([...picked, ...page].map((row) => [row.id, row]));
  return Array.from(rows.values()).filter((row) => keys.includes(row.id)).slice(0, 2);
}

/** JSON 字段比较忽略对象键顺序，保留数组顺序以及 false、0、缺值等的区别。 */
export function equivalentValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => equivalentValue(value, right[index]));
  }
  return Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([key, value]) => Object.hasOwn(right, key) &&
      equivalentValue(value, (right as Record<string, unknown>)[key]));
}
