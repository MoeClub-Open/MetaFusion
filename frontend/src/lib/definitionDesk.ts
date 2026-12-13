import type { Definitions, Names } from "@/components/catalog/api";

export const definitionSections = ["fields", "vocabularies", "relations", "structure", "templates", "schemes"] as const;
export type DefinitionSection = (typeof definitionSections)[number];
export type DefinitionChange = {
  section: DefinitionSection;
  code: string;
  action: "created" | "modified" | "deleted";
};

/** 以持有对象为单位汇总。子字段、词项和结构属性的修改归入其所在定义。 */
export function definitionChanges(base: Definitions, draft: Definitions): DefinitionChange[] {
  const changes: DefinitionChange[] = [];
  for (const section of definitionSections) {
    if (base[section] === draft[section]) continue;
    const before = base[section] ?? {};
    const after = draft[section] ?? {};
    for (const code of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[code] === after[code] || JSON.stringify(before[code]) === JSON.stringify(after[code])) continue;
      changes.push({ section, code, action: !Object.hasOwn(before, code) ? "created" : !Object.hasOwn(after, code) ? "deleted" : "modified" });
    }
  }
  return changes;
}

/** 显示名按当前语言解析，检索则同时覆盖全部语种、反向名称及稳定代码。 */
export function matchesDefinition(code: string, item: { names: Names; reverse_names?: Names }, query: string) {
  const text = [code, ...Object.values(item.names ?? {}), ...Object.values(item.reverse_names ?? {})].join(" ").toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((part) => text.includes(part));
}

/** 当前尚未发布的限定字段选择也参与反查，避免仅展示旧的关系声明。 */
export function fieldRelations(relations: Definitions["relations"], code: string) {
  return Object.entries(relations).filter(([, rule]) => rule.fields?.includes(code));
}
