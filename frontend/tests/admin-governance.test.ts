import { test } from "node:test";
import assert from "node:assert/strict";
import { canUseCatalogAdminTab } from "../src/lib/catalogAdminNavigation";
import { canEnterAdmin, canEnterCatalogConsole } from "../src/lib/permissions";

const user = (permissions: string[]) => ({ id: "fixture", username: "fixture", permissions });

test("catalog console access does not grant every management section", () => {
  const definitions = user(["catalog.definitions.manage"]);
  for (const section of ["definitions", "extdb", "ratelimits"] as const) assert.ok(canUseCatalogAdminTab(definitions, section));
  for (const section of ["reviews", "merge", "shelves"] as const) assert.equal(canUseCatalogAdminTab(definitions, section), false);
  assert.ok(canUseCatalogAdminTab(user(["catalog.shelves.manage"]), "shelves"));
  assert.equal(canUseCatalogAdminTab(user(["catalog.shelves.manage"]), "definitions"), false);
});

test("foreign management permissions and empty grants cannot enter catalog governance", () => {
  for (const permissions of [[], ["auth.users.manage"], ["storage.asset.moderate"], ["community.report.review"]]) {
    for (const section of ["overview", "entities", "merge", "definitions"] as const) assert.equal(canUseCatalogAdminTab(user(permissions), section), false);
  }
  assert.equal(canUseCatalogAdminTab(null, "merge"), false);
});

test("lifecycle and wildcard grants expose their corresponding management work", () => {
  for (const section of ["entities", "merge"] as const) assert.ok(canUseCatalogAdminTab(user(["catalog.lifecycle.manage"]), section));
  assert.equal(canUseCatalogAdminTab(user(["catalog.lifecycle.manage"]), "definitions"), false);
  assert.equal(canUseCatalogAdminTab(user(["catalog.lifecycle.manage"]), "reviews"), false);
  assert.equal(canUseCatalogAdminTab(user(["catalog.review.manage"]), "reviews"), true);
  for (const section of ["overview", "reviews", "definitions", "shelves", "merge"] as const) assert.ok(canUseCatalogAdminTab(user(["*"]), section));
});

test("single lifecycle grants expose only their own workspaces", () => {
  for (const [code, allowed] of [
    ["catalog.entity.delete", ["entities"]],
    ["catalog.entity.restore", ["entities"]],
    ["catalog.entity.merge", ["entities", "merge"]],
    ["catalog.relation.delete", ["relations"]],
  ] as [string, string[]][]) {
    const operator = user([code]);
    assert.ok(canEnterAdmin(operator) && canEnterCatalogConsole(operator));
    for (const tab of ["overview", "entities", "relations", "merge", "definitions", "reviews", "exchange", "assistant"] as const) {
      assert.equal(canUseCatalogAdminTab(operator, tab), allowed.includes(tab), code + " " + tab);
    }
  }
});

test("unrelated grants cannot manage entities", () => {
  for (const permissions of [["catalog.definitions.manage"], ["catalog.review.manage"], ["catalog.shelves.manage"], ["assistant.manage"], []]) {
    for (const section of ["entities"] as const) assert.equal(canUseCatalogAdminTab(user(permissions), section), false);
  }
  assert.ok(canUseCatalogAdminTab(user(["*"]), "entities"));
});

test("community rate-limit grant opens only the shared rate-limit workspace", () => {
  const operator = user(["community.rate_limits.manage"]);
  assert.ok(canUseCatalogAdminTab(operator, "ratelimits"));
  for (const section of ["overview", "entities", "reviews", "merge", "definitions", "extdb", "shelves", "exchange"] as const) {
    assert.equal(canUseCatalogAdminTab(operator, section), false);
  }
});

test("assistant operators only enter assistant governance and definition operators manage public sources", () => {
  const operator = user(["assistant.manage"]);
  assert.ok(canUseCatalogAdminTab(operator, "assistant"));
  for (const section of ["overview", "entities", "reviews", "merge", "definitions", "extdb", "publicSources", "shelves", "exchange", "ratelimits"] as const) {
    assert.equal(canUseCatalogAdminTab(operator, section), false);
  }
  assert.equal(canUseCatalogAdminTab(user(["catalog.definitions.manage"]), "assistant"), false);
  assert.ok(canUseCatalogAdminTab(user(["catalog.definitions.manage"]), "publicSources"));
  assert.ok(canUseCatalogAdminTab(user(["*"]), "assistant"));
});
