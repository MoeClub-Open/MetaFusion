import assert from "node:assert/strict";
import { test } from "node:test";
import type { Definitions } from "../src/components/catalog/api";
import { definitionChanges, fieldRelations, matchesDefinition } from "../src/lib/definitionDesk";

const published: Definitions = {
  fields: { duration: { names: {}, type: "number", enabled: true } },
  vocabularies: { genre: { names: {}, terms: { jazz: { names: {}, enabled: true } } } },
  templates: {},
  relations: {
    arranged: {
      names: { "zh-CN": "编曲", "en-US": "Arranged" }, reverse_names: { "en-US": "Arrangement by" },
      source_kinds: ["agent"], target_kinds: ["work"], fields: ["duration"],
      symmetric: false, acyclic: false, max_incoming: 0, max_outgoing: 0, group: "", enabled: true,
    },
  },
};

test("definition review groups nested changes, additions and removals and clears reverted updates", () => {
  const draft = structuredClone(published);
  delete draft.fields.duration;
  draft.vocabularies.genre.terms.jazz.names["en-US"] = "Jazz";
  draft.vocabularies.genre.terms.jazz.enabled = false;
  draft.structure = { medium: { resources: true } };
  assert.deepEqual(definitionChanges(published, draft), [
    { section: "fields", code: "duration", action: "deleted" },
    { section: "vocabularies", code: "genre", action: "modified" },
    { section: "structure", code: "medium", action: "created" },
  ]);
  assert.deepEqual(definitionChanges(published, structuredClone(published)), []);
});

test("definition lookup combines stable codes, names in other locales and inverse names", () => {
  const relation = published.relations.arranged;
  assert.equal(matchesDefinition("arranged", relation, "  ARRANGED   编曲 by "), true);
  assert.equal(matchesDefinition("arranged", relation, "作曲"), false);
  assert.equal(matchesDefinition("arranged", relation, ""), true);
});

test("qualifier lookup respects the working document before publishing", () => {
  const draft = structuredClone(published);
  draft.relations.arranged.fields = [];
  assert.deepEqual(fieldRelations(published.relations, "duration").map(([key]) => key), ["arranged"]);
  assert.deepEqual(fieldRelations(draft.relations, "duration"), []);
});
