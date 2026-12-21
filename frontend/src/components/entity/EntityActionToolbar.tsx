"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Edit3 } from "lucide-react";
import { useAuth } from "@/lib/authContext";
import { useI18n } from "@/i18n/I18nProvider";
import { canEditEntity, canUseRelationEditor } from "@/lib/permissions";
import type { Entity } from "@/components/catalog/api";
import { EntityLifecycleActions } from "@/components/editor/EntityLifecycle";

interface Props {
  source: Entity & { id: string };
  historical: boolean;
  entityTypeLabel?: string;
  workspaceId?: string | null;
  children?: ReactNode;
}

export function EntityActionToolbar({ source, historical, entityTypeLabel, workspaceId, children }: Props) {
  const { user } = useAuth();
  const { t } = useI18n();
  const canEdit = canEditEntity(user, source);
  const showEditor = !historical && source.state === "active" && (canEdit || canUseRelationEditor(user, source));
  // 关系维护者可以直接打开关系页，不向其展示实体字段编辑入口。
  const params = new URLSearchParams({ edit: "1" });
  if (!canEdit) params.set("section", "relations");
  if (workspaceId) params.set("workspace", workspaceId);
  const href = `/catalog/${source.id}?${params}`;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      {showEditor && <Link href={href} prefetch={false}
        className="mf-focus inline-flex items-center gap-1.5 px-3 h-7 bg-primary text-primary-foreground hover:bg-primary/90 font-semibold">
        <Edit3 className="w-3.5 h-3.5" />
        {canEdit ? t("entity.toolbar.edit", { entityType: entityTypeLabel || t("entity.toolbar.defaultLabel") }) : t("editor.section.relations")}
      </Link>}
      {!historical && <EntityLifecycleActions source={source} />}
      {children}
    </div>
  );
}
