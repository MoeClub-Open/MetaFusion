export const DOCS_SERVICE_URL =
  process.env.NEXT_PUBLIC_DOCS_URL || "/docs";

export function getAuthLoginUrl(returnTo?: string): string {
  const redirect = returnTo || (typeof window !== "undefined" ? window.location.href : "/home");
  return `/login?redirect=${encodeURIComponent(redirect)}`;
}

// 密码设置由主站 settings 页维护，供账号管理入口使用。
export function getAuthPasswordUrl(): string {
  return "/settings?tab=password";
}

// 条目 → 论坛的地址。条目页的「在论坛打开」统一收在这里：板块可选，社区页从
// board_code 读初始板块（app/community/page.tsx），不传就是全部板块。
// 社区没有独立域名：站点同域由网关按 /community 前缀分流。
export function getForumEntityUrl(entityId: string, boardCode?: string): string {
  const query = new URLSearchParams({ entity_id: entityId });
  if (boardCode) query.set("board_code", boardCode);
  return `/community?${query.toString()}`;
}

// 合集（collection）就是目录实体：地址与其它实体同一条 /catalog/<id>。
export function getForumCollectionUrl(collectionId: string): string {
  return `/catalog/${encodeURIComponent(collectionId)}`;
}
