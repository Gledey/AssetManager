import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { clearCatalog, demandEnabled, resolverSource, automaticSource, loadCatalog, setAutomaticSource, syncCatalog } from "./catalogStore";

const defaultSource = "https://example.org/catalog/manifest.json";

export function CatalogSettings() {
  const [source, setSource] = useState("");
  const [supported,setSupported]=useState(false);
  const [detail,setDetail]=useState(false);
  const [demand,setDemand]=useState(false);
  const [resolver,setResolver]=useState("");
  const [token, setToken] = useState("");
  const [saved, setSaved] = useState(false);
  const [active, setActive] = useState("");
  const [auto, setAuto] = useState(automaticSource);
  const [status, setStatus] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(true);
  const url = source.trim();
  function show(data: Awaited<ReturnType<typeof loadCatalog>>) {
    setActive(data.source);
    setSource(data.source);
    setSupported(!!data.transfer?.resolve);
    setDetail(!!data.transfer?.detail); setDemand(demandEnabled(data));
    setResolver(resolverSource(data));
    const count = Object.values(data.parts).flat().length;
    const t = data.transfer;
    const summary = t ? " · v" + t.version + " · 下载 " + t.downloaded + " 层（" +
      (t.bytes / 1024).toFixed(1) + " KiB） · 复用 " + t.reused + " 层" : "";
    setInfo("已缓存 " + count + " 件" + summary + (data.checked ? " · " + new Date(data.checked).toLocaleString() : ""));
  }
  useEffect(() => {
    loadCatalog().then(show).catch(() => setStatus("无法读取缓存")).finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    let current = true;
    setSaved(false);
    if (!url.endsWith("/manifest.json")) return;
    const timer=setTimeout(()=>invoke<boolean>("catalog_has_token", { url }).then(value => { if (current) setSaved(value); }).catch(() => {}),300);
    return () => { current = false; clearTimeout(timer); };
  }, [url]);
  async function update(forget: boolean) {
    setBusy(true);
    setStatus("");
    try {
      if (forget) {
        await invoke("save_catalog_token", { url, token: "" });
        setSaved(false);
        if (active===url) {localStorage.removeItem("booth-detail");setDemand(false);}
        if (resolver===url) {localStorage.removeItem("booth-resolver");setResolver("");}
        if (auto === url) { setAutomaticSource(""); setAuto(""); }
        setStatus("已移除 Token，保留本地缓存");
      } else {
        const data = await syncCatalog(url, false, token.trim(), (done,total,bytes)=>
          setStatus("已校验 "+done+" / "+total+" 层 · 新增 "+(bytes/1024).toFixed(1)+" KiB"));
        show(data);
        if (token.trim()) setSaved(true);
        if (auto && auto !== url) { setAutomaticSource(""); setAuto(""); }
        setStatus(Object.values(data.parts).some(rows => rows.length) ? "同步完成" : "服务器目录为空");
      }
      setToken("");
    } catch (e) { setStatus(String(e)); }
    finally { setBusy(false); }
  }
  return <section className="part">
    <h3>BOOTH 商品数据库</h3>
    <fieldset disabled={busy} className="space-y-2">
      <small>{info}</small>
      <label className="field">目录地址<input value={source} placeholder={defaultSource}
        onChange={e => { setSource(e.target.value); setToken(""); setStatus(""); }} /></label>
      <label className="field">只读 Token<input type="password" autoComplete="off" value={token}
        placeholder={saved ? "已保存，留空沿用" : "公开目录可留空"} onChange={e => setToken(e.target.value)} /></label>
      <small>仅填写可信地址。同步成功后 Token 保存到 Windows 凭据管理器。素材路径留在本机。</small>
      <div className="settings-row">
        <button type="button" className="outline-btn" disabled={!url} onClick={() => update(false)}>{busy ? "请稍候…" : "同步数据库"}</button>
        {saved && <button type="button" className="text-link" onClick={() => update(true)}>移除 Token</button>}
      </div>
      <label className="delete-sources"><input type="checkbox" disabled={!active || active !== url}
        checked={!!auto && auto === url} onChange={e => {
          const next = e.target.checked ? url : "";
          setAutomaticSource(next); setAuto(next);
        }} />每天自动检查更新（同步后可启用，应用运行时生效）</label>
      {supported && !!active && active===url && <label className="delete-sources">
        <input type="checkbox" checked={resolver===url} disabled={!saved} onChange={e=>{
          const next=e.target.checked?url:"";
          localStorage.setItem("booth-resolver",next);setResolver(next);
        }}/>允许向此目录核验缺失商品编号（仅发送数字编号，需已保存 Token）
      </label>}
      {detail && !!active && active===url && <label className="delete-sources">
        <input type="checkbox" checked={demand} disabled={!saved} onChange={e=>{
          localStorage.setItem("booth-detail",e.target.checked?url:"");setDemand(e.target.checked);
        }}/>原地纳管或继续任务时允许向此目录发送商品编号以补取详情，失败时直连 BOOTH。封面始终从 BOOTH 下载。
      </label>}
      {active && <details><summary>清空已缓存目录</summary>
        <p>清除本地索引并停止自动更新与核验。保留已保存的凭据和资源。</p>
        <button type="button" className="outline-btn" onClick={async()=>{
          setBusy(true);
          try { show(await clearCatalog());setAuto("");setToken("");setStatus("已清空目录"); }
          catch(e){setStatus(String(e));}finally{setBusy(false);}
        }}>确认清空缓存</button></details>}
      <small role="status" className="break-all">{status}</small>
    </fieldset>
  </section>;
}
