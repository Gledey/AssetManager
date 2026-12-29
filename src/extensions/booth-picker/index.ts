import { VersionButton, VersionCenter, VersionDetail } from "./VersionCenter";
import { defineExtension } from "../../core/extension";
import { submitBooth } from "../../core/importMethods";
import { itemId } from "../../core/itemId";
import { FeedbackSettings } from "./Feedback";
import { AliasSession, Suggestions } from "./AliasSession";

export default defineExtension({
  id: "booth-picker",
  toolbarActions:[{id:"versions:check",Component:VersionButton,when:({host})=>!!host.scan}],
  modals:[{id:"versions:center",Component:VersionCenter}],
  detailSections:[{id:"versions:detail",placement:"top",Component:VersionDetail,
    when:({host,asset,editing})=>!!host.scan && !editing && !!itemId(asset.url)}],
  settingsSections: [{ id: "feedback", title: "本机识别", order: 50, Component: FeedbackSettings }],
  importMethods: [{
    id: "booth-picker", order: 10, label: "数据库识别", supportsAdopt: true,
    title: "Booth 导入", submitLabel: "导入", Component: Suggestions, previewErrors: true,
    ready: ctx => !!ctx.lookup.preview, submit: submitBooth,
    onSelect: ctx => { if (!itemId(ctx.lookup.url)) ctx.changeUrl(""); },
  }],
  importEnhancers: [{
    // Keep the session mounted across method switches, including a detour through manual input.
    id: "aliases",
    Component: AliasSession,
  }],
});
