import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyEntity } from "../src/components/catalog/api";
import { editorChanges, editorObjectHref } from "../src/components/catalog/editorChanges";
import type { WorkspaceObject } from "../src/lib/api/collaboration";

test("changes locate deleted attributes, tags, and articles in their actual editing sections", () => {
  const before = emptyEntity();
  before.attributes = { description: "draft" };
  before.translations = { ja: { title: "作品", body: "a" } };
  const current = { ...before, attributes: { tags: ["live"] }, translations: { ja: { title: "作品", body: "b" } } };
  assert.deepEqual(editorChanges(before, current, 1), [
    { section: "article", field: "body", language: "ja" },
    { section: "attributes", field: "attributes", attribute: "description" },
    { section: "basic", field: "attributes", attribute: "tags" },
    { section: "relations", field: "relations" },
  ]);
  assert.deepEqual(editorChanges(before, structuredClone(before), 0), []);
});

test("new language and structure changes identify the correct destinations", () => {
  const before = emptyEntity("track");
  assert.deepEqual(editorChanges(before, { ...before, translations: { en: { title: "Track" } }, number: "1" }, 0), [
    { section: "basic", field: "translations", language: "en" },
    { section: "structure", field: "number" },
  ]);
});

test("workspace navigation differentiates unpublished entities and refuses deleted objects", () => {
  const obj: WorkspaceObject = { id: "e", target: "entity", base_version: 0, base: null, committed: null, document: { kind: "release" }, dirty: true };
  assert.equal(editorObjectHref("w", obj), "/new?workspace=w&entity=e&kind=release");
  assert.equal(editorObjectHref("w", { ...obj, base: {} }), "/catalog/e?workspace=w&edit=1");
  assert.equal(editorObjectHref("w", { ...obj, document: null }), null);
  assert.equal(editorObjectHref("w", { ...obj, target: "relation" }), null);
});
