import { useMemo, useState, useSyncExternalStore } from "react";
import { categories } from "../../core/api";
import type { HostProps } from "../../core/extension";
import { RuleScriptEditor, SettingsSection, ToggleRow } from "../../ui";
import { resolveCategory } from "./resolver";
import { store } from "./store";

export function Settings({ host }: HostProps) {
  const { enabled, script, presets, activeId } = useSyncExternalStore(store.subscribe, store.get);
  const paths = useMemo(() => host.scan ? categories(host.scan.tree) : [], [host.scan]);
  const [sample, setSample] = useState({ booth_category: "3D Clothing", name: "Luna Dress", author: "Luna",
    tags: "VRChat, Dress", url: "https://booth.pm/items/42", is_adult: false });
  return <SettingsSection title="自动分类识别">
    <ToggleRow checked={enabled} onChange={store.toggle}>导入 BOOTH 商品时推荐分类，优先保留手选位置</ToggleRow>
    <RuleScriptEditor label="分类匹配脚本" value={script} defaults={store.defaults} parse={store.parse} save={store.save}
      presets={presets} activeId={activeId} select={store.select} saveAs={store.saveAs} remove={store.remove}
      readFile={host.api.readScriptFile} notify={host.notify}
      help="每行写 条件 => 分类路径，首条命中生效。字段有 category、name、tag、author、url、adult。text 查标题与标签，all 再查作者。支持 =、~、/正则/iu、has [face tracking, cyber*, 水着] 及否定形式 !=、!~、!/正则/、!has [...]。用 && 连接条件，* 兜底。{category} 保留原分类，{category_no_3d} 去掉 3D 前缀。"
      preview={rules => <div className="rule-preview">
        <label className="field">试运行 · BOOTH 分类
          <input value={sample.booth_category} onChange={e => setSample({ ...sample, booth_category: e.target.value })} />
        </label>
        <details>
          <summary>试填商品名、作者、标签、链接和分级</summary>
          {(["name", "author", "tags", "url"] as const).map((key, i) =>
            <label key={key} className="field mb-2">{["商品名", "作者", "标签（逗号分隔）", "链接"][i]}
              <input value={sample[key]} onChange={e => setSample({ ...sample, [key]: e.target.value })} />
            </label>)}
          <ToggleRow checked={sample.is_adult} onChange={is_adult => setSample({ ...sample, is_adult })}>成人向</ToggleRow>
        </details>
        <output>推荐分类 · {resolveCategory({
          ...sample, tags: sample.tags.split(/[,，]/).map(s => s.trim()).filter(Boolean), item_id: "42",
          paths,
        }, rules) ?? "无匹配，保留当前分类"}</output>
      </div>} />
  </SettingsSection>;
}
