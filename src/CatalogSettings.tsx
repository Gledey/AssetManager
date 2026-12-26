import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { automaticSource, loadCatalog, setAutomaticSource, syncCatalog } from "./catalogStore";

const defaultSource = "https://moliyue.xyz/assetmanager/catalog/manifest.json";

export function CatalogSettings() {
  const [source, setSource] = useState(defaultSource);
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
    setSource(data.source || defaultSource);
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
    invoke<boolean>("catalog_has_token", { url }).then(value => { if (current) setSaved(value); }).catch(() => {});
    return () => { current = false; };
  }, [url]);
  async function update(forget: boolean) {
    setBusy(true);
    setStatus("");
    try {
      if (forget) {
        await invoke("save_catalog_token", { url, token: "" });
        setSaved(false);
        if (auto === url) { setAutomaticSource(""); setAuto(""); }
        setStatus("已移除 Token，保留本地缓存");
      } else {
        const data = await syncCatalog(url, false, token.trim());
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
      <small role="status" className="break-all">{status}</small>
    </fieldset>
  </section>;
}
