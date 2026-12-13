import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../src/i18n/I18nProvider";
import { ReleaseAgentFacts } from "../src/components/entity/EntityTemporalSnapshot";
import { loadEntityRelationships, editableRelations, type RelationshipLink } from "../src/lib/catalogRelationships";
import { relationDirectoryRows } from "../src/lib/relationDirectory";
import { getRelationName, type RelationshipRule } from "../src/lib/definitions";
import { emptyEntity } from "../src/components/catalog/api";
import {
  completeReleaseResponsibilities,
  releaseAgentFacts,
  responsibilityInterval,
  withoutReleaseResponsibilities,
} from "../src/lib/releaseResponsibilities";

const link = (key: string, extra: Partial<RelationshipLink> = {}): RelationshipLink => ({
  key, rule_code: "attribute:attachments[].store", class: "reference", source_id: "release", target_id: "publisher", position: 0, ...extra,
});

test("store references survive pagination and show the release from the organization side", async () => {
  const offsets: number[] = [];
  const entities = { publisher: { ...emptyEntity("agent"), id: "publisher", title: "Publisher" }, release: { ...emptyEntity("release"), id: "release", title: "棘アリ [通常盤]" } };
  const result = await loadEntityRelationships("publisher", async (offset) => {
    offsets.push(offset);
    return { subject_id: "publisher", items: offset === 0
      ? [link("ownership", { class: "ownership", rule_code: "structure:release_medium" })]
      : [link("store-reference"), link("credit", { class: "semantic", rule_code: "relation:published_by", version: 7, attributes: { credit_role: "発売元" } })],
    entities, has_more: offset === 0, limit: 2 };
  });
  assert.deepEqual(offsets, [0, 2]);
  assert.equal(result.items.length, 2);
  assert.equal(result.truncated, false);
  const rows = relationDirectoryRows("publisher", result.items, result.entities);
  assert.equal(rows[0].direction, "incoming");
  assert.equal(rows[0].entity?.title, "棘アリ [通常盤]");
  assert.equal(rows[0].type, "attribute:attachments[].store");
  assert.deepEqual(editableRelations(result.items).map((record) => [record.id, record.version, record.attributes.credit_role]), [["credit", 7, "発売元"]]);
});

test("nested reference paths retain qualifiers and use current server labels", async () => {
  const result = await loadEntityRelationships("publisher", async () => ({ subject_id: "publisher", items: [link("store", { rule_code: "attribute:attachments[].store", field: "attachments[0].store" })], entities: {}, limit: 100, has_more: false }));
  assert.equal(result.items[0].field, "attachments[0].store");
  const rules: RelationshipRule[] = [{ code: "attribute:attachments[].store", class: "reference", source_kinds: ["release"], target_kinds: ["agent"], max_incoming: 0, max_outgoing: 0, ordered: true, read_only: true, enabled: true, names: { "zh-CN": "店铺", "en-US": "Store" }, reverse_names: { "zh-CN": "店铺", "en-US": "Store" } }];
  assert.equal(getRelationName(null, result.items[0].type, false, "zh-CN", rules), "店铺");
  assert.equal(getRelationName(null, result.items[0].type, false, "en-US", rules), "Store");
});

test("missing relation versions and failed later pages never become editable partial results", async () => {
  await assert.rejects(loadEntityRelationships("publisher", async () => ({ subject_id: "publisher", items: [link("credit", { class: "semantic", rule_code: "relation:credit_for" })], entities: {}, limit: 100, has_more: false })), /catalog.links.version/);
  await assert.rejects(loadEntityRelationships("publisher", async (offset) => {
    if (offset) throw new Error("page unavailable");
    return { subject_id: "publisher", items: [link("reference")], entities: {}, limit: 100, has_more: true };
  }), /page unavailable/);
});

test("bounded preview read stops at maxItems and marks truncated when more pages remain", async () => {
  const offsets: number[] = [];
  const result = await loadEntityRelationships("publisher", async (offset) => {
    offsets.push(offset);
    return { subject_id: "publisher", items: [link("ref-" + offset)], entities: {}, limit: 100, has_more: true };
  }, 300);
  assert.deepEqual(offsets, [0, 100, 200]);
  assert.equal(result.items.length, 3);
  assert.equal(result.truncated, true);
});

function releasePreview(truncated: boolean) {
  return loadEntityRelationships("release", async () => ({
    subject_id: "release", limit: 2, has_more: truncated,
    items: [link("store"), link("previous", { rule_code: "relation:published_by", class: "semantic", version: 1 })],
    entities: { publisher: { ...emptyEntity("agent"), id: "publisher", title: "A" } },
  }), 2);
}

