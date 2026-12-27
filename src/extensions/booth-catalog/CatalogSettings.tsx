import { useEffect, useState } from "react";
import { hasToken, saveToken } from "./api";
import { SettingsSection, ToggleRow, DisclosureCard, StatusBanner, ProgressPanel } from "../../ui";
import { hasExtension } from "virtual:modules";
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
  const [failure, setFailure] = useState(false);
  const [progress, setProgress] = useState<[number, number]>();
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
    loadCatalog().then(show).catch(() => { setFailure(true); setStatus("无法读取缓存"); }).finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    let current = true;
    setSaved(false);
    if (!url.endsWith("/manifest.json")) return;
    const timer=setTimeout(()=>hasToken(url).then(value => { if (current) setSaved(value); }).catch(() => {}),300);
    return () => { current = false; clearTimeout(timer); };
  }, [url]);
  async function update(forget: boolean) {
    setBusy(true);
    setFailure(false);
    setStatus("");
    try {
      if (forget) {
        await saveToken(url, "");
        setSaved(false);
        if (active===url) {localStorage.removeItem("booth-detail");setDemand(false);}
        if (resolver===url) {localStorage.removeItem("booth-resolver");setResolver("");}
        if (auto === url) { setAutomaticSource(""); setAuto(""); }
        setStatus("已移除 Token，保留本地缓存");
      } else {
        const data = await syncCatalog(url, false, token.trim(), (done,total,bytes) => {
          setProgress([done, total]);
          setStatus("已校验 "+done+" / "+total+" 层 · 新增 "+(bytes/1024).toFixed(1)+" KiB");
        });
        show(data);
        if (token.trim()) setSaved(true);
        if (auto && auto !== url) { setAutomaticSource(""); setAuto(""); }
        setStatus(Object.values(data.parts).some(rows => rows.length) ? "同步完成" : "服务器目录为空");
      }
      setToken("");
    } catch (e) { setFailure(true); setStatus(String(e)); }
    finally { setBusy(false); setProgress(undefined); }
  }
  return <SettingsSection title="BOOTH 商品数据库">
    <fieldset disabled={busy} className="grid gap-3 min-w-0">
      <small>{info}</small>
      <label className="field">目录地址<input value={source} placeholder={defaultSource}
        onChange={e => { setSource(e.target.value); setToken(""); setStatus(""); }} /></label>
      <label className="field">只读 Token<input type="password" autoComplete="off" value={token}
        placeholder={saved ? "已保存，留空沿用" : "公开目录可留空"} onChange={e => setToken(e.target.value)} /></label>
      <small>仅使用可信地址。Token 保存在 Windows 凭据管理器，素材路径留在本机。</small>
      <div className="settings-row">
        <button type="button" className="outline-btn" disabled={!url} onClick={() => update(false)}>{busy ? "请稍候…" : "同步数据库"}</button>
        {saved && <button type="button" className="text-link" onClick={() => update(true)}>移除 Token</button>}
      </div>
      <ToggleRow disabled={!active || active !== url} checked={!!auto && auto === url} onChange={enabled => {
        const next = enabled ? url : "";
        setAutomaticSource(next); setAuto(next);
      }}>每天自动检查更新<small className="block">同步后可启用，应用运行时生效</small></ToggleRow>
      {hasExtension("booth-picker") && supported && !!active && active === url &&
        <ToggleRow checked={resolver === url} disabled={!saved} onChange={enabled => {
          const next = enabled ? url : "";
          localStorage.setItem("booth-resolver", next); setResolver(next);
        }}>核验缺失商品编号<small className="block">仅发送数字编号，需保存 Token</small></ToggleRow>}
      {hasExtension("booth-adopt") && detail && !!active && active === url &&
        <ToggleRow checked={demand} disabled={!saved} onChange={enabled => {
          localStorage.setItem("booth-detail", enabled ? url : ""); setDemand(enabled);
        }}>按需补取商品详情<small className="block">纳管或继续任务时发送商品编号，失败时直连 BOOTH。封面始终从 BOOTH 下载。</small></ToggleRow>}
      {active && <DisclosureCard title="清空已缓存目录">
        <p>清除本地索引并停止自动更新与核验。保留已保存的凭据和资源。</p>
        <button type="button" className="outline-btn" onClick={async()=>{
          setFailure(false); setBusy(true);
          try { show(await clearCatalog());setAuto("");setToken("");setStatus("已清空目录"); }
          catch(e){setFailure(true);setStatus(String(e));}finally{setBusy(false);}
        }}>确认清空缓存</button></DisclosureCard>}
      {progress ? <ProgressPanel label={status} value={progress[0]} total={progress[1]}/> :
        <StatusBanner error={failure}>{status}</StatusBanner>}
    </fieldset>
  </SettingsSection>;
}
