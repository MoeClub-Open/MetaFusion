"use client";

import { useI18n } from "@/i18n/I18nProvider";
import { getFieldName, getKindName, type DynamicDefinitions, type KindMap } from "@/lib/definitions";
import { kindIcon } from "@/lib/kindIcons";
import type { ShelfQuery } from "@/lib/homeSections";

/** 系统货架和个人分区共用。类型变化时保留用户填写的字段，提示不适用的条件。 */
export function ShelfKindPicker({ query, kinds, defs, onChange }: {
  query: ShelfQuery;
  kinds: KindMap;
  defs: DynamicDefinitions | null;
  onChange: (kinds: string[]) => void;
}) {
  const { t, locale } = useI18n();
  const selected = query.kinds ?? [];
  const effective = selected.length ? selected : ["work"];
  const options = Object.keys(kinds).filter((k) => kinds[k].enabled !== false || selected.includes(k));
  const fields = new Set([...Object.keys(query.fields ?? {}), ...Object.keys(query.vocab_terms ?? {})]);
  const conflicts = [...fields].filter((key) => {
    const allowed = defs?.fields?.[key]?.applicable_kinds;
    return allowed?.length && !effective.some((kind) => allowed.includes(kind));
  });
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium text-text-strong">{t("catalog.kindFilter")}</legend>
      <p className="text-xs text-text-muted">{t("home.kindHint", { kind: getKindName(kinds, "work", locale, t("catalog.kind.work")) })}</p>
      <div className="flex flex-wrap gap-1.5">
        {options.map((kind) => {
          const active = selected.includes(kind);
          const Icon = kindIcon(kind);
          return (
            <button
              type="button"
              key={kind}
              aria-pressed={active}
              className={`mf-focus inline-flex items-center gap-1 rounded-lg border px-2.5 min-h-9 max-sm:min-h-11 text-xs cursor-pointer ${active
                ? "bg-primary/15 border-primary/40 text-primary" : "border-line text-text-body hover:bg-surfaceHover"}`}
              onClick={() => onChange(active ? selected.filter((code) => code !== kind) : [...selected, kind])}
            >
              <Icon className="size-3.5" aria-hidden />
              {getKindName(kinds, kind, locale)}
            </button>
          );
        })}
      </div>
      {conflicts.length > 0 && (
        <p role="status" className="text-xs text-warn-soft">
          {t("home.kindConflict", { fields: conflicts.map((key) => getFieldName(defs, key, locale)).join(" · ") })}
        </p>
      )}
    </fieldset>
  );
}
