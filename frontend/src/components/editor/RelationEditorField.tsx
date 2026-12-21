"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/i18n/I18nProvider";
import { useAuth } from "@/lib/authContext";
import { can, CATALOG_RELATION_DELETE, CATALOG_RELATION_EDIT } from "@/lib/permissions";
import { useDefinitions, getFieldName, getRelationName } from "@/lib/definitions";
import { mapLimit, title, type Entity } from "@/components/catalog/api";
import { getWorkspace, type Workspace, type WorkspaceOperation } from "@/lib/api/collaboration";
import { stageEditingWorkspace } from "@/lib/catalogCommits";
import { editableRelations } from "@/lib/catalogRelationships";
import { EntityPicker, FieldInput } from "@/components/catalog/Fields";
import { FieldValue } from "@/components/catalog/TemplateAttributeSections";
import { ConfirmDialog } from "@/components/oauth/ConfirmDialog";
import {
  Plus, Trash2, Pencil, ArrowLeftRight, AlertCircle, ChevronUp, ChevronDown, ArrowRight, ArrowLeft, ChevronLeft, ChevronRight, RefreshCw, List, Network,
} from "lucide-react";
import { Combobox } from "@/components/ui/Combobox";
import { fetchApi } from "@/lib/api/client";
import { useTitleDisplayOrder } from "@/hooks/useTitleDisplayOrder";
import { Select } from "@/components/ui/Select";
import { RelationCanvas } from "./RelationCanvas";
import { optionsForPeer, relationEndpoints } from "./canvasEdges";
import {
  canRemoveRelation, loadEditorRelations, prepareRelationWrite, relationMove, relationPeers, relationSearchText, relationWorkspaceItems,
  type EditorRelation as Relation,
} from "./relationDesk";

export { checkoutRelationObjects, relationWorkspaceItems } from "./relationDesk";

/** 尚未分配副本实体 ID 时，随条目一起保存的关系。 */
export interface RelationDraft {
  key: string;
  type: string;
  forward: boolean;
  targetId: string;
  position: number;
  attributes: Record<string, any>;
}

interface Props {
  active?: boolean;
  /** 当前端点不允许编辑时，仅开放正式关系删除。 */
  deleteOnly?: boolean;
  workspaceId: string;
  workspaceVersion: number;
  onWorkspaceChange?: (workspace: Workspace) => void;
  /** 新建条目首次保存之前为空。 */
  entityId?: string;
  entityKind: string;
  entityTitle?: string;
  initialView?: "list" | "canvas";
  drafts?: RelationDraft[];
  onDraftsChange?: (next: RelationDraft[]) => void;
}

type TypeOption = { code: string; forward: boolean; targetKinds: string[] };

// 选项值编码"关系＋方向"：两端同 kind 的关系（如 Work→Work）正向/反向是两个选项。
const optionKey = (o: TypeOption) => `${o.code}|${o.forward ? "f" : "r"}`;

/**
 * RelationEditorField：通用编辑器内的关系维护区。
 *
 * 增删改及排序只保存到服务器工作副本，公开事实在 push 或 PR 合并后更新。
 * 词表来自服务端 definitions：本实体可作 source 的类型按正向展示，只能作
 * target 的按反向展示；两端都可时正反均为选项（提交时按方向放置端点）。
 * 关系可携带的属性字段由关系定义的 fields 声明，创建与编辑共用同一套动态表单；
 * 同一副本中的并发写入受工作副本版本控制。
 */
