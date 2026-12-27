import type { ReactNode } from "react";
import { useBoothAlias } from "./useBoothAlias";

type Alias = ReturnType<typeof useBoothAlias>;

export function AliasSession({ root, name, children }: {
  root: string; name: string; children: (alias: Alias) => ReactNode;
}) {
  const alias = useBoothAlias(root, name);
  return children(alias);
}

export function AliasOptions({ alias, preview }: { alias: Alias; preview: boolean }) {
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
