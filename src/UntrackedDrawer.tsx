import { api, type Scan, type Run } from "./api";
import { File, Folder } from "lucide-react";
import { Modal } from "./shared";

interface Props {
  scan: Scan;
  close: () => void;
  create: (rel: string) => void;
  run: Run;
  refresh: () => Promise<void>;
  busy: boolean;
}
export function UntrackedDrawer({scan, close, create, run, refresh, busy}: Props) {
  const resolve = (rel: string, ignore = false) => run(async () => {
    await (ignore ? api.ignoreMany([rel]) : api.confirm(rel));
    await refresh();
  });
  return <Modal title="新发现" close={close} busy={busy}>
    {scan.missing_toml_dirs.length > 0 && <h3>资源缺少 _meta.toml</h3>}
    {scan.missing_toml_dirs.map(rel => <div key={rel} className="discovery">
      <p>{rel}</p>
      <div>
        <button className="primary" onClick={() => create(rel)}>补建 _meta.toml</button>
        <button className="outline-btn" onClick={() => resolve(rel)}>转为普通分类</button>
      </div>
    </div>)}
    {scan.untracked_dirs.length > 0 && <div className="flex items-center justify-between gap-3">
      <h3>未纳管的文件与文件夹 · {scan.untracked_dirs.length}</h3>
      <button className="subtle" disabled={busy} onClick={() => run(async () => {
        await api.ignoreMany(scan.untracked_dirs.map(item => item.rel_path));
        await refresh();
      })}>忽略全部</button>
    </div>}
    {scan.untracked_dirs.map(({rel_path: rel, is_dir, has_direct_files: files}) => <div key={rel} className="discovery">
      <p className="flex items-start gap-2">{is_dir ? <Folder /> : <File />}<span>{rel}</span></p>
      <small>{is_dir ? (files ? "文件夹含直接文件，建议纳管为资源" : "顶层无文件，建议确认为分类") : "未纳管的散文件，可移动到新资源文件夹"}</small>
      <div>
        <button className={is_dir && !files ? "outline-btn" : "primary"} disabled={busy} onClick={() => create(rel)}>纳管为资源</button>
        {is_dir && <button className="outline-btn" disabled={busy} onClick={() => resolve(rel)}>确认为分类</button>}
        <button className="subtle" disabled={busy} onClick={() => resolve(rel, true)}>忽略</button>
      </div>
    </div>)}
  </Modal>;
}
