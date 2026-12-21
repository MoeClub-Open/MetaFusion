import { test } from "node:test";
import assert from "node:assert/strict";
import { saveAdminRateLimits, saveCommunityAdminRateLimits } from "../src/lib/api/admin";
import { previewLifecycle, stageLifecycle, type LifecycleImpact } from "../src/lib/api/catalog";

test("service policy writes preserve community message limits and do not invent sources", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (url, options) => {
    const body = JSON.parse(String(options?.body));
    requests.push({ url: String(url), body });
    return Response.json({ ...body, etag: "next", updated_at: "2026-10-11T00:00:00Z" });
  }) as typeof fetch;
  try {
    await saveAdminRateLimits({ default_per_minute: 180 }, "catalog-etag", "operational reason");
    const messages = { send_per_minute: 180, stranger_per_hour: 5, admin_unlimited: true };
    await saveCommunityAdminRateLimits({ groups: { admin: { per_minute: 30 } } }, messages, "community-etag", "remove exemption");
    assert.deepEqual(requests[0], { url: "/api/admin/rate-limits", body: {
      policy: { default_per_minute: 180 }, expected_etag: "catalog-etag", edit_note: "operational reason",
    } });
    assert.deepEqual(requests[1], { url: "/api/community/admin/rate-limits", body: {
      policy: { groups: { admin: { per_minute: 30 } } }, messages, expected_etag: "community-etag", edit_note: "remove exemption",
    } });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("lifecycle previews are read-only and staging checks both versions without inventing sources", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{url: string; method: string; body?: Record<string, unknown>}> = [];
  globalThis.fetch = (async (url, options) => {
    requests.push({url: String(url), method: options?.method || "GET", ...(options?.body ? {body: JSON.parse(String(options.body))} : {})});
    const params = new URL(String(url), "https://example.test").searchParams;
    return Response.json({ version: 3, entity_id: "source", action: params.get("action"), target_id: params.get("target_id") || undefined,
      blocked: false, fingerprint: "preview" });
  }) as typeof fetch;
  try {
    for (const action of ["delete", "merge", "restore"] as const) {
      requests.length = 0;
      const target = action === "merge" ? "target" : "";
      const impact = await previewLifecycle("source", action, target, 50);
      await stageLifecycle({ id: "copy", version: 7 }, impact);
      assert.equal(requests.length, 2);
      const preview = new URL(requests[0].url, "https://example.test");
      assert.equal(preview.pathname, "/api/catalog/entities/source/lifecycle-impact");
      assert.equal(requests[0].method, "GET");
      assert.deepEqual(Object.fromEntries(preview.searchParams), {
        action, limit: "50", offset: "50", ...(target && { target_id: target }),
      });
      assert.deepEqual({ ...requests[1], url: new URL(requests[1].url, "https://example.test").pathname }, {
        url: "/api/catalog/workspaces/copy/changes", method: "PUT",
        body: { expected_version: 7, operations: [{
          target: "entity", action, id: "source", expected_version: 3, impact_fingerprint: "preview",
          ...(target && { target_id: target }),
        }] },
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("blocked, incomplete and targetless previews cannot stage changes", async () => {
  const copy = { id: "copy", version: 7 };
  const impact: LifecycleImpact = { entity_id: "source", version: 3, action: "delete", fingerprint: "preview",
    total: 1, limit: 50, offset: 0, items: [], blocked: true };
  await assert.rejects(stageLifecycle(copy, impact), /invalid_state/);
  await assert.rejects(stageLifecycle(copy, { ...impact, blocked: false, fingerprint: "" }), /invalid_state/);
  await assert.rejects(stageLifecycle(copy, { ...impact, blocked: false, action: "merge" }), /invalid_merge_target/);
});
