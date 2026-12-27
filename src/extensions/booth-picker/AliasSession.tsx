import { createContext, useContext, useState } from "react";
import type { ImportContext, ImportExtras } from "../../core/extension";
import { leaf } from "../../core/api";
import { itemId } from "../../core/itemId";
import { duplicateTarget, conflictMessage } from "./boothProducts";
import { BoothSuggestions } from "./BoothSuggestions";
import { useBoothAlias } from "./useBoothAlias";

type Alias = ReturnType<typeof useBoothAlias>;

const Session = createContext<{ alias: Alias; auto: boolean; disableAuto: () => void } | null>(null);

export function AliasSession({ host, existing, sources, lookup, children, method, forceSingle }:
  ImportContext & { children: (extras: ImportExtras) => React.ReactNode }) {
  const name = leaf(existing ?? (sources.length === 1 ? sources[0] : ""));
  const alias = useBoothAlias(host.root, name);
  const [auto, setAuto] = useState(!forceSingle);
  const enabled = method === "booth-link" || method === "booth-picker";
  return <Session.Provider value={{ alias, auto, disableAuto: () => setAuto(false) }}>{children(enabled ? {
    controls: <AliasOptions alias={alias} preview={!!lookup.preview} />,
    validate: (item, category) => duplicateTarget(host.scan!.assets, item.item_id, category) ? conflictMessage : undefined,
    confirmed: item => alias.confirm(item.item_id),
  } : {})}</Session.Provider>;
}

export function Suggestions({ host, sources, existing, lookup, changeUrl, summary, probing }: ImportContext) {
  const { alias, auto, disableAuto } = useContext(Session)!;
  return <>
    {lookup.url && <div className="field">
      <strong className="break-all">{summary || (lookup.state.status === "loading" ? "正在读取商品…" : "无法读取商品")} · #{itemId(lookup.url)}</strong>
      <button className="text-link" type="button" onClick={() => { disableAuto(); changeUrl(""); }}>重新选择</button>
    </div>}
    {!probing && <BoothSuggestions auto={auto} assets={host.scan!.assets} sources={sources} existing={existing}
      url={lookup.url} learned={alias.learned} select={(url, automatic) => {
        changeUrl(url, automatic);
        void lookup.load(url).catch(() => { /* The shared form displays preview errors. */ });
      }} />}
  </>;
}

function AliasOptions({ alias, preview }: { alias: Alias; preview: boolean }) {
  return <>
    {alias.available && preview && <label className="delete-sources">
      <input type="checkbox" checked={alias.remember} onChange={e => alias.setRemember(e.target.checked)} />
      导入成功后在本机记住此素材名称{alias.previous && "（替换原关联）"}
    </label>}
    {alias.previous && <button className="text-link" type="button" onClick={alias.forget}>
      忘记此名称与 #{alias.previous} 的关联
    </button>}
  </>;
}
