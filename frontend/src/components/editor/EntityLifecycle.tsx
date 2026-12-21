"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Pagination, Select } from "antd";
import { GitMerge, RotateCcw, Trash2 } from "lucide-react";
import type { Entity } from "@/components/catalog/api";
import { useI18n } from "@/i18n/I18nProvider";
import { ApiError, fetchApi, previewLifecycle, stageLifecycle, type LifecycleAction, type LifecycleImpact } from "@/lib/api";
import { createWorkspace, getWorkspace, listWorkspaces, type Workspace } from "@/lib/api/collaboration";
import { useAuth } from "@/lib/authContext";
import { localizeCatalogError } from "@/lib/catalogErrors";
import { getKindName, useDefinitions } from "@/lib/definitions";
import { isStagedLifecycle, lifecycleLabels as labels } from "@/lib/lifecycle";
import { LifecycleImpactList } from "@/components/catalog/LifecycleImpactList";
import { isCompatibleMergeTarget } from "@/lib/mergeTarget";
import { can, CATALOG_ENTITY_DELETE, CATALOG_ENTITY_MERGE, CATALOG_ENTITY_RESTORE } from "@/lib/permissions";

type RecordWithId = Entity & { id: string };

export function EntityLifecycleActions({ source, hideMerge }: { source: RecordWithId; hideMerge?: boolean }) {
  const { user } = useAuth();
  const { t } = useI18n();
  const [action, setAction] = useState<LifecycleAction>();
  const merge = !hideMerge && source.state === "active" && can(user, CATALOG_ENTITY_MERGE);
  const remove = source.state === "active" && can(user, CATALOG_ENTITY_DELETE);
  const restore = source.state === "deleted" && can(user, CATALOG_ENTITY_RESTORE);
  return <>
    {merge && <Button size="small" icon={<GitMerge size={14} />} onClick={() => setAction("merge")}>{t(labels.merge)}</Button>}
    {remove && <Button size="small" danger icon={<Trash2 size={14} />} onClick={() => setAction("delete")}>{t(labels.delete)}</Button>}
    {restore && <Button size="small" icon={<RotateCcw size={14} />} onClick={() => setAction("restore")}>{t(labels.restore)}</Button>}
    {action && ({ merge, delete: remove, restore })[action] &&
      <EntityLifecycleDialog key={`${user?.id}:${source.id}:${source.version}`} source={source} action={action} onClose={() => setAction(undefined)} />}
  </>;
}

// 输入名称筛选同层级候选，也可直接粘贴 UUID。最终归属和影响由服务器再次校验。
function TargetPicker({ source, target, onChange, disabled }: {
  source: RecordWithId; target?: RecordWithId; onChange: (entity?: RecordWithId) => void; disabled: boolean;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<RecordWithId[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setItems([]);
    setError(false);
    const timer = setTimeout(async () => {
      const q = query.trim();
      const params = new URLSearchParams({ q, kind: source.kind, state: "active", limit: "30" });
      try {
        const candidates = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(q)
          ? [await fetchApi<RecordWithId>(`/catalog/entities/${q}`, { signal })]
          : (await fetchApi<{ items: RecordWithId[] }>(`/catalog/entities?${params}`, { signal })).items;
        if (!signal.aborted) setItems(candidates.filter((item) => isCompatibleMergeTarget(source, item)));
      } catch {
        if (!signal.aborted) setError(true);
      }
    }, 200);
    return () => { clearTimeout(timer); request.abort(); };
  }, [source, query]);
  return <div>
    <Select className="w-full" disabled={disabled} allowClear
      aria-label={t("admin.console.targetUuid")} placeholder={t("editor.lifecycle.chooseTarget")}
      showSearch={{ filterOption: false, onSearch: setQuery }} value={target?.id}
      onChange={(id) => { onChange(items.find((item) => item.id === id)); setQuery(""); }}
      options={items.map((item) => ({ value: item.id, label: item.title + " · " + item.id }))} />
    {error && <p role="alert" className="text-danger">{t("catalog.connectionError")}</p>}
  </div>;
}

