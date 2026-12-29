import { WardrobeBar, Details, Favorite, Organizer, Membership } from "./WardrobeBar";
import { subscribeWardrobe, wardrobe } from "./wardrobe";
import { RoleBar, FitBadge, FilePanel } from "./RoleBar";
import { avatarIndex, subscribe } from "./avatarIndex";
import { defineExtension } from "../../core/extension";
import { submitBooth } from "../../core/importMethods";
import { itemId } from "../../core/itemId";
import { FeedbackSettings } from "./Feedback";
import { AliasSession, Suggestions } from "./AliasSession";

export default defineExtension({
  id: "booth-picker",
  modals: [{id:"wardrobe", Component:Organizer}],
  assetContextMenu: [{id:"organize",label:"收藏夹与搭配",group:"extension",
    action:({host,asset})=>host.openModal("wardrobe",{asset})}],
  itemOpened: [{id:"last-used",record:({host,asset})=>{if(host.scan) wardrobe(host.scan).use(asset);}}],
  cardActions: [{id:"favorite",Component:Favorite}],
  gridFilters: [{id:"wardrobe",order:5,Component:WardrobeBar,subscribe:subscribeWardrobe,
    arrange:(host,items)=>{
      const scan=host.scan!;
      return wardrobe(scan).arrange(items,Date.now(),(a,r)=>avatarIndex(scan).state(a,r));
    }}, { id:"avatar-fit", Component: RoleBar, subscribe,
    accepts: ({host,asset}) => !host.scan || avatarIndex(host.scan).accepts(asset) }],
  cardBadges: [{id:"membership",Component:Membership}, { id:"avatar-status", Component: FitBadge }],
  detailSections: [{id:"organize",placement:"top",Component:Details,when:({editing})=>!editing}, { id:"avatar-files", placement:"files", Component: FilePanel }],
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
