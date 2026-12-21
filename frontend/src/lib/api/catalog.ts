import { fetchApi } from "./client";
import { canonicalDetailPath } from "../entityRoutes";
import { resolveLocalizedName } from "../localizedNames";
import { saveWorkspaceChanges, type CollaborationPage, type Workspace } from "./collaboration";

export interface Tag {
  id: number;
  name: string;
}
export function pickLocalizedName(
  locale: string,
  names?: Record<string, string> | null,
  defaultSlug?: string
): string {
  return resolveLocalizedName(names, locale, defaultSlug || "");
}

export function catalogEntityHref(id: string): string {
  return canonicalDetailPath(id) || `/catalog/${id}`;
}

export interface GraphNode {
  id: string;
  name: string;
  original_name?: string;
  type: string;
  category: string;
  role?: string;
  level: number;
  order?: number;
  cover_image_url?: string;
  disambiguation?: string;
  country?: string;
  status?: string;
}

export interface GraphLink {
  id?: string;
  source: string;
  target: string;
  source_type?: string;
  target_type?: string;
  type: string;
  label: string;
  qualifier?: string;
  color?: string;
  attributes?: Record<string, any>;
  begin_date?: string;
  end_date?: string;
  ended?: boolean;
  is_hierarchical?: boolean;
}

export type LifecycleAction = "delete" | "restore" | "merge";
export interface LifecycleImpactItem {
  target: "entity" | "relation";
  id: string;
  version: number;
  kind: string;
  title: string;
  action: "delete" | "restore" | "rewrite" | "target" | "block" | "detach";
}
export interface LifecycleImpact extends CollaborationPage<LifecycleImpactItem> {
  entity_id: string;
  version: number;
  action: LifecycleAction;
  target_id?: string;
  fingerprint: string;
  blocked: boolean;
}

export function previewLifecycle(id: string, action: LifecycleAction, targetId: string, offset: number, signal?: AbortSignal) {
  if (action === "merge" && !targetId) throw new Error("invalid_merge_target");
  const query = new URLSearchParams({ action, limit: "50", offset: String(offset) });
  if (action === "merge") query.set("target_id", targetId);
  return fetchApi<LifecycleImpact>(`/catalog/entities/${encodeURIComponent(id)}/lifecycle-impact?${query}`, { signal, cache: "no-store" });
}

// 使用用户看到的整份影响预览和副本版本。保存时不重新取版本覆盖并发冲突。
export async function stageLifecycle(workspace: Pick<Workspace, "id" | "version">, impact: LifecycleImpact) {
  if (impact.blocked || !impact.fingerprint) throw new Error("invalid_state");
  if (impact.action === "merge" && !impact.target_id) throw new Error("invalid_merge_target");
  return saveWorkspaceChanges(workspace.id, {
    expected_version: workspace.version,
    operations: [{
      target: "entity", action: impact.action, id: impact.entity_id,
      target_id: impact.action === "merge" ? impact.target_id : undefined,
      expected_version: impact.version, impact_fingerprint: impact.fingerprint,
    }],
  });
}
