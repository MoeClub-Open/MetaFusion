"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Pencil, Plus, Trash2 } from "lucide-react";
import type { Entity } from "@/components/catalog/api";
import { useI18n } from "@/i18n/I18nProvider";
import { getKindName, getRelationName, useDefinitions } from "@/lib/definitions";
import { canvasBranches, type CanvasEdge } from "./canvasEdges";
import type { EditorRelation } from "./relationDesk";
import styles from "./RelationCanvas.module.css";

type Selection = { node: string } | { edge: string };
type Props = {
  subjectId: string;
  subjectName: string;
  subjectKind: string;
  rows: CanvasEdge[];
  peers: Record<string, Entity>;
  peerLabel: (id: string) => string;
  peerHref: (id: string) => string;
  summary: (relation: EditorRelation) => ReactNode;
  canWrite: boolean;
  canRemove: (relation: EditorRelation) => boolean;
  removeLabel: (relation: EditorRelation) => string;
  locked: boolean;
  canConnect: (peerId: string) => boolean;
  onConnect: (peerId?: string) => void;
  onEdit: (relation: EditorRelation) => void;
  onRemove: (relation: EditorRelation) => void;
};

/** 只负责当前页的选择和连线。编辑、删除和创建都回到已有副本表单。 */
export function RelationCanvas({ subjectId, subjectName, subjectKind, rows, peers, peerLabel, peerHref,
  summary, canWrite, canRemove, removeLabel, locked, canConnect, onConnect, onEdit, onRemove }: Props) {
  const { t, locale } = useI18n();
  const { definitions, kinds } = useDefinitions();
  const [selection, select] = useState<Selection>({ node: subjectId });
  const selected = "edge" in selection ? rows.find(({ r }) => r.id === selection.edge) : undefined;
  const node = "node" in selection ? selection.node : selected?.peerId;
  const peer = node && node !== subjectId && rows.some((row) => row.peerId === node) ? node : undefined;
  const branches = canvasBranches(rows);
  const main = useRef<HTMLDivElement>(null);
  const hub = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);

  // 端点根据实际按钮位置绘制，兼容窄屏和跨语言字号变化。只在本页布局或滚动时更新路径。
  useLayoutEffect(() => {
    const stage = main.current!, center = hub.current!, viewport = scroll.current!;
    const lines = Array.from(viewport.querySelectorAll<HTMLButtonElement>("[data-edge]"), (edge) => ({
      edge, peer: edge.closest("[data-branch]")!.querySelector<HTMLButtonElement>("[data-peer]")!,
    }));
    const paths = stage.querySelectorAll<SVGPathElement>("path[data-wire]");
    const draw = () => {
      const origin = stage.getBoundingClientRect();
      const source = center.getBoundingClientRect();
      const curve = (a: DOMRect, b: DOMRect) => {
        const x = a.right - origin.left, y = a.top + a.height / 2 - origin.top;
        const endX = b.left - origin.left, endY = b.top + b.height / 2 - origin.top;
        const mid = (x + endX) / 2;
        return `M ${x} ${y} C ${mid} ${y}, ${mid} ${endY}, ${endX} ${endY}`;
      };
      lines.forEach(({ edge, peer }, i) => {
        const chip = edge.getBoundingClientRect();
        // 超出视窗的边不画，防止卷动时显示悬空连线。
        const visible = chip.bottom > origin.top && chip.top < origin.bottom;
        paths[i].setAttribute("d", visible ? curve(source, chip) + curve(chip, peer.getBoundingClientRect()) : "");
      });
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(stage);
    observer.observe(center);
    lines.forEach(({ edge, peer }) => { observer.observe(edge); observer.observe(peer); });
    viewport.addEventListener("scroll", draw, { passive: true });
    return () => { observer.disconnect(); viewport.removeEventListener("scroll", draw); };
  }, [rows, locale]);

  const info = (id: string, kind?: string) =>
    [kind && getKindName(kinds, kind, locale), id.slice(-8)].filter(Boolean).join(" · ");
  const edgeLabel = (r: EditorRelation) => getRelationName(definitions, r.type, true, locale);
  const highlighted = (row: CanvasEdge) => selected ? selected.r.id === row.r.id : peer === row.peerId;
  const nodeName = (id: string) => id === subjectId ? subjectName : peerLabel(id);

  return <div className={styles.canvas}>
    <div className={styles.stage} ref={main}>
      <svg className={styles.wires} aria-hidden="true">
        {branches.map(({ edges }) => edges.map((row) =>
          <path key={row.r.id} data-wire="" data-highlight={highlighted(row)} />))}
      </svg>
      <button type="button" ref={hub} className={`mf-focus ${styles.node} ${styles.center}`}
        aria-pressed={!peer && !selected} onClick={() => select({ node: subjectId })} title={subjectName + " · " + subjectId}>
        <strong>{subjectName}</strong>
        <span>{info(subjectId, subjectKind)}</span>
      </button>
      <div ref={scroll} className={styles.branches}>
        {branches.map(({ peerId, edges }) => (
          <div key={peerId} data-branch="" className={styles.branch}>
            <div className={styles.edges}>
              {edges.map(({ r, forward }) => {
                const Arrow = forward ? ArrowRight : ArrowLeft;
                const label = edgeLabel(r);
                const description = [nodeName(r.source_id), label, nodeName(r.target_id), r.id].join(" · ");
                return <button key={r.id} type="button" data-edge="" data-forward={forward}
                  className={`mf-focus ${styles.edge}`} title={description} aria-label={description}
                  aria-pressed={selected?.r.id === r.id} onClick={() => select({ edge: r.id })}>
                  <Arrow size={15} aria-hidden />
                  <span className="truncate">{label}</span>
                  {edges.length > 1 && <small>{r.id.slice(-5)}</small>}
                </button>;
              })}
            </div>
            <button type="button" data-peer="" className={`mf-focus ${styles.node}`}
              title={peerLabel(peerId) + " · " + peerId} aria-pressed={peer === peerId && !selected}
              onClick={() => select({ node: peerId })}>
              <strong>{peerLabel(peerId)}</strong>
              <span>{info(peerId, peers[peerId]?.kind)}</span>
            </button>
          </div>
        ))}
      </div>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-line bg-surface p-2.5 text-xs">
      <div className="min-w-0 flex-1 basis-48 space-y-1 break-words" aria-live="polite">
        {selected ? <>
          <div className="font-medium text-text-strong">
            {nodeName(selected.r.source_id)} → {edgeLabel(selected.r)} → {nodeName(selected.r.target_id)}
          </div>
          <div className="text-text-muted">
            <span className="font-mono" title={selected.r.id}>{selected.r.id.slice(-8)}</span>
            {" · "}{t("catalog.position")} {selected.r.position ?? 0}
          </div>
          {summary(selected.r)}
        </> : <>
          <div className="font-semibold text-text-strong">{peer ? peerLabel(peer) : subjectName}</div>
          <div className="text-text-muted">{peer ? info(peer, peers[peer]?.kind) : t("editor.canvas.hint")}</div>
        </>}
      </div>
      {peer && <a href={peerHref(peer)} target="_blank" rel="noopener noreferrer"
        className="mf-focus inline-flex items-center gap-1 text-primary hover:underline">
        {t("admin.entities.open")}<ArrowUpRight size={13} aria-hidden />
      </a>}
      {selected ? <>
        {canWrite && !!definitions?.relations?.[selected.r.type]?.fields?.length &&
          <button type="button" className={styles.action} onClick={() => onEdit(selected.r)} disabled={locked}>
            <Pencil size={14} aria-hidden />{t("common.edit")}
          </button>}
        {canRemove(selected.r) && <button type="button" className={`${styles.action} text-danger!`} onClick={() => onRemove(selected.r)} disabled={locked}>
          <Trash2 size={14} aria-hidden />{removeLabel(selected.r)}
        </button>}
      </> : canWrite && <button type="button" className={styles.action} onClick={() => onConnect(peer)}
        disabled={locked || (!!peer && !canConnect(peer))}>
        <Plus size={14} aria-hidden />{t("editor.canvas.connect")}
      </button>}
    </div>
  </div>;
}