test("truncated releases replace preview responsibilities from all filtered pages, retaining joint and scoped facts", async () => {
  const preview = await releasePreview(true);
  const offsets: number[] = [];
  const current = await completeReleaseResponsibilities(preview, undefined, async (path) => {
    const url = new URL(path, "https://example.org");
    assert.equal(url.pathname, "/catalog/entities/release/links");
    assert.equal(url.searchParams.get("classes"), "semantic");
    assert.equal(url.searchParams.get("direction"), "outgoing");
    assert.equal(url.searchParams.get("rule_codes"), "relation:published_by,relation:operated_by");
    const offset = Number(url.searchParams.get("offset"));
    offsets.push(offset);
    const published = { rule_code: "relation:published_by", class: "semantic", version: 1 };
    return {
      subject_id: "release", limit: 2, has_more: offset === 0,
      items: offset === 0 ? [
        link("a-jp", { ...published, attributes: { region: "JP", credit_role: "発売元" } }),
        link("a-us", { ...published, attributes: { region: "US", valid_from: "2019", valid_to: "2021" } }),
      ] : [
        link("b", { ...published, target_id: "partner" }),
        link("op", { ...published, rule_code: "relation:operated_by", attributes: { platform: "PC", channel: "digital" } }),
      ],
      entities: { partner: { ...emptyEntity("agent"), id: "partner", title: "B" } },
    };
  });
  assert.deepEqual(offsets, [0, 2]);
  assert.equal(current.truncated, true); // 其他关系仍为预览。
  assert.deepEqual(current.items.map((r) => r.id), ["store", "a-jp", "a-us", "b", "op"]);
  const pubs = releaseAgentFacts("published_by", null, current, "ja-JP", [], true);
  assert.deepEqual(pubs.map((f) => [f.title, f.region]), [["A", "JP"], ["A", "US"], ["B", ""]]);
  assert.equal(pubs[0].credit_role, "発売元");
  assert.equal(pubs[1].editHref, "/catalog/release?edit=1&section=relations&relation=a-us");
  assert.equal(responsibilityInterval(pubs[1], "now", "ended"), "[2019..2021)");
  const [op] = releaseAgentFacts("operated_by", null, current, "ja-JP", [], false);
  assert.equal(op.editHref, undefined);
  assert.equal(op.platform, "PC");
  assert.equal(op.channel, "digital");
});

test("historical agent facts never fall back to today's links or expose edit actions", async () => {
  const current = await releasePreview(false);
  assert.equal(await completeReleaseResponsibilities(current, undefined, async () => {
    throw new Error("a complete preview must not be fetched again");
  }), current);
  const prior = { relation_id: "old", source_origin: "relation" as const, agent_id: "publisher", title: "Old A", begin_date: "2001" };
  const snapshot = { publishers: [], operators: [prior] };
  assert.deepEqual(releaseAgentFacts("published_by", snapshot, current, "en-US", [], true), []);
  const [op] = releaseAgentFacts("operated_by", snapshot, current, "en-US", [], true);
  assert.equal(op.title, "Old A");
  assert.equal(op.editHref, undefined);
  assert.equal(responsibilityInterval(op, "now", "ended"), "[2001..now)");
  assert.equal(responsibilityInterval({ ...op, end_date: "2003" }, "now", "ended"), "[2001..2003]");
  assert.equal(responsibilityInterval({ ...op, ended: true }, "now", "ended"), "[2001..?)");
});

test("a later page failure leaves other preview links available without publishing partial responsibilities", async () => {
  const preview = await releasePreview(true);
  await assert.rejects(completeReleaseResponsibilities(preview, undefined, async (path) => {
    if (!path.endsWith("offset=0")) throw new Error("next page failed");
    return {
      subject_id: "release", limit: 1, has_more: true, entities: {},
      items: [link("partial", { class: "semantic", rule_code: "relation:published_by", version: 1 })],
    };
  }), /next page failed/);
  assert.deepEqual(withoutReleaseResponsibilities(preview).items.map((item) => item.id), ["store"]);
});

test("the historical role list shows disputed facts, roles and scope in Chinese and English", () => {
  const base = { source_origin: "relation" as const, agent_id: "publisher", title: "A", platform: "PC", channel: "digital" };
  for (const [initialLocale, region, platform, channel, disputed] of [
    ["zh-CN", "地区", "平台", "渠道", "时间争议"],
    ["en-US", "Region", "Platform", "Channel", "Disputed"],
  ]) {
    const html = renderToStaticMarkup(createElement(I18nProvider, {
      initialLocale, children: createElement(ReleaseAgentFacts, {
        defs: null, state: "disputed", facts: [
          { ...base, relation_id: "a", region: "JP", credit_role: "発売元" },
          { ...base, relation_id: "b", region: "US", valid_from: "2015", end_date: "2018" },
        ],
      }),
    }));
    assert.equal(html.match(/href="\/catalog\/publisher"/g)?.length, 2);
    for (const part of [region + " JP", region + " US", platform + " PC", channel + " digital", disputed, "発売元", "[2015..2018]"]) {
      assert.ok(html.includes(part), part);
    }
    assert.ok(!html.includes("edit=1"));
  }
});
