import { test } from "node:test";
import assert from "node:assert/strict";
import { storageErrorKey, StorageRequestError, uploadCatalogImage } from "../src/lib/storage";

test("storageErrorKey maps visual-asset-only and unsupported media errors explicitly", () => {
  assert.deepEqual(storageErrorKey(new StorageRequestError("catalog_assets_only", 403)), {
    key: "storage.files.errVisualOnly",
  });
  assert.deepEqual(storageErrorKey(new StorageRequestError("unsupported_media_type", 415)), {
    key: "storage.files.errUnsupportedMedia",
  });
});

test("uploadCatalogImage completes instant upload and falls back to stream upload on presigned CORS failure", async () => {
  const assetId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const file = new File([new Uint8Array([137, 80, 78, 71])], "scan.png", { type: "image/png" });
  const originalFetch = globalThis.fetch;
  const originalXHR = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
  const putCalls: string[] = [];
  let instant = true;
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.endsWith("/storage/upload/initiate")) {
      const body = JSON.parse(String(init?.body || "{}"));
      assert.equal(body.binding_role, "cover_image");
      return Response.json(instant ? {
        is_instant_upload: true,
        asset_id: assetId.toUpperCase(),
        object_key: "k",
        expires_at: "2026-12-01T00:00:00Z",
      } : {
        is_instant_upload: false,
        asset_id: assetId,
        upload_id: "u1",
        presigned_urls: ["https://s3.example.test/presigned"],
        object_key: "k",
        expires_at: "2026-12-01T00:00:00Z",
      });
    }
    if (url.endsWith("/storage/upload/complete")) {
      return Response.json({ asset: { id: assetId, status: "complete" } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
  class FakeXHR {
    url = "";
    status = 200;
    responseText = "";
    upload: { onprogress?: (ev: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader() {}
    abort() { this.onabort?.(); }
    send() {
      putCalls.push(this.url);
      if (this.url.startsWith("https://s3.example.test/")) {
        this.onerror?.();
        return;
      }
      this.upload.onprogress?.({ lengthComputable: true, loaded: 2, total: 4 });
      this.status = 200;
      this.onload?.();
    }
  }
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXHR;
  try {
    const r1 = await uploadCatalogImage(file);
    assert.deepEqual(r1, { assetId, url: `/api/storage/assets/${assetId}/content` });
    assert.deepEqual(putCalls, []);

    instant = false;
    const progress: number[] = [];
    const r2 = await uploadCatalogImage(file, { onProgress: (p) => progress.push(p) });
    assert.deepEqual(r2, { assetId, url: `/api/storage/assets/${assetId}/content` });
    assert.deepEqual(putCalls, ["https://s3.example.test/presigned", `/api/storage/upload/stream/${assetId}`]);
    assert.deepEqual(progress, [50, 100]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalXHR === undefined) Reflect.deleteProperty(globalThis, "XMLHttpRequest");
    else (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = originalXHR;
  }
});
