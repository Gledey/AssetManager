import test from "node:test";
import assert from "node:assert/strict";
import { assemble, settingsPages } from "../src/core/extension.ts";

const Component = () => null;

test("settings always include both core pages and append untitled sections to general", () => {
  const ctx = { host: {} };
  const core = settingsPages([], ctx, "appearance");
  assert.deepEqual(core.pages.map(p => p.title), ["常规与资源库", "外观与显示"]);
  assert.equal(core.active.id, "appearance");

  const { settingsSections } = assemble([{ id: "sample", settingsSections: [
    { id: "later", Component },
    { id: "first", title: "  ", order: 10, Component },
    { id: "hidden", when: () => false, Component },
  ] }]);
  const { pages } = settingsPages(settingsSections, ctx, "general");
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0].sections.map(s => s.id), ["first", "later"]);
});

test("titled settings follow order and a disappearing selection falls back to general", () => {
  const slots = [
    { id: "general", title: "工具", order: 70, Component },
    { id: "rules", title: "规则", order: 30, when: ({ host }) => host.enabled, Component },
    { id: "other", title: "其他", order: 70, Component },
  ];
  const open = settingsPages(slots, { host: { enabled: true } }, "section:rules");
  assert.deepEqual(open.pages.map(p => p.title), ["常规与资源库", "外观与显示", "规则", "工具", "其他"]);
  assert.deepEqual(open.active.sections, [slots[1]]);
  assert.equal(new Set(open.pages.map(p => p.id)).size, open.pages.length);
  const closed = settingsPages(slots, { host: { enabled: false } }, open.active.id);
  assert.deepEqual(closed.pages.map(p => p.title), ["常规与资源库", "外观与显示", "工具", "其他"]);
  assert.equal(closed.active, closed.pages[0]);
});
