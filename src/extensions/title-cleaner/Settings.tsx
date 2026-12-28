import { useState, useSyncExternalStore } from "react";
import type { HostProps } from "../../core/extension";
import { RuleScriptEditor, SettingsSection, ToggleRow } from "../../ui";
import { cleanCardTitle } from "./cleaner";
import { store } from "./store";

export function Settings({ host }: HostProps) {
  const { enabled, script, presets, activeId } = useSyncExternalStore(store.subscribe, store.get);
  const [sample, setSample] = useState("【NEW】メイド服 Luna Dress ✦ 50%OFF");
  return <SettingsSection title="卡片标题净化">
    <ToggleRow checked={enabled} onChange={store.toggle}>净化卡片上的原名，保留备注和文件名</ToggleRow>
    <RuleScriptEditor label="标题净化脚本" value={script} defaults={store.defaults} parse={store.parse} save={store.save}
      presets={presets} activeId={activeId} select={store.select} saveAs={store.saveAs} remove={store.remove}
      readFile={host.api.readScriptFile} notify={host.notify}
      help="每行用 drop 删除词。non-latin 过滤无拉丁字母的词，exact: 和 contains: 分别匹配整词与片段。支持 /正则/iu，加 bracket: 可匹配整个括号的内容。"
      preview={rules => <div className="rule-preview">
        <label className="field">试运行 · 原始标题
          <input value={sample} onChange={e => setSample(e.target.value)} />
        </label>
        <output>卡片显示 · {cleanCardTitle(sample, rules) || "—"}</output>
      </div>} />
  </SettingsSection>;
}
