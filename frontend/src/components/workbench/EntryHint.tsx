import { endpointHint } from "@/lib/linkBrowser";

/** 只有同名时才补充版次和短编号，完整编号仍可悬停查看。 */
export function EntryHint({ id, attributes }: { id: string; attributes?: Record<string, unknown> }) {
  const { detail, shortId } = endpointHint(id, attributes);
  return <span title={id} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xs font-normal text-text-muted">
    {detail && <span className="[overflow-wrap:anywhere]">{detail}</span>}
    <code>{shortId}</code>
  </span>;
}
