import {
  can, canEnterCatalogConsole, CATALOG_CONSOLE_CODES, ASSISTANT_MANAGE, CATALOG_DEFINITIONS_MANAGE,
  CATALOG_ENTITY_MERGE, CATALOG_RELATION_DELETE, CATALOG_REVIEW_MANAGE, CATALOG_SHELVES_MANAGE, ENTITY_LIFECYCLE_CODES,
  COMMUNITY_RATE_LIMITS_MANAGE,
} from "./permissions";
import type { User } from "./api";

export type CatalogAdminTab = "overview" | "entities" | "relations" | "definitions" | "reviews"
  | "merge" | "extdb" | "shelves" | "exchange" | "ratelimits" | "assistant" | "curator" | "publicSources";

const sectionPermissions: Partial<Record<CatalogAdminTab, string>> = {
  definitions: CATALOG_DEFINITIONS_MANAGE,
  extdb: CATALOG_DEFINITIONS_MANAGE,
  publicSources: CATALOG_DEFINITIONS_MANAGE,
  shelves: CATALOG_SHELVES_MANAGE,
  reviews: CATALOG_REVIEW_MANAGE,
  assistant: ASSISTANT_MANAGE,
  curator: ASSISTANT_MANAGE,
};

// 管理台入口不授予所有工作面的权限；写入授权仍由各服务端点负责。
export function canUseCatalogAdminTab(user: User | null | undefined, tab: CatalogAdminTab): boolean {
  if (tab === "ratelimits") return can(user, CATALOG_DEFINITIONS_MANAGE) || can(user, COMMUNITY_RATE_LIMITS_MANAGE);
  if (tab === "entities") return ENTITY_LIFECYCLE_CODES.some((code) => can(user, code));
  if (tab === "relations") return can(user, CATALOG_RELATION_DELETE);
  if (tab === "merge") return can(user, CATALOG_ENTITY_MERGE);
  if (!canEnterCatalogConsole(user)) return false;
  if (tab !== "assistant" && tab !== "curator" && !CATALOG_CONSOLE_CODES.some((code) => code !== ASSISTANT_MANAGE && can(user, code))) return false;
  const permission = sectionPermissions[tab];
  return !permission || can(user, permission);
}
