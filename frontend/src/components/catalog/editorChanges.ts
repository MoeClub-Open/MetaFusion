import type { Entity } from "./api";
import type { WorkspaceObject } from "@/lib/api/collaboration";

export type EditorChange = {
  section: "basic" | "article" | "attributes" | "structure" | "media" | "relations";
  field: string;
  attribute?: string;
  language?: string;
};

const differs = (a: unknown, b: unknown) => a !== b && JSON.stringify(a) !== JSON.stringify(b);

/** 面板按编辑位置显示变更。增删语种、删除属性也须纳入，正文与题名分别定位。 */
export function editorChanges(before: Entity, now: Entity, pendingCount: number): EditorChange[] {
  const result: EditorChange[] = [];
  for (const key of ["kind", "title", "original_language"] as const) {
    if (differs(before[key], now[key])) result.push({ section: "basic", field: key });
  }
  for (const language of new Set([...Object.keys(before.translations), ...Object.keys(now.translations)])) {
    const oldRow = before.translations[language], newRow = now.translations[language];
    if (!differs(oldRow, newRow)) continue;
    const { body: oldBody, ...oldTitle } = oldRow || {};
    const { body: newBody, ...newTitle } = newRow || {};
    if (differs(oldTitle, newTitle)) result.push({ section: "basic", field: "translations", language });
    if ((oldBody || "") !== (newBody || "")) result.push({ section: "article", field: "body", language });
  }
  for (const key of new Set([...Object.keys(before.attributes), ...Object.keys(now.attributes)])) {
    if (differs(before.attributes[key], now.attributes[key])) {
      result.push({ section: key === "tags" ? "basic" : "attributes", field: "attributes", attribute: key });
    }
  }
  for (const key of ["work_id", "content_unit_id", "release_id", "medium_id", "parent_id", "position", "number", "contents", "subjects"] as const) {
    if (differs(before[key], now[key])) result.push({ section: "structure", field: key });
  }
  for (const key of ["external_links", "pictures"] as const) {
    if (differs(before[key], now[key])) result.push({ section: "media", field: key });
  }
  if (pendingCount) result.push({ section: "relations", field: "relations" });
  return result;
}

/** 尚未合入的新增对象没有公开详情页，必须携带原副本和对象标识进入编辑器。 */
export function editorObjectHref(workspaceId: string, object: WorkspaceObject) {
  // 生命周期快照必须保留预览指纹；普通实体编辑不能改写它。
  if (object.target !== "entity" || !object.document || object.document._lifecycle) return null;
  const query = new URLSearchParams({ workspace: workspaceId });
  if (object.base === null) {
    query.set("entity", object.id);
    if (typeof object.document.kind === "string") query.set("kind", object.document.kind);
    return `/new?${query}`;
  }
  query.set("edit", "1");
  return `/catalog/${object.id}?${query}`;
}
