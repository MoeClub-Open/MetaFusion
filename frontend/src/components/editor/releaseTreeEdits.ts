import type { Entity } from "@/components/catalog/api";
import { checkoutWorkspace, type Workspace, type WorkspaceOperation } from "@/lib/api/collaboration";
import { ApiError } from "@/lib/api/client";
import { entityOperation, normalizeEditorEntity } from "@/lib/catalogCommits";

export type TreeValues = { title: string; number: string; position: string };
export type TreeDraft = { base: Entity; values: TreeValues };
// 草稿属于实体。同一录音即使在多个位置出现，也只生成一次更新。
export type TreeDrafts = Map<string, TreeDraft>;

export function treeValues(entity: Entity): TreeValues {
  return { title: entity.title, number: entity.number ?? "", position: String(entity.position ?? 0) };
}

export function editTreeRow(drafts: TreeDrafts, entity: Entity, patch: Partial<TreeValues>) {
  if (!entity.id) return drafts;
  const next = new Map(drafts);
  const previous = drafts.get(entity.id);
  const base = previous?.base ?? entity;
  const original = treeValues(base);
  const values = { ...(previous?.values ?? original), ...patch };
  if (values.title === original.title && values.number === original.number && values.position === original.position) next.delete(entity.id);
  else next.set(entity.id, { base, values });
  return next;
}

export function validTreePosition(value: string) {
  return /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value));
}

export function treeDraftError(drafts: TreeDrafts, existing: number) {
  if (drafts.size + existing > 100) return "releaseTree.limit";
  for (const { values } of drafts.values()) {
    if (!values.title.trim()) return "editor.titleRequired";
    if (!validTreePosition(values.position)) return "releaseTree.position";
  }
}

export class TreeConflict extends ApiError {
  constructor(readonly entity: Entity) {
    super("workspace_conflict", 409);
  }
}

/** 仅比较和补写实际编辑的字段。不能把列表的精简投影当作整个副本文档。 */
function treeOperation({ base, values }: TreeDraft, current: Entity): WorkspaceOperation {
  if (!base.id || base.id !== current.id || base.kind !== current.kind) throw new TreeConflict(base);
  const original = treeValues(base);
  const latest = treeValues(current);
  const next = { ...current };
  for (const key of ["title", "number", "position"] as const) {
    if (original[key] === values[key]) continue;
    if (latest[key] !== original[key]) throw new TreeConflict(base);
    if (key === "position") next.position = Number(values.position);
    else next[key] = values[key];
  }
  // 只同步原本就与基础题名一致的原语种行，独立译名、别名、简介均保持原样。
  const language = current.original_language;
  const row = current.translations[language];
  if (next.title !== current.title && language && row?.title === current.title) {
    next.translations = { ...current.translations, [language]: { ...row, title: next.title } };
  }
  return entityOperation(next, current);
}

/** 只签出改动的子项。和主表单共用一次 changes，超限或版本不符时不拆批写入。 */
export async function prepareTreeWrite(copy: Workspace, drafts: TreeDrafts, operations: WorkspaceOperation[], signal?: AbortSignal) {
  if (!drafts.size) return { snapshot: copy, operations };
  const error = treeDraftError(drafts, operations.length);
  if (error) throw new Error(error);
  signal?.throwIfAborted();
  const tracked = new Set(copy.objects.filter(o => o.target === "entity").map(o => o.id));
  const missing = [...drafts.keys()].filter(id => !tracked.has(id));
  const checked = missing.length ? await checkoutWorkspace(copy.id, {
    expected_version: copy.version, entity_ids: missing, relation_ids: [],
  }, signal) : copy;
  signal?.throwIfAborted();
  const objects = new Map(checked.objects.filter(o => o.target === "entity").map(o => [o.id, o]));
  const combined = [...operations];
  for (const [id, draft] of drafts) {
    const object = objects.get(id);
    if (!object?.document || draft.base.version !== object.base_version) throw new TreeConflict(draft.base);
    const current = normalizeEditorEntity(object.document);
    combined.push(treeOperation(draft, { ...current, id }));
  }
  // 已打开的主表单可能仍持有旧快照，不能用签出返回的较新对象替换其冲突检查基线。
  const snapshot = missing.length ? { ...checked, objects: [
    ...copy.objects, ...checked.objects.filter(o => o.target === "entity" && !tracked.has(o.id)),
  ] } : copy;
  return { snapshot, operations: combined };
}
