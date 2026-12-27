import { picker, batchImport } from "virtual:modules";
import { itemId } from "./itemId";
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FilePlus, FolderOpen, ImagePlus, Upload, X } from "lucide-react";
import { api, chooseCover, leaf, parent, type BoothPreview, type Fields } from "./api";
import { Modal, SegmentedControl } from "../ui";
import { FieldInputs, fields } from "./shared";
import { CategoryTreePicker } from "./CategoryTreePicker";
import { mergeSources } from "./useFileDrop";
import { useBoothPreview } from "./useBoothPreview";

interface Props {
  assets: import("./api").Asset[];
  libraryRoot: string;
  existing?: string;
  existingIsDir?: boolean;
  deleteSourceDefault: boolean;
  sources: string[];
  dragging: boolean;
  changeSources: (update: (current: string[]) => string[]) => void;
  paths: string[];
  initial: string;
  close: () => void;
  done: (category: string, selection: string, warning?: string) => Promise<void>;
}

const recommended = (preview: BoothPreview) => preview.existing_category ?? preview.suggested_category;

export function CreateAssetModal(props: Props) {
  if (!picker) return <CreateForm {...props} />;
  const { libraryRoot, existing, sources } = props;
  const name = leaf(existing ?? (sources.length === 1 ? sources[0] : ""));
  return <picker.AliasSession root={libraryRoot} name={name}>
    {alias => <CreateForm {...props} alias={alias} />}
  </picker.AliasSession>;
}

type Alias = React.ComponentProps<NonNullable<typeof picker>["AliasOptions"]>["alias"];
const modes = [...(picker ? [picker.mode] : []), "手填链接", "本地录入"].map(value => ({ value, label: value }));