export function RelationEditorField({ active = true, deleteOnly = false, workspaceId, workspaceVersion, onWorkspaceChange, entityId, entityKind,
  entityTitle, initialView = "list", drafts, onDraftsChange }: Props) {
  const { t, locale } = useI18n();
  const { definitions: defs } = useDefinitions();
  const { user } = useAuth();
  const titleOrder = useTitleDisplayOrder();
  const [search, setSearch] = useState("");
  const [direction, setDirection] = useState("");
  const [relationType, setRelationType] = useState("");
  const [page, setPage] = useState(1);
  const [view, setView] = useState(initialView);
  useEffect(() => { setView(initialView); }, [initialView, entityId, workspaceId]);
  const workspace = React.useRef<Workspace | null>(null);
  const scopeRequests = React.useRef(new AbortController());
  const loadRequests = React.useRef<AbortController | null>(null);
  const editingWorkspace = React.useRef<Workspace | null>(null);
  const removeWorkspace = React.useRef<Workspace | null>(null);
  const verifyingCreate = React.useRef(false);
  const loadGeneration = React.useRef(0);
  const loadedVersion = React.useRef<number | null>(null);
  const workspaceChange = React.useRef(onWorkspaceChange);
  workspaceChange.current = onWorkspaceChange;
  const [saved, setSaved] = useState(false);
  const [uncertainCreate, setUncertainCreate] = useState(false);
  const canWrite = !deleteOnly && can(user, CATALOG_RELATION_EDIT);
  const canDelete = can(user, CATALOG_RELATION_DELETE);
  const removeLabel = (row: Relation) => t(row.workspaceCreated ? "editor.relation.undoCreate" : "editor.relation.remove");

  const [items, setItems] = useState<Relation[]>([]);
  const [peers, setPeers] = useState<Record<string, Entity>>({});
  const canRemove = (row: Relation) => canRemoveRelation(row, canWrite, canDelete,
    peers[row.source_id === entityId ? row.target_id : row.source_id]?.state);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [addType, setAddType] = useState("");
  const [addTarget, setAddTarget] = useState("");
  const [addAttrs, setAddAttrs] = useState<Record<string, any>>({});
  const addPanel = React.useRef<HTMLDivElement>(null);
  const [pinnedPeer, setPinnedPeer] = useState("");
  const resetAdd = () => {
    setPinnedPeer("");
    setAddType("");
    setAddTarget("");
    setAddAttrs({});
  };
  const [editing, setEditing] = useState<Relation | null>(null);
  const editPanel = React.useRef<HTMLElement>(null);
  const [editAttrs, setEditAttrs] = useState<Record<string, any>>({});
  // 待确认的删除目标：确认框自绘（见文件尾），这里只记"要删哪条关系"。
  const [pendingRemove, setPendingRemove] = useState<Relation | null>(null);
  const [draftTitles, setDraftTitles] = useState<Record<string, string>>({});

  // 首次保存前的关系随新实体原子保存到同一副本。
  const pendingMode = !entityId && !!onDraftsChange && canWrite;
  const queue = useMemo(() => drafts ?? [], [drafts]);

  // 待提交关系按需补标题，限制并发；未命中的 ID 也记住，避免接口失败后反复重试。
  useEffect(() => {
    if (!active || !pendingMode) return;
    const ids = [...new Set(queue.map((d) => d.targetId).filter((id) => id && !peers[id] && !Object.hasOwn(draftTitles, id)))];
    if (!ids.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    void mapLimit(ids, 4, (id) => signal.aborted ? Promise.resolve(null) :
      fetchApi<Entity>(`/catalog/entities/${id}`, { signal }).catch(() => null)).then((list) => {
      if (signal.aborted) return;
      setDraftTitles((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id, index) => [id, list[index]?.title ?? ""])) }));
    });
    return () => controller.abort();
  }, [active, pendingMode, queue, peers, draftTitles]);

  const load = React.useCallback(async () => {
    if (!workspaceId) return;
    const generation = ++loadGeneration.current;
    loadRequests.current?.abort();
    const controller = new AbortController();
    loadRequests.current = controller;
    const signal = AbortSignal.any([scopeRequests.current.signal, controller.signal]);
    loadedVersion.current = null;
    setLoading(true);
    setError("");
    try {
      const current = await getWorkspace(workspaceId, signal);
      if (!entityId) {
        if (loadGeneration.current !== generation || signal.aborted) return;
        loadedVersion.current = current.version;
        workspace.current = current;
        setPeers(Object.fromEntries(current.objects.filter((object) => object.target === "entity" && object.document)
          .map((object) => [object.id, { ...object.document, id: object.id } as Entity])));
        workspaceChange.current?.(current);
        return;
      }
      const ownEntity = current.objects.find((object) => object.target === "entity" && object.id === entityId);
      const res = ownEntity && ownEntity.base === null
        ? { items: [], entities: {} }
        : await loadEditorRelations(entityId, signal);
      const mainRelations = editableRelations(res.items);
      const projected = relationWorkspaceItems(current, entityId, mainRelations);
      const nextPeers: Record<string, Entity> = { ...res.entities };
      for (const object of current.objects) {
        if (object.target === "entity" && object.document) nextPeers[object.id] = { ...object.document, id: object.id } as Entity;
      }
      if (loadGeneration.current !== generation) return;
      const peerIds = [...new Set(projected.map((relation) => relation.source_id === entityId ? relation.target_id : relation.source_id))];
      const extraPeers = await mapLimit(peerIds.filter((id) => !nextPeers[id]), 4, (id) =>
        signal.aborted ? Promise.resolve(null) : fetchApi<Entity>(`/catalog/entities/${id}`, { signal }).catch(() => null));
      if (loadGeneration.current !== generation) return;
      for (const peer of extraPeers) if (peer?.id) nextPeers[peer.id] = peer;
      loadedVersion.current = current.version;
      workspace.current = current;
      workspaceChange.current?.(current);
      setItems(projected);
      setPeers(nextPeers);
      if (verifyingCreate.current) {
        verifyingCreate.current = false;
        setUncertainCreate(false);
      }
    } catch (e) {
      if (loadGeneration.current === generation) setError(t("editor.relation.loadFailed"));
    } finally {
      if (loadGeneration.current === generation) setLoading(false);
    }
  }, [entityId, workspaceId, t]);

  const stage = async (operations: WorkspaceOperation[], snapshot = workspace.current, rows = items) => {
    if (!snapshot || snapshot.id !== workspaceId) throw new Error(t("collaboration.editor.reload"));
    const signal = scopeRequests.current.signal;
    let result;
    try {
      // 签出后的副本仍要通过 stageEditingWorkspace 的对象和版本双重检查。
      const prepared = await prepareRelationWrite(snapshot, rows, operations, signal);
      result = await stageEditingWorkspace(prepared, operations, signal);
    } catch (reason) {
      if (signal.aborted) return null;
      throw reason;
    }
    if (signal.aborted) return null;
    loadRequests.current?.abort();
    loadGeneration.current += 1;
    workspace.current = result.workspace;
    workspaceChange.current?.(result.workspace);
    setSaved(true);
    return result;
  };

  useEffect(() => {
    const controller = new AbortController();
    scopeRequests.current = controller;
    workspace.current = null;
    loadedVersion.current = null;
    editingWorkspace.current = null;
    removeWorkspace.current = null;
    verifyingCreate.current = false;
    // 从副本变更列表深链到已知的关系 ID。仅预填搜索，不打开编辑操作。
    setSearch(new URLSearchParams(window.location.search).get("relation") ?? "");
    setDirection("");
    setRelationType("");
    setPage(1);
    setDraftTitles({});
    setItems([]);
    setPeers({});
    setSaved(false);
    setUncertainCreate(false);
    setBusy(false);
    setEditing(null);
    setPendingRemove(null);
    setEditAttrs({});
    resetAdd();
    setError("");
    return () => { controller.abort(); loadGeneration.current += 1; };
  }, [entityId, workspaceId, user?.id]);

  // 其它标签保留草稿；切回同一副本版本时复用已加载列表，不重新下载。
  useEffect(() => {
    if (!active || (!entityId && !pendingMode)) return;
    if (loadedVersion.current !== workspaceVersion) void load();
    return () => { loadRequests.current?.abort(); loadGeneration.current += 1; };
  }, [active, entityId, pendingMode, workspaceVersion, user?.id, load]);

  useEffect(() => {
    if (editing && active) editPanel.current?.focus();
  }, [editing, active]);

  // 本实体可用的"关系＋方向"选项：kind 在 source_kinds → 正向；在 target_kinds → 反向。
  const typeOptions = useMemo(() => {
    const out: TypeOption[] = [];
    for (const [code, rel] of Object.entries(defs?.relations || {})) {
      if (!rel.enabled) continue;
      const inSource = rel.source_kinds?.includes(entityKind) ?? false;
      const inTarget = rel.target_kinds?.includes(entityKind) ?? false;
      // 正向：本实体为 source，对端是 target；反向反之。
      if (inSource)
        out.push({ code, forward: true, targetKinds: rel.target_kinds || [] });
      if (inTarget)
        out.push({ code, forward: false, targetKinds: rel.source_kinds || [] });
    }
    out.sort((a, b) => optionKey(a).localeCompare(optionKey(b)));
    return out;
  }, [defs, entityKind]);

  // 从画布连到指定条目时仅提供该种类可用的正反向关系。不能解析对端时不放宽范围。
  const availableTypes = optionsForPeer(typeOptions, pinnedPeer ? peers[pinnedPeer]?.kind ?? "" : undefined);
  const selected = availableTypes.find((o) => optionKey(o) === addType);
  const hasAddDraft = !!(addType || addTarget || pinnedPeer);
  const focusAdd = (peerId?: string) => {
    if (peerId && !hasAddDraft) {
      setPinnedPeer(peerId);
      setAddTarget(peerId);
    }
    requestAnimationFrame(() => {
      addPanel.current?.scrollIntoView({ block: "center" });
      addPanel.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.focus({ preventScroll: true });
    });
  };
  // 关系定义声明的可携带属性字段（definitions.fields 引用），无声明则不出现表单。
  const relationFieldCodes = (code: string): string[] => defs?.relations?.[code]?.fields || [];

  const missingRequired = (code: string, attrs: Record<string, any>): string[] =>
    relationFieldCodes(code).filter((fc) => {
      const f = defs?.fields?.[fc];
      const v = attrs?.[fc];
      return !!f?.required && (v === undefined || v === null || v === "");
    });

  const submit = async () => {
    if (!canWrite || uncertainCreate || !selected || !addTarget || busy || loading || editing) return;
    // 新实体还没有副本 ID，先与实体表单一起保存。
    if (pendingMode) {
      const missingDraft = missingRequired(selected.code, addAttrs);
      if (missingDraft.length > 0) {
        setError(
          t("editor.relation.requiredMissing", {
            fields: missingDraft.map((c) => getFieldName(defs, c, locale)).join("、"),
          }),
        );
        return;
      }
      const siblings = queue.filter((d) => d.type === selected.code && d.forward === selected.forward);
      const nextPos = siblings.reduce((max, d) => Math.max(max, d.position), -1) + 1;
      onDraftsChange?.([
        ...queue,
        {
          key: `${selected.code}|${optionKey(selected)}|${addTarget}|${nextPos}`,
          type: selected.code,
          forward: selected.forward,
          targetId: addTarget,
          position: nextPos,
          attributes: addAttrs,
        },
      ]);
      resetAdd();
      setError("");
      return;
    }
    if (!entityId) return;
    const missing = missingRequired(selected.code, addAttrs);
    if (missing.length > 0) {
      setError(
        t("editor.relation.requiredMissing", {
          fields: missing.map((c) => getFieldName(defs, c, locale)).join("、"),
        }),
      );
      return;
    }
    // 追加到同类同向关系末尾：服务端按 position 稳定排序，写死 0 会让新关系
    // 与已有关系并列、顺序不定，署名次序无法表达。
    const siblings = items.filter(
      (r) =>
        r.type === selected.code &&
        (r.source_id === entityId) === selected.forward,
    );
    const nextPosition =
      siblings.reduce((max, r) => Math.max(max, r.position || 0), -1) + 1;
    setBusy(true);
    setError("");
    try {
      const relation = {
        type: selected.code,
        ...relationEndpoints(entityId, addTarget, selected.forward),
        position: nextPosition,
        attributes: addAttrs,
      };
      if (!await stage([{target:"relation",action:"create",ref:"relation",document:relation}])) return;
      resetAdd();
      if (!workspaceChange.current) await load();
    } catch (e) {
      if ((e as Error).message === "workspace_write_uncertain") {
        setUncertainCreate(true);
        setSaved(false);
        setError("");
      } else setError(friendly((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  // 只按完整列表的同类同向次序移动，禁止名称搜索时跨过用户看不到的条目。
  const groups = useMemo(() => relationPeers(items, entityId ?? ""), [items, entityId]);
  const move = async (r: Relation, delta: -1 | 1) => {
    if (!canWrite) return;
    const group = groups.get(r.id);
    if (!group || search.trim()) return;
    const operations = relationMove(group.siblings, group.index, delta);
    if (!operations.length) return;
    if (operations.length > 100) {
      setError(t("editor.relationDesk.moveLimit"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (!await stage(operations)) return;
      if (!workspaceChange.current) await load();
    } catch (e) {
      setError(friendly((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (r: Relation) => {
    if (!canWrite) return;
    editingWorkspace.current = workspace.current;
    setEditing(r);
    setEditAttrs({ ...(r.attributes || {}) });
    setError("");
  };

  const saveEdit = async (r: Relation) => {
    if (!canWrite) return;
    const missing = missingRequired(r.type, editAttrs);
    if (missing.length > 0) {
      setError(
        t("editor.relation.requiredMissing", {
          fields: missing.map((c) => getFieldName(defs, c, locale)).join("、"),
        }),
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (!await stage([{target:"relation",action:"update",id:r.id,patch:[{path:"/attributes",value:editAttrs}]}], editingWorkspace.current, [r])) return;
      setEditing(null);
      setEditAttrs({});
      if (!workspaceChange.current) await load();
    } catch (e) {
      setError(friendly((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (rel: Relation) => {
    setPendingRemove(null);
    if (!canRemove(rel)) return;
    setBusy(true);
    setError("");
    try {
      if (!await stage([{target:"relation",action:"delete",id:rel.id}], removeWorkspace.current, [rel])) return;
      if (!workspaceChange.current) await load();
    } catch (e) {
      setError(friendly((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const askRemove = (relation: Relation) => {
    if (!canRemove(relation)) return;
    removeWorkspace.current = workspace.current;
    setPendingRemove(relation);
  };

  const friendly = (msg: string) => msg === "forbidden" ? t("editor.relation.forbidden")
    : msg === "workspace_conflict" ? t("collaboration.editor.conflict") : msg;

  const peerLabel = (id: string) => {
    const p = peers[id];
    if (!p) return id.slice(-8);
    return title(p, locale, titleOrder) || p.title || id.slice(-8);
  };

  const peerHref = (id: string) => {
    const object = workspace.current?.objects.find((item) => item.target === "entity" && item.id === id);
    const query = new URLSearchParams({ workspace: workspaceId });
    if (object?.base === null && object.document) {
      query.set("entity", id);
      if (typeof object.document.kind === "string") query.set("kind", object.document.kind);
      return `/new?${query}`;
    }
    return `/catalog/${id}?${query}`;
  };

  const reload = () => {
    if (uncertainCreate) {
      verifyingCreate.current = true;
      resetAdd();
    }
    void load();
  };

  // 关系属性动态输入区：创建与编辑共用，字段集合/类型/必填全部来自后台定义。
  const attrInputs = (
    code: string,
    attrs: Record<string, any>,
    onChange: (next: Record<string, any>) => void,
  ) => {
    const codes = relationFieldCodes(code).filter((fc) => defs?.fields?.[fc]);
    if (codes.length === 0) return null;
    return (
      <div className="cv-grid mt-2">
        {codes.map((fc) => {
          const f = defs?.fields?.[fc]!;
          return (
            <label key={fc} className="text-sm">
              {getFieldName(defs, fc, locale)}
              {f.required ? " *" : ""}
              <FieldInput
                field={f}
                value={attrs?.[fc]}
                onChange={(v) => onChange({ ...attrs, [fc]: v })}
              />
            </label>
          );
        })}
      </div>
    );
  };

  // 已有关系的属性摘要：仅显示有值的字段，枚举/实体引用按 definitions 本地化。
  const attrSummary = (r: { type: string; attributes?: Record<string, any> }) => {
    const codes = relationFieldCodes(r.type).filter((fc) => {
      const v = r.attributes?.[fc];
      return v !== undefined && v !== null && v !== "";
    });
    if (codes.length === 0) return null;
    return (
      <span className="flex w-full flex-wrap gap-1.5 text-xs opacity-80">
        {codes.map((fc) => (
          <span key={fc} className="rounded bg-black/[0.04] px-1.5 py-0.5 dark:bg-white/[0.06]">
            {getFieldName(defs, fc, locale)}:{" "}
            <FieldValue defs={defs} code={fc} value={r.attributes?.[fc]} locale={locale} />
          </span>
        ))}
      </span>
    );
  };

  // 按完整投影生成方向与类型选项，历史停用的类型也可定位。
  const rows = useMemo(() => items.map((r) => {
    const forward = r.source_id === entityId;
    const peerId = forward ? r.target_id : r.source_id;
    const label = getRelationName(defs, r.type, forward, locale);
    return { r, forward, peerId, label, keywords: relationSearchText(r, peerId, peers[peerId], label) };
  }), [items, entityId, defs, locale, peers]);
  const types = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!types.has(row.r.type)) types.set(row.r.type, new Set());
    types.get(row.r.type)!.add(row.label);
  }
  const query = search.trim().toLocaleLowerCase();
  const filtered = rows.filter(({ r, forward, keywords }) =>
    (!direction || forward === (direction === "outgoing")) &&
    (!relationType || r.type === relationType) && (!query || keywords.includes(query)));
  const pageSize = 20;
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pages);
  const displayed = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const locked = busy || loading || !!editing || !!pendingRemove || uncertainCreate;
  const actionClass = "mf-focus inline-flex size-8 shrink-0 items-center justify-center p-0! text-text-body hover:text-primary disabled:opacity-30";
  const directionLabel = (forward: boolean) => t(forward ? "editor.relationDesk.outgoing" : "editor.relationDesk.incoming");
  const subjectName = entityTitle?.trim() || (entityId && peerLabel(entityId)) || t("editor.untitled");

  // 无实体 ID 时由实体表单提供待保存队列。
  if (!entityId && !pendingMode) {
    return (
      <fieldset>
        <legend>{t("catalog.relations")}</legend>
        <p className="text-sm opacity-60">{t(canWrite ? "editor.relation.needSave" : "editor.relation.noPermission")}</p>
      </fieldset>
    );
  }

  return (
    <fieldset>
      <legend>{t("catalog.relations")}</legend>

      {saved && <p className="text-sm text-text-muted">{t("collaboration.editor.saved")} <Link className="text-primary underline" href={`/workspaces/${workspaceId}`}>{t("collaboration.editor.openWorkspace")}</Link></p>}
      {(error || uncertainCreate) && (
        <div className="space-y-2">
          <p role="alert" className="cv-error inline-flex items-center gap-1.5 text-sm text-red-600 dark:text-danger"><AlertCircle className="w-4 h-4 shrink-0" />{uncertainCreate ? t("collaboration.editor.uncertainSave") : error}</p>
          <button type="button" disabled={busy || loading} onClick={reload}>{t("common.refresh")}</button>
        </div>
      )}

      {/* 新条目的关系随实体保存到工作副本。 */}
      {pendingMode && (
        <div className="space-y-1.5">
          <p className="font-mono text-xs text-text-muted">{t("editor.relation.pendingTitle")}</p>
          {queue.length === 0 ? (
            <p className="text-sm opacity-60">{t("editor.relation.pendingEmpty")}</p>
          ) : (
            <ul className="cv-relation-list space-y-1.5">
              {queue.map((d) => (
                <li key={d.key} className="cv-row flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="inline-flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="shrink-0 rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-xs dark:bg-white/[0.08]">
                      {defs?.relations?.[d.type] ? getRelationName(defs, d.type, d.forward, locale) : d.type}
                    </span>
                    {!d.forward && (
                      <ArrowLeftRight className="w-3 h-3 shrink-0 opacity-50" aria-label={t("editor.relation.reverse")} />
                    )}
                    <span className="truncate text-text-strong">{draftTitles[d.targetId] || peers[d.targetId]?.title || d.targetId}</span>
                    {attrSummary(d)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onDraftsChange?.((drafts || []).filter((x) => x.key !== d.key))}
                    className="inline-flex shrink-0 items-center gap-1 text-xs opacity-60 hover:opacity-100 hover:text-red-600 dark:hover:text-danger"
                    title={t("editor.relation.undoCreate")}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {t("editor.relation.undoCreate")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {entityId && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1" role="group" aria-label={t("relationView.switch")}>
            {([["list", List, t("editor.canvas.list")], ["canvas", Network, t("entity.page.viewGraph")]] as const)
              .map(([mode, Icon, label]) => (
                <button type="button" key={mode} aria-pressed={view === mode} onClick={() => setView(mode)}
                  className={`mf-focus inline-flex min-h-8 items-center gap-1.5 text-xs! ${view === mode ? "border-primary! bg-primary/10! text-primary!" : ""}`}>
                  <Icon size={14} aria-hidden />{label}
                </button>
              ))}
          </div>
          {canWrite && <button className="mf-focus inline-flex min-h-8 items-center gap-1.5 text-xs!" type="button"
            disabled={locked} onClick={() => focusAdd()}>
            <Plus size={14} aria-hidden />{hasAddDraft ? t("editor.canvas.resume") : t("editor.relation.add")}
          </button>}
        </div>
      )}

      {editing && canWrite && (
        <section ref={editPanel} tabIndex={-1} className="my-2 scroll-mt-36 rounded-control border border-primary/40 bg-primary/5 p-3">
          <h3 className="flex flex-wrap items-center gap-2 break-words text-sm font-semibold">
            <Pencil className="size-4 text-primary" aria-hidden />
            {getRelationName(defs, editing.type, editing.source_id === entityId, locale)}
            <span>{peerLabel(editing.source_id === entityId ? editing.target_id : editing.source_id)}</span>
            <code title={editing.id} className="text-xs font-normal text-text-muted">{editing.id.slice(-8)}</code>
          </h3>
          {attrInputs(editing.type, editAttrs, setEditAttrs)}
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy || loading} onClick={() => saveEdit(editing)} className="cv-primary">
              {t("common.save")}
            </button>
            <button type="button" disabled={busy} onClick={() => { setEditing(null); setEditAttrs({}); }}>
              {t("common.cancel")}
            </button>
          </div>
        </section>
      )}

      {!pendingMode && (loading ? (
        <p className="text-sm text-text-muted" role="status">{t("catalog.loading")}</p>
      ) : !items.length && (view !== "canvas" || error) ? (
        !error && <div className="flex items-center justify-between gap-2 text-sm text-text-muted">
          {t("editor.relation.none")}
          <button type="button" className={actionClass} disabled={locked} aria-label={t("common.refresh")} onClick={reload}><RefreshCw className="size-3.5" /></button>
        </div>
      ) : (
        <div className="@container min-w-0 space-y-2">
          <div className="grid grid-cols-2 gap-2 @lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.2fr)]">
            <input className="col-span-2 min-w-0 @lg:col-span-1" type="search" value={search}
              placeholder={t("editor.relationDesk.search")} aria-label={t("editor.relationDesk.search")}
              onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
              onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
            <Select value={direction} onChange={(v) => { setDirection(v); setPage(1); }}
              aria-label={t("editor.relationDesk.direction")}
              options={[
                { value: "", label: t("editor.relationDesk.direction") },
                { value: "outgoing", label: directionLabel(true) },
                { value: "incoming", label: directionLabel(false) },
              ]} />
            <Combobox value={relationType} onChange={(v) => { setRelationType(v); setPage(1); }}
              aria-label={t("editor.relation.addType")} placeholder={t("catalog.allTypes")}
              searchPlaceholder={t("editor.relation.pickType")}
              options={[
                { value: "", label: t("catalog.allTypes") },
                ...Array.from(types, ([value, names]) => {
                  const label = [...names].join(" / ");
                  return { value, label, search: `${value} ${label}` };
                }),
              ]} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-text-muted">
            <span role="status" className="mr-auto">{t("editor.relationDesk.count", { count: filtered.length, total: items.length })}</span>
            {(search || direction || relationType) && (
              <button type="button" className="text-xs! text-primary" onClick={() => {
                setSearch(""); setRelationType(""); setDirection(""); setPage(1);
              }}>{t("work.detail.clearFilters")}</button>
            )}
            <button type="button" className={actionClass} disabled={locked} aria-label={t("common.refresh")} onClick={reload}>
              <RefreshCw className="size-3.5" />
            </button>
          </div>
          {view === "canvas" && entityId ? <>
            {!displayed.length && <p className="text-sm text-text-muted">{t(items.length ? "relations.filterEmpty" : "editor.relation.none")}</p>}
            <RelationCanvas key={JSON.stringify([entityId, workspaceId, currentPage, search, direction, relationType])}
              subjectId={entityId} subjectName={subjectName} subjectKind={entityKind}
              rows={displayed} peers={peers} peerLabel={peerLabel} peerHref={peerHref}
              summary={attrSummary} canWrite={canWrite} canRemove={canRemove} removeLabel={removeLabel} locked={locked || hasAddDraft}
              canConnect={(id) => !!peers[id]?.kind && !!optionsForPeer(typeOptions, peers[id].kind).length}
              onConnect={focusAdd} onEdit={startEdit} onRemove={askRemove} />
            {hasAddDraft && <p className="text-xs text-text-muted">{t("editor.canvas.draft")}</p>}
          </> : !displayed.length ? <p className="py-3 text-sm text-text-muted">{t("relations.filterEmpty")}</p> : (
            <ul className="divide-y divide-line-subtle rounded-control border border-line">
              {displayed.map(({ r, forward, label, peerId }) => {
                const group = groups.get(r.id)!;
                const DirectionIcon = forward ? ArrowRight : ArrowLeft;
                const editLabel = `${t("common.edit")} · ${peerLabel(peerId)}`;
                const deleteLabel = `${removeLabel(r)} · ${peerLabel(peerId)}`;
                return (
                  <li key={r.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 px-2 py-2 hover:bg-surfaceHover @xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]">
                    <div className="flex min-w-0 items-center gap-1.5 text-xs text-text-body">
                      <DirectionIcon aria-label={directionLabel(forward)}
                        className={`size-4 shrink-0 ${forward ? "text-primary" : "text-success"}`} />
                      <span className="break-words">{label}</span>
                      {group.siblings.length > 1 && (
                        <span className="ml-auto font-mono text-[11px] text-text-muted">{group.index + 1}/{group.siblings.length}</span>
                      )}
                    </div>
                    <Link href={peerHref(peerId)}
                      className="mf-focus col-start-1 break-words text-sm font-medium text-primary hover:underline @xl:col-start-2">
                      {peerLabel(peerId)}
                    </Link>
                    {(canWrite || canRemove(r)) && (
                      <div className="col-start-2 row-span-2 row-start-1 flex items-center gap-1 @xl:col-start-3 @xl:row-span-1 @xl:row-start-1">
                        {canWrite && group.siblings.length > 1 && ([-1, 1] as const).map((delta) => {
                          const Icon = delta < 0 ? ChevronUp : ChevronDown;
                          const hint = query ? t("editor.relationDesk.moveSearch") :
                            t(delta < 0 ? "editor.relation.moveUp" : "editor.relation.moveDown");
                          return (
                            <button key={delta} type="button" className={actionClass} title={hint} aria-label={hint}
                              disabled={locked || !!query || !group.siblings[group.index + delta]} onClick={() => move(r, delta)}>
                              <Icon className="size-4" aria-hidden />
                            </button>
                          );
                        })}
                        {canWrite && relationFieldCodes(r.type).length > 0 && (
                          <button type="button" className={actionClass} title={editLabel} aria-label={editLabel}
                            disabled={locked} onClick={() => startEdit(r)}>
                            <Pencil className="size-3.5" aria-hidden />
                          </button>
                        )}
                        {canRemove(r) && <button type="button" className={`${actionClass} hover:text-danger`} title={deleteLabel} aria-label={deleteLabel}
                          disabled={locked} onClick={() => askRemove(r)}>
                          <Trash2 className="size-3.5" aria-hidden />
                        </button>}
                      </div>
                    )}
                    <div className="col-span-full empty:hidden">{attrSummary(r)}</div>
                  </li>
                );
              })}
            </ul>
          )}
          {pages > 1 && (
            <nav className="flex items-center justify-end gap-2 text-xs text-text-muted" aria-label={t("pagination.label")}>
              <button type="button" className={actionClass} disabled={currentPage <= 1}
                aria-label={t("pagination.prev")} onClick={() => setPage(currentPage - 1)}><ChevronLeft className="size-4" /></button>
              <span>{t("common.pagination", { page: currentPage, total: pages })}</span>
              <button type="button" className={actionClass} disabled={currentPage >= pages}
                aria-label={t("pagination.next")} onClick={() => setPage(currentPage + 1)}><ChevronRight className="size-4" /></button>
            </nav>
          )}
        </div>
      ))}

      {/* 删除权限不开放新增与排序。 */}
      {canWrite ? (
      <div ref={addPanel} className="@container mt-3 space-y-2 border-t border-line pt-3" inert={busy || uncertainCreate}>
        {hasAddDraft && <div className="flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 break-words text-text-muted">
            {pinnedPeer ? `${t("editor.canvas.pinned")} · ${peerLabel(pinnedPeer)} · ${pinnedPeer.slice(-8)}` : t("editor.relation.add")}
          </span>
          <button type="button" className="mf-focus shrink-0 text-xs!" onClick={resetAdd}>{t("common.cancel")}</button>
        </div>}
        <div className="grid gap-2 @lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] @lg:items-end">
          <label className="block text-sm">
            {t("editor.relation.addType")}
            <Combobox
              value={addType}
              onChange={(x) => {
                if (x === addType) return;
                setAddType(x);
                setAddTarget(pinnedPeer);
                setAddAttrs({});
              }}
              options={availableTypes.map((o) => {
                const name = getRelationName(defs, o.code, o.forward, locale);
                return {
                  value: optionKey(o),
                  label: o.forward ? name : `${name}（${t("editor.relation.reverse")}）`,
                  search: `${optionKey(o)} ${name}`,
                };
              })}
              placeholder={t("editor.relation.pickType")}
              searchPlaceholder={t("editor.relation.pickType")}
              aria-label={t("editor.relation.addType")}
            />
          </label>
          <div className="text-sm">
            {t("editor.relation.addTarget")}
            {pinnedPeer ? <p className="truncate py-1.5 font-medium text-text-strong" title={pinnedPeer}>{peerLabel(pinnedPeer)}</p> : selected && (
              <EntityPicker
                kinds={selected.targetKinds}
                value={addTarget}
                onChange={setAddTarget}
              />
            )}
          </div>
          <button
            type="button"
            disabled={locked || !selected || !addTarget || (!!entityId && !workspace.current)}
            onClick={submit}
            className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            {t(pendingMode ? "editor.relation.addPending" : "editor.relation.add")}
          </button>
        </div>
        {pinnedPeer && selected && <div className="break-words text-xs text-text-body">
          {selected.forward ? subjectName : peerLabel(pinnedPeer)} → {getRelationName(defs, selected.code, true, locale)} → {selected.forward ? peerLabel(pinnedPeer) : subjectName}
        </div>}
        {selected && attrInputs(selected.code, addAttrs, setAddAttrs)}
      </div>
      ) : (
        <p className="text-sm text-text-muted">{t(canDelete ? "editor.relation.deleteOnly" : "editor.relation.noPermission")}</p>
      )}

      {/* 删除关系是破坏性动作：确认框自绘（原生 confirm 不可本地化），说明写清"与谁、哪一类关系"。 */}
      {active && pendingRemove && canRemove(pendingRemove) && (
        <ConfirmDialog
          open
          title={removeLabel(pendingRemove)}
          message={t(pendingRemove.workspaceCreated ? "editor.relation.undoCreateConfirm" : "editor.relation.removeConfirm", {
            label: defs?.relations?.[pendingRemove.type]
              ? getRelationName(defs, pendingRemove.type, pendingRemove.source_id === entityId, locale)
              : pendingRemove.type,
            peer: `${peerLabel(pendingRemove.source_id === entityId ? pendingRemove.target_id : pendingRemove.source_id)} · ${pendingRemove.id.slice(-8)}`,
          })}
          confirmLabel={removeLabel(pendingRemove)}
          busy={busy}
          onClose={() => setPendingRemove(null)}
          onConfirm={() => void remove(pendingRemove)}
        />
      )}
    </fieldset>
  );
}

export default RelationEditorField;
