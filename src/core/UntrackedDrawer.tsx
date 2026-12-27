import { useState, type ReactNode } from "react";
import { File, Folder } from "lucide-react";
import { useCoreHost } from "./host";
import { registry } from "./registry";
import { matches } from "./extension";
import { ActionBar, DisclosureCard, EmptyState, Modal } from "../ui";
import { api, type Scan, type Run } from "./api";

interface Props {
  scan: Scan;
  report: (message:string) => void;
  close: () => void;
  create: (rel: string) => void;
  run: Run;
  refresh: () => Promise<void>;
  busy: boolean;
}

export interface WorkbenchProps extends Props {
  before: ReactNode;
  after: ReactNode;
  ignoreAll?: () => void;
  resolve: (rel: string, ignore?: boolean) => void;
}

function Discoveries({ items, render }: { items: string[]; render: (rel: string) => ReactNode }) {
  const [page, setPage] = useState(0);
  const current = Math.min(page, Math.max(0, Math.ceil(items.length / 40) - 1));
  return <>
    {items.length > 40 && <ActionBar>
      <button className="outline-btn" disabled={!current} onClick={() => setPage(current - 1)}>上一页</button>
      <small>{current + 1} / {Math.ceil(items.length / 40)}</small>
      <button className="outline-btn" disabled={(current + 1) * 40 >= items.length} onClick={() => setPage(current + 1)}>下一页</button>
    </ActionBar>}
    {items.slice(current * 40, current * 40 + 40).map(rel => <div className="list-card" key={rel}>{render(rel)}</div>)}
  </>;
}

export function UntrackedDrawer(props: Props) {
  const { scan, close, busy, run, create, refresh } = props;
  const resolve = (rel: string, ignore = false) => run(async () => {
    await (ignore ? api.ignoreMany([rel]) : api.confirm(rel));
    await refresh();
  });
  const dirs = scan.untracked_dirs.filter(d => d.is_dir).map(d => d.rel_path);
  const loose = scan.untracked_dirs.filter(d => !d.is_dir).map(d => d.rel_path);
  const missing = scan.missing_toml_dirs;
  const before = !!missing.length && <>
    <h3>资源缺少 _meta.toml · {missing.length}</h3>
    <Discoveries items={missing} render={rel => <>
      <strong>{rel}</strong>
      <ActionBar>
        <button className="primary" disabled={busy} onClick={() => create(rel)}>补建 _meta.toml</button>
        <button className="outline-btn" disabled={busy} onClick={() => resolve(rel)}>转为普通分类</button>
      </ActionBar>
    </>}/>
  </>;
  const files = !!loose.length && <Discoveries items={loose} render={rel => <>
    <strong className="flex gap-2"><File/>{rel}</strong>
    <ActionBar>
      <button className="outline-btn" disabled={busy} onClick={() => create(rel)}>纳管为资源</button>
      <button className="subtle" disabled={busy} onClick={() => resolve(rel, true)}>忽略</button>
    </ActionBar>
  </>}/>;
  const looseSection = <>
    {!!loose.length && (dirs.length || missing.length
      ? <DisclosureCard title={"散文件 · " + loose.length}>{files}</DisclosureCard>
      : <><h3>散文件 · {loose.length}</h3>{files}</>)}
  </>;
  const ignoreAll = scan.untracked_dirs.length ? () => run(async () => {
    await api.ignoreMany(scan.untracked_dirs.map(item => item.rel_path));
    await refresh();
  }) : undefined;
  const ctx = { ...props, host: useCoreHost(), before, after: null, resolve, ignoreAll };
  const Workbench = registry.discoveryWorkbenches.find(item => matches(item, ctx) && item.canHandle(scan))?.Component;
  if (Workbench) return <Workbench {...ctx} />;
  return <Modal title="新发现" close={close} busy={busy}>
    {before}
    {!!dirs.length && <><h3>未注册目录 · {dirs.length}</h3>
      <Discoveries items={dirs} render={rel => <>
        <strong className="flex gap-2"><Folder/>{rel}</strong>
        <ActionBar>
          <button className="primary" disabled={busy} onClick={() => create(rel)}>纳管为资源</button>
          <button className="outline-btn" disabled={busy} onClick={() => resolve(rel)}>确认为分类</button>
          <button className="subtle" disabled={busy} onClick={() => resolve(rel, true)}>忽略</button>
        </ActionBar>
      </>}/>
    </>}
    {looseSection}
    {ignoreAll && <footer><button type="button" className="subtle" disabled={busy} onClick={ignoreAll}>忽略全部未纳管项</button></footer>}
    {!missing.length && !scan.untracked_dirs.length && <EmptyState>当前库没有待处理项目。</EmptyState>}
  </Modal>;
}