function CreateForm({ assets, libraryRoot, existing, existingIsDir, deleteSourceDefault, paths, initial,
  sources, dragging, changeSources, close, done, alias }: Props & { alias?: Alias }) {
  const [batch, setBatch] = useState<string[] | undefined>(() =>
    batchImport && !existing && sources.length > 1 && sources.length <= 10000 ? sources : undefined);
  const [single,setSingle]=useState(false);
  const [probing, setProbing] = useState(false);
  const [mode, setMode] = useState(modes[0].value);
  const database = mode === picker?.mode;
  const booth = mode !== "本地录入";
  const [auto, setAuto] = useState(true);
  const autoSources = useRef<string[] | null>(null);
  const lookup = useBoothPreview();
  const { preview, state } = lookup;
  const loading = state.status === "loading";
  // undefined means automatic. Root ("") and explicitly cleared cover (null) are user choices.
  const [chosen, setChosen] = useState<string>();
  const [cover, setCover] = useState<string | null>();
  const [edits, setEdits] = useState<Partial<Fields>>({});
  const [versionSource, setVersionSource] = useState<string>();
  const [existingItems, setExistingItems] = useState<{name:string;rel_path:string;is_dir:boolean}[]>([]);
  const versionItems = existing ? existingItems : batch ? [] : sources.map(path => ({
    rel_path: path, name: leaf(path), is_dir: false,
  }));
  const [deleteSources, setDeleteSources] = useState(deleteSourceDefault);
  const [detecting, setDetecting] = useState(false);
  const [version, setVersion] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const suggestion = preview && recommended(preview);
  const target = chosen ?? (existing ? parent(existing) : suggestion ?? initial);
  const boothCover = cover === undefined && preview?.has_cover;
  const defaults = {
    name: preview?.name ?? (existing && (existingIsDir ? leaf(existing) : leaf(existing).replace(/\.[^.]+$/, "") || leaf(existing))),
    version, author: preview?.author, url: preview?.url ?? lookup.url,
    published_at: preview?.published_at, is_adult: preview?.is_adult,
    tags: preview?.tags,
    ...edits,
  };

  useEffect(() => {
    let current = true;
    setVersion("");
    if (sources.length || existing) {
      setDetecting(true);
      api.version(versionSource ? [versionSource] : sources, versionSource ? undefined : existing).then(v => { if (current) setVersion(v); })
        .catch(e => { if (current) setError("无法预填版本号，可手动填写。" + String(e)); })
        .finally(() => { if (current) setDetecting(false); });
    } else setDetecting(false);
    return () => { current = false; };
  }, [sources, existing, versionSource]);

  useEffect(() => {
    let current = true;
    if (existing && existingIsDir) api.unregisteredItems(existing).then(items => { if (current) setExistingItems(items); })
      .catch(e => { if (current) setError(String(e)); });
    return () => { current = false; };
  }, [existing, existingIsDir]);

  function chooseVersion(path?: string) {
    setVersionSource(path);
    setEdits(previous => {
      const next = { ...previous };
      delete next.version;
      return next;
    });
  }

  async function attempt(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const add = (directory: boolean) => attempt(async () => {
    const selected = await open({ directory, multiple: true, title: directory ? "导入文件夹" : "导入文件" });
    if (selected) changeSources(current => mergeSources(current, selected));
  });

  useEffect(() => {
    setError("");
    if (autoSources.current && autoSources.current!==sources) {
      autoSources.current=null;
      lookup.change("");
    }
    let active = true;
    setProbing(false);
    if (batchImport && database && !single && !lookup.url && !existing && sources.length) {
      setProbing(true);
      batchImport.detectBatch(sources)
        .then(paths => { if (active && paths.length > 1) setBatch(paths); })
        .catch(e => { if (active) setError(String(e)); })
        .finally(() => { if (active) setProbing(false); });
    }
    return () => { active = false; };
  }, [sources, existing, database, single, lookup.url]);

  const conflict = booth && preview && picker?.duplicateTarget(assets,preview.item_id,target);
  const ready = !conflict && (database ? !!preview : booth ? !!itemId(lookup.url) : !loading && !detecting);
  function submit(form: HTMLFormElement) {
    if (!ready) return;
    const input = booth ? undefined : {
      ...fields(form), category_rel_path: target, sources, cover_path: cover ?? undefined,
      booth_item_id: boothCover ? preview.item_id : undefined,
    };
    if (input && preview && edits.tags === undefined) input.tags = preview.tags;
    attempt(async () => {
      const options = { existing_rel_path: existing, existing_is_dir: existingIsDir, delete_sources: !existing && deleteSources };
      let result;
      if (input) {
        result = await api.create({ ...input, ...options });
      } else {
        const item = await lookup.load();
        const category = chosen ?? (existing ? parent(existing) : recommended(item));
        if (picker?.duplicateTarget(assets,item.item_id,category)) throw Error(picker.conflictMessage);
        result = await api.booth(item.item_id, sources, category, versionSource, options);
        alias?.confirm(item.item_id);
      }
      const { rel_path: rel, source_delete_failures: failures } = result;
      await done(parent(rel), rel, failures.length ? "以下源文件未能移入回收站：" + failures.join("；") : undefined);
    });
  }

  const failure = error || (booth && state.status === "error" ? state.message : "");
  const summary = preview && [preview.name, preview.author, preview.tags.length ? preview.tags.length + " 个标签" : ""]
    .filter(Boolean).join(" · ");
  if (batchImport && batch && alias) return <batchImport.BatchImport libraryRoot={libraryRoot} paths={batch} root={sources.length === 1 ? sources[0] : undefined} assets={assets} learned={alias.learned} category={chosen}
    back={() => { setSingle(true); setBatch(undefined); setAuto(false); }} done={done} />;
  return <Modal title={existing ? "原地纳管资源" : booth ? "Booth 导入" : "新建资源"} close={close} busy={busy}>
    <form onSubmit={e => { e.preventDefault(); submit(e.currentTarget); }}>
      <fieldset data-source-form={existing ? undefined : ""} disabled={busy} className="space-y-4">
        {existing && <p className="note break-all">待纳管{existingIsDir ? "文件夹" : "散文件"}：{existing}</p>}
        <SegmentedControl label="导入方式" options={modes} value={mode} onChange={value => {
          if (value === mode) return;
          if (value === picker?.mode && !itemId(lookup.url)) lookup.change("");
          setMode(value);
          setError("");
        }} />
        {picker && database && lookup.url && <div className="field">
          <strong className="break-all">{summary || (loading ? "正在读取商品…" : "无法读取商品")} · #{itemId(lookup.url)}</strong>
          <button className="text-link" type="button" onClick={() => {
            setAuto(false); lookup.change(""); setError("");
          }}>重新选择</button>
        </div>}
        {mode === "手填链接" && <label className="field">Booth 商品链接
          <input autoFocus value={lookup.url} onChange={e => { setError(""); autoSources.current=null; lookup.change(e.target.value); }}
            onBlur={lookup.blur} placeholder="https://booth.pm/zh-cn/items/…" />
          <small className="preview-line" aria-live="polite" title={summary}>
            {loading ? "正在读取 Booth 商品…" : summary || "离开输入框后自动匹配商品与分类"}
          </small>
        </label>}
        {conflict && <p role="alert" className="import-error">{picker?.conflictMessage}</p>}
        {batchImport && probing && <small role="status">正在检查文件夹结构…</small>}
        {picker && alias && database && !probing && <picker.BoothSuggestions auto={auto} assets={assets} sources={sources} existing={existing} url={lookup.url}
          learned={alias.learned} select={(url, automatic) => {
            autoSources.current=automatic?sources:null;
            setError("");
            lookup.change(url);
            void lookup.load(url).catch(() => { /* preview error is visible in the form */ });
          }} />}
        {picker && booth && alias && <picker.AliasOptions alias={alias} preview={!!preview} />}
        <fieldset disabled={booth} hidden={booth}>
          {loading && <p className="muted mb-3" role="status">正在同步 Booth 信息…</p>}
          <FieldInputs asset={defaults} edit={patch => setEdits(previous => ({ ...previous, ...patch }))} />
        </fieldset>
        <div>
          {!booth && <button className="outline-btn" type="button" onClick={() => attempt(async () => {
            const file = await chooseCover();
            if (file) setCover(file);
          })}><ImagePlus />选择封面</button>}
          {!booth && (cover || boothCover) && <button type="button" title="清除封面" className="item mt-2" onClick={() => setCover(null)}>
            <span className="truncate">封面 · {cover ? leaf(cover) : "Booth 默认首图"}</span><X />
          </button>}
          {!existing && <div className={"source-zone" + (dragging && !busy ? " receiving" : "") + (booth ? "" : " mt-3")}>
            <Upload aria-hidden="true" />
            <p>将文件或文件夹拖放到此处</p>
            <small>支持多个文件与文件夹混拖</small>
            <div className="flex items-center gap-5 mt-2">
              <button className="text-link" type="button" onClick={() => add(false)}><FilePlus />浏览文件</button>
              <button className="text-link" type="button" onClick={() => add(true)}><FolderOpen />浏览文件夹</button>
            </div>
          </div>}
          {batchImport && !existing && database && <batchImport.BatchControls sources={sources} open={setBatch} attempt={attempt}/>}
          {!existing && <label className="delete-sources"><input type="checkbox" checked={deleteSources}
            onChange={e => setDeleteSources(e.target.checked)} />导入后删除源资源（移入回收站）</label>}
          <div className="max-h-36 overflow-auto">
            {versionItems.map(({rel_path: path, name, is_dir}) => <div key={path} className="source-row" data-selected={path === versionSource}>
              <button type="button" title={"用此项识别版本：" + path} className="item min-w-0"
                aria-pressed={path === versionSource} onClick={() => chooseVersion(path)}>
                {is_dir && <FolderOpen />}
                <span className="truncate">{name}</span>
                {path === versionSource && <small className="tag ml-auto">版本源</small>}
              </button>
              {!existing && <button type="button" title={"取消导入 " + path} className="icon shrink-0" onClick={e => {
                e.stopPropagation();
                if (path === versionSource) chooseVersion();
                changeSources(current => current.filter(s => s !== path));
              }}><X /></button>}
            </div>)}
          </div>
          {(sources.length > 0 || existing) && <small className="block mt-2">本地版本 · {detecting ? "识别中…" : version || "未识别"}
            {!versionSource && versionItems.length > 0 && "　点击名称指定版本源"}
          </small>}
        </div>
        <div className="field">目标分类
          <CategoryTreePicker paths={paths} value={target} change={setChosen} loading={loading} />
          {suggestion && target !== suggestion &&
            <button type="button" className="text-link" onClick={() => setChosen(suggestion)}>
              Booth 推荐：{suggestion}（点击切换）
            </button>}
        </div>
      </fieldset>
      {failure && <p role="alert" className="import-error">{failure}</p>}
      <footer>
        <button type="button" disabled={busy} className="outline-btn" onClick={close}>取消</button>
        <button className="primary" disabled={busy || !ready}>
          {busy ? "处理中…" : existing ? "写入并纳管" : booth ? "导入" : "创建资源"}
        </button>
      </footer>
    </form>
  </Modal>;
}
