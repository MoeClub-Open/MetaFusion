import type { WorkspaceObject, WorkspaceTarget } from "@/lib/api/collaboration";
import { pickRecordTitle } from "@/lib/titles";
import { editorObjectHref } from "../catalog/editorChanges";
import { revisionContent } from "../catalog/revisionData";

export type ObjectStatus = "uncommitted" | "committed" | "unchanged";
export type ObjectFilter = { target: WorkspaceTarget | "all"; status: ObjectStatus | "all"; query: string };

/** 签出时基线与上次提交相同。未修改的签出项不应误标成已提交的改动。 */
function statusOf(object: WorkspaceObject): ObjectStatus {
  if (object.dirty) return "uncommitted";
  if (object.base === object.committed) return "unchanged";
  if (!object.base || !object.committed) return "committed";
  return JSON.stringify(revisionContent(object.base)) === JSON.stringify(revisionContent(object.committed))
    ? "unchanged" : "committed";
}

/** 关系优先从已在副本中的一端打开，不额外签出另一端。 */
function editHref(workspaceId: string, object: WorkspaceObject, entities: Map<string, WorkspaceObject>) {
  if (!object.document) return null;
  if (object.target === "entity") return editorObjectHref(workspaceId, object);
  const { source_id: source, target_id: target } = object.document;
  if (typeof source !== "string") return null;
  const endpoint = entities.get(source) ?? (typeof target === "string" && entities.get(target));
  const href = endpoint ? editorObjectHref(workspaceId, endpoint)
    : `/catalog/${encodeURIComponent(source)}?${new URLSearchParams({ workspace: workspaceId, edit: "1" })}`;
  return href ? `${href}&${new URLSearchParams({ section: "relations", relation: object.id })}` : null;
}

type Labels = {
  locale: string;
  order: string[];
  kind: (code: string) => string;
  relation: (code: string) => string;
};

/** 一次建立副本内的名称索引。搜索命中原题、别名和关系两端，无需逐行请求详情。 */
export function changeRows(workspaceId: string, objects: WorkspaceObject[], labels: Labels) {
  const entities = new Map<string, WorkspaceObject>();
  const names = new Map<string, { title: string; search: string }>();
  for (const object of objects) {
    if (object.target !== "entity") continue;
    entities.set(object.id, object);
    const doc = object.document ?? object.committed ?? object.base;
    const translations = doc?.translations as Record<string, {
      title?: string; name?: string; aliases?: string[]; nonofficial_aliases?: string[]; nonofficial?: boolean;
    }> | undefined;
    const original = typeof doc?.title === "string" ? doc.title : "";
    const title = pickRecordTitle(labels.locale, translations, original, {
      order: labels.order,
      originalLanguage: typeof doc?.original_language === "string" ? doc.original_language : undefined,
    }) || object.id;
    const aliases = Object.values(translations ?? {}).flatMap((row) =>
      [row?.title, row?.name, ...(row?.aliases ?? []), ...(row?.nonofficial_aliases ?? [])]);
    names.set(object.id, { title, search: [original, ...aliases].join(" ") });
  }
  const rows = objects.map((object) => {
    const doc = object.document ?? object.committed ?? object.base;
    const isEntity = object.target === "entity";
    const code = String((isEntity ? doc?.kind : doc?.type) ?? "");
    const type = isEntity ? labels.kind(code) : labels.relation(code);
    const source = String(doc?.source_id ?? ""), target = String(doc?.target_id ?? "");
    const first = names.get(isEntity ? object.id : source);
    const last = names.get(target);
    const title = isEntity ? first?.title ?? object.id
      : source && target ? `${first?.title ?? source} → ${last?.title ?? target}` : object.id;
    return {
      object, title, type, status: statusOf(object), href: editHref(workspaceId, object, entities),
      search: [object.id, code, type, source, target, first?.search, last?.search, title].join(" ").toLocaleLowerCase(),
    };
  });
  // 只对视图排序，原始副本及提交集合不受影响。
  return rows.sort((a, b) => Number(b.object.dirty) - Number(a.object.dirty));
}

export function filterChangeRows(rows: ReturnType<typeof changeRows>, filter: ObjectFilter) {
  const words = filter.query.toLocaleLowerCase().trim().split(/\s+/);
  return rows.filter((row) =>
    (filter.target === "all" || filter.target === row.object.target)
    && (filter.status === "all" || filter.status === row.status)
    && words.every((word) => row.search.includes(word)));
}