function ImpactRows({ impact, onPage, disabled }: {
  impact: LifecycleImpact; onPage: (offset: number) => void; disabled: boolean;
}) {
  const { t } = useI18n();
  return <section className="space-y-2">
    <h3 className="font-semibold">{t("editor.lifecycle.impact", { count: impact.total })}</h3>
    {impact.blocked && <Alert type="warning" showIcon title={t("editor.lifecycle.blocked")} />}
    <LifecycleImpactList items={impact.items} />
    <Pagination simple hideOnSinglePage disabled={disabled} current={1 + impact.offset / impact.limit}
      total={impact.total} pageSize={impact.limit} onChange={(page) => onPage((page - 1) * impact.limit)} />
  </section>;
}

export function EntityLifecycleDialog({ source, action, initialTarget, onClose }: {
  source: RecordWithId; action: LifecycleAction; initialTarget?: RecordWithId; onClose: () => void;
}) {
  const { t, tr, locale } = useI18n();
  const { kinds } = useDefinitions();
  const [target, setTarget] = useState(initialTarget);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [impact, setImpact] = useState<LifecycleImpact>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [saved, setSaved] = useState<{ id: string; uncertain: boolean }>();
  const [copies, setCopies] = useState<Workspace[]>([]);
  const [workspace, setWorkspace] = useState<Workspace>();
  const [listError, setListError] = useState(false);
  const [copyPage, setCopyPage] = useState(1);
  const [copyTotal, setCopyTotal] = useState(0);
  const [listRevision, setListRevision] = useState(0);
  const copyLimit = 20;
  const [showCopies, setShowCopies] = useState(false);
  const previous = workspace?.objects.find((item) => item.target === "entity" && item.id === source.id)?.document?._lifecycle;
  // 翻页保留已选副本和用户确认时的版本，不能悄悄切换保存位置。
  const choices = workspace ? [workspace, ...copies.filter((copy) => copy.id !== workspace.id)] : copies;
  const ready = action !== "merge" || !!target;
  const fingerprint = useRef<string | undefined>(undefined);

  useEffect(() => {
    // 列表响应包含每份副本的对象，只在用户展开选择器后再取。
    if (!showCopies) return;
    const request = new AbortController();
    setListError(false);
    setCopies([]);
    listWorkspaces({ limit: copyLimit, offset: (copyPage - 1) * copyLimit }, request.signal).then(({ items, total }) => {
      if (request.signal.aborted) return;
      setCopyTotal(total);
      setCopies(items.filter((copy) => copy.state === "active"));
    }).catch(() => { if (!request.signal.aborted) setListError(true); });
    return () => request.abort();
  }, [copyPage, listRevision, showCopies]);

  useEffect(() => {
    if (!ready) return;
    const request = new AbortController();
    previewLifecycle(source.id, action, target?.id ?? "", offset, request.signal).then((result) => {
      if (request.signal.aborted) return;
      // 不把不同时间点的分页拼在一起，也不以过期标题确认新版本的操作。
      if (result.entity_id !== source.id || result.action !== action || result.version !== source.version ||
          result.target_id !== target?.id || !result.fingerprint) throw new Error("version_conflict");
      const kept = result.items.find((item) => item.action === "target");
      if (kept && kept.version !== target?.version) throw new Error("version_conflict");
      if (offset && fingerprint.current !== result.fingerprint) throw new Error("lifecycle_impact_conflict");
      fingerprint.current = result.fingerprint;
      setImpact(result);
    }).catch((err) => {
      if (!request.signal.aborted) setError(action === "restore" && err.message === "invalid_state" ? "restore_unavailable" : err.message);
    });
    return () => request.abort();
  }, [source.id, source.version, action, target?.id, target?.version, ready, offset, revision]);

  function refresh(nextOffset = 0) {
    setError("");
    setImpact(undefined);
    setOffset(nextOffset);
    setRevision((value) => value + 1);
  }

  async function retryPreview() {
    // 版本冲突后只重读用户选中的副本。更新版本和预览后仍须再次确认保存。
    if (workspace && error === "workspace_version_conflict") {
      setBusy(true);
      try {
        const latest = await getWorkspace(workspace.id);
        if (latest.state !== "active") throw new Error("workspace_archived");
        setWorkspace(latest);
      } catch (err) {
        setError((err as Error).message);
        return;
      } finally {
        setBusy(false);
      }
    }
    refresh();
  }

  async function save() {
    if (writing.current || !impact || impact.blocked || error) return;
    writing.current = true;
    setBusy(true);
    let id = workspace?.id;
    try {
      id ??= crypto.randomUUID();
      // 只在确认后创建副本。若保存被拒绝，重试时沿用已创建的副本。
      const copy = workspace ?? await createWorkspace({ id, name: Array.from(t(labels[action]) + " · " + source.title).slice(0, 200).join("") });
      if (!workspace) setWorkspace(copy);
      await stageLifecycle(copy, impact);
      setSaved({ id, uncertain: false });
    } catch (err) {
      if (!id) {
        setError("invalid_state");
      } else if (!(err instanceof ApiError) || err.status >= 500) {
        // 请求可能已落库，保留副本入口供用户检查，不重放写入。
        setSaved({ id, uncertain: true });
      } else {
        setImpact(undefined);
        if (err.message === "workspace_version_conflict" || err.message === "workspace_archived") {
          setListRevision((value) => value + 1);
        }
        setError(err.message);
      }
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  return <Modal open width={620} title={t(labels[action])} closable={!busy} keyboard={!busy}
    mask={{ closable: !busy }} onCancel={onClose} footer={saved ? null : <>
      <Button onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
      <Button type="primary" danger={action === "delete"} loading={busy} disabled={!impact || impact.blocked || !!error} onClick={save}>
        {t("collaboration.editor.save")}
      </Button>
    </>}>
    {saved ? <div className="space-y-3">
      <Alert type={saved.uncertain ? "warning" : "success"} showIcon
        title={t(saved.uncertain ? "collaboration.editor.uncertainSave" : "collaboration.editor.saved")}
        description={t("collaboration.workspaceDescription")} />
      <Link className="text-primary underline" href={`/workspaces/${saved.id}`}>{t("collaboration.editor.openWorkspace")}</Link>
    </div> : <div className="space-y-3">
      <p>{t(action === "merge" ? "admin.console.mergeConfirm" : action === "delete" ? "editor.lifecycle.deleteHint" : "editor.lifecycle.restoreHint")}</p>
      {[source, target].map((record, index) => record && <div key={record.id} className="border-l-2 border-line pl-2">
        <div className="text-xs text-text-muted">{t(index ? "admin.console.targetUuid" : "admin.console.sourceUuid")}</div>
        <div className="font-medium break-words">{record.title} · {getKindName(kinds, record.kind, locale, tr(`catalog.kind.${record.kind}`, record.kind))} · v{record.version}</div>
        <div className="font-mono text-xs break-all">{record.id}</div>
      </div>)}
      {action === "merge" && !initialTarget && <TargetPicker source={source} target={target} disabled={busy}
        onChange={(value) => { setTarget(value); refresh(); }} />}
      {error ? <Alert type="error" showIcon title={localizeCatalogError(error, t)}
        action={<Button size="small" loading={busy} onClick={retryPreview}>{t("catalog.retry")}</Button>} />
        : impact ? <ImpactRows impact={impact} onPage={refresh} disabled={busy} />
        : ready && <p role="status">{t("common.loading")}</p>}
      <div className="space-y-1">
        <label htmlFor="lifecycle-workspace">{t("collaboration.editor.workspace")}</label>
        <Select id="lifecycle-workspace" className="w-full" onOpenChange={(open) => { if (open) setShowCopies(true); }} disabled={busy} value={workspace?.id ?? ""}
          options={[{ value: "", label: t("collaboration.createWorkspace") }, ...choices.map((copy) => ({
            value: copy.id, label: (copy.name || t("collaboration.unnamedWorkspace")) + " · " + copy.id.slice(-8) + " · v" + copy.version,
          }))]} onChange={(id) => {
            setWorkspace(choices.find((copy) => copy.id === id));
            if (error) refresh();
          }} />
        <Pagination simple hideOnSinglePage current={copyPage} pageSize={copyLimit} disabled={busy}
          total={copyTotal} onChange={setCopyPage} aria-label={t("collaboration.workspaces")} />
        {isStagedLifecycle(previous) && <Alert type="warning" showIcon
          title={t("editor.lifecycle.replace", { action: t(labels[previous.action]) })} />}
        {listError && <p role="alert" className="text-danger">{t("catalog.connectionError")}
          <Button size="small" type="link" onClick={() => setListRevision((value) => value + 1)}>{t("catalog.retry")}</Button>
        </p>}
        <p className="text-xs text-text-muted">{t("collaboration.workspaceDescription")}</p>
      </div>
    </div>}
  </Modal>;
}
