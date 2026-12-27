import { Fragment, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { FilePlus, FolderOpen, Upload, X } from "lucide-react";
import { api, leaf, parent, type Fields, type ImportedMeta } from "./api";
import { Modal, SegmentedControl, StatusBanner } from "../ui";
import { CategoryTreePicker } from "./CategoryTreePicker";
import { mergeSources } from "./useFileDrop";
import { useBoothPreview } from "./useBoothPreview";
import { pickSingleMeta } from "./metaLinks";
import { useCoreHost } from "./host";
import { importMethods, matches, resolveDefaultMethod, type ImportContext, type ImportExtras } from "./extension";
import { registry, renderSlots, useSlotChanges } from "./registry";
import { itemId, conflictMessage, findDuplicateInCategory, findOtherDuplicates } from "./itemId";
import { mergeSummary } from "./merge";
import { builtins, conflictFor, submitBooth } from "./importMethods";

const defaultMethodKey = "defaultImportMethod";

interface Props {
  existing?: string;
  existingIsDir?: boolean;
  forceSingle: boolean;
  category?: string;
  sources: string[];
  dropHint?: string;
  changeSources: (update: (current: string[]) => string[]) => void;
  paths: string[];
  initial: string;
}

export function CreateAssetModal({ existing, existingIsDir, forceSingle, category, paths, initial,
  sources, dropHint, changeSources }: Props) {
  const host = useCoreHost();
  const methods = importMethods([...builtins, ...registry.importMethods], { host, sources, existing });
  const [savedDefault, setSavedDefault] = useState(() => {
    try { return localStorage.getItem(defaultMethodKey); }
    catch { return null; }
  });
  const [mode, setMode] = useState(() => resolveDefaultMethod(methods, savedDefault).id);
  const method = resolveDefaultMethod(methods, mode);
  const isDefault = method.id === savedDefault;
  const [saveFailed, setSaveFailed] = useState(false);
  function saveDefault() {
    try {
      localStorage.setItem(defaultMethodKey, method.id);
      setSavedDefault(method.id);
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }
  const [probing, setProbing] = useState(false);
  const autoSources = useRef<string[] | null>(null);
  const [checked, setChecked] = useState<{ sources: string[]; metas: (ImportedMeta | null)[] }>();
  const manualUrl = useRef(false);
  const dismissedSources = useRef<string[] | null>(null);
  function recordUrlEdit(url: string) {
    manualUrl.current = !!url.trim();
    dismissedSources.current = manualUrl.current ? null : sources;
  }
  const metaChecking = !existing && sources.length > 0 && checked?.sources !== sources;
  const metas = !existing && checked?.sources === sources ? checked.metas : [];
  const selectedMeta = pickSingleMeta(metas);
  const [versionSource, setVersionSource] = useState<string>();
  const preferred = versionSource ? metas[sources.indexOf(versionSource)] : undefined;
  const meta = preferred && selectedMeta && itemId(preferred.url) === selectedMeta.boothId
    ? preferred : selectedMeta?.meta;
  const lookup = useBoothPreview();
  const { preview, state } = lookup;
  const loading = state.status === "loading";
  // undefined means automatic. Root ("") and explicitly cleared cover (null) are user choices.
  const [chosen, setChosen] = useState(category);
  const [cover, setCover] = useState<string | null>();
  const [edits, setEdits] = useState<Partial<Fields>>({});
  const [existingItems, setExistingItems] = useState<{name:string;rel_path:string;is_dir:boolean}[]>([]);
  const versionItems = existing ? existingItems : sources.map(path => ({
    rel_path: path, name: leaf(path), is_dir: false,
  }));
  const [deleteSources, setDeleteSources] = useState(host.deleteSourceDefault);
  const [detecting, setDetecting] = useState(false);
  const [version, setVersion] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  useSlotChanges(registry.categoryResolvers);
  const suggestion = preview && host.suggestCategory(preview);
  const target = chosen ?? (existing ? parent(existing) : suggestion ?? initial);
  const defaults = {
    alias: meta?.alias, description: meta?.description,
    name: preview?.name ?? meta?.name ?? (existing && (existingIsDir ? leaf(existing) : leaf(existing).replace(/\.[^.]+$/, "") || leaf(existing))),
    version: version || meta?.version, author: preview?.author ?? meta?.author,
    url: preview?.url ?? (manualUrl.current || dismissedSources.current === sources ? lookup.url : lookup.url || meta?.url),
    published_at: preview?.published_at ?? meta?.published_at, is_adult: preview?.is_adult ?? meta?.is_adult,
    tags: preview?.tags ?? meta?.tags,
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
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { locked.current = false; setBusy(false); }
  }
  const add = (directory: boolean) => attempt(async () => {
    const selected = await host.pickFiles({ directory, multiple: true, title: directory ? "导入文件夹" : "导入文件" });
    if (selected.length) changeSources(current => mergeSources(current, selected));
  });

  const summary = preview && [preview.name, preview.author, preview.tags.length ? preview.tags.length + " 个标签" : ""]
    .filter(Boolean).join(" · ");
  const ctx: ImportContext = {
    host, method: method.id, sources, existing, existingIsDir, chosen, target, versionSource, deleteSources,
    detecting, forceSingle, probing: probing || metaChecking, lookup, summary, defaults, edits, cover, setCover, attempt,
    edit: patch => {
      if (patch.url !== undefined) {
        recordUrlEdit(patch.url);
        autoSources.current = null;
        if (!patch.url.trim()) lookup.change("");
      }
      setEdits(previous => {
        const next = { ...previous, ...patch };
        if (patch.url !== undefined && !patch.url.trim()) delete next.url;
        return next;
      });
    },
    changeUrl(url, automatic) {
      if (!automatic) {
        recordUrlEdit(url);
        setEdits(previous => {
          if (previous.url === undefined) return previous;
          const next = { ...previous };
          delete next.url;
          return next;
        });
      }
      autoSources.current = automatic ? sources : null;
      setError("");
      lookup.change(url);
    },
  };
  const applyMeta = useEffectEvent((records: (ImportedMeta | null)[]) => {
    setChecked({ sources, metas: records });
    const hit = pickSingleMeta(records);
    if (!hit?.boothId || manualUrl.current || dismissedSources.current === sources) return;
    ctx.changeUrl(hit.meta.url, true);
    void lookup.load(hit.meta.url, true).catch(() => {});
  });
  useEffect(() => {
    if (existing || !sources.length) return;
    let active = true;
    api.metaInfo(sources).then(records => {
      if (active) applyMeta(records);
    }, () => { if (active) applyMeta([]); });
    return () => { active = false; };
  }, [existing, sources]);

  const controls = registry.importSourceControls;
  const probe = controls.find(item => item.probe && matches(item, ctx))?.probe;
  const accept = useEffectEvent((paths: string[]) => probe?.accept(ctx, paths));
  useEffect(() => {
    setError("");
    if (autoSources.current && autoSources.current !== sources) {
      autoSources.current = null;
      lookup.change("");
    }
    let active = true;
    setProbing(false);
    if (!metaChecking && !(sources.length === 1 && meta) && probe && !forceSingle && !lookup.url && !existing && sources.length) {
      setProbing(true);
      probe.detect(sources)
        .then(paths => { if (active && paths.length > 1) accept(paths); })
        .catch(e => { if (active) setError(String(e)); })
        .finally(() => { if (active) setProbing(false); });
    }
    return () => { active = false; };
  }, [sources, existing, method.id, probe, forceSingle, lookup.url, metaChecking, meta]);

  const enhancements = registry.importEnhancers.filter(item => matches(item, ctx));
  function render(extras: ImportExtras[]): ReactNode {
    const next = enhancements[extras.length];
    if (next) return <next.Component key={next.id} {...ctx}>
      {extra => render([...extras, extra])}
    </next.Component>;
    const assets = host.scan?.assets ?? [];
    const product = method.submit === submitBooth ? preview : undefined;
    const same = product && findDuplicateInCategory(assets, product.item_id, target);
    const mergeTarget = !existing && same;
    const others = product && !same ? findOtherDuplicates(assets, product.item_id, target) : [];
    const conflict = existing && same ? conflictMessage : preview && conflictFor(extras, preview, target);
    const ready = !metaChecking && !conflict && (!mergeTarget || sources.length > 0) && method.ready(ctx);
    const failure = error || (method.previewErrors && state.status === "error" ? state.message : "");
    function submit(form: HTMLFormElement) {
      if (!ready) return;
      void attempt(async () => {
        const result = await method.submit(ctx, form, extras);
        if (!result) return;
        const { rel_path: rel, source_delete_failures: failures } = result;
        const notices: string[] = [];
        if ("skipped" in result && result.skipped.length) {
          notices.push(mergeSummary(result) + "。跳过的来源已保留。");
        }
        if (failures.length) notices.push("以下源文件未能移入回收站：" + failures.join("；"));
        await host.finishImport(parent(rel), rel, notices.join("\n") || undefined);
      });
    }
    return <Modal title={existing ? "原地纳管资源" : method.title} close={host.closeModal} busy={busy}>
      <form className="min-w-0" onSubmit={e => { e.preventDefault(); submit(e.currentTarget); }}>
        <fieldset data-source-form={existing ? undefined : ""} disabled={busy} className="min-w-0 space-y-4">
          {existing && <p className="note break-all">待纳管{existingIsDir ? "文件夹" : "散文件"}：{existing}</p>}
          {methods.length >= 2 && <div className="-mt-1 mb-2 [&>.theme-modes]:mt-0">
            <SegmentedControl label="导入方式" options={methods.map(({ id, label }) => ({ value: id, label }))}
              value={method.id} onChange={value => {
                if (value === method.id) return;
                methods.find(item => item.id === value)?.onSelect?.(ctx);
                setMode(value);
                setSaveFailed(false);
                setError("");
              }} />
            <div className="mt-1 flex justify-end items-center gap-2 leading-4">
              {saveFailed && <small role="alert">无法保存默认方式，仍可继续导入。</small>}
              <button type="button" disabled={busy || isDefault} onClick={saveDefault}
                className={isDefault ? "muted text-[11px] cursor-default" : "text-[11px] text-[var(--green)] enabled:hover:underline"}>
                {isDefault ? "已设默认" : "设为默认"}
              </button>
            </div>
          </div>}
          <method.Component {...ctx} />
          {meta && <small className="block muted">{mergeTarget
            ? "已读取 _meta.toml，合并时保留目标资料和封面。"
            : "已读取 _meta.toml，新建时继承备注、入库时间与描述。"}</small>}
          {conflict ? <p role="alert" className="import-error">{conflict}</p> : mergeTarget ?
            <StatusBanner>目标分类已有该商品（{mergeTarget.rel_path}），本次导入将合并文件到此资源。
              {!sources.length && "请添加要合并的文件。"}如需独立保存，可更换分类或切到本地录入改名。</StatusBanner>
            : others.length > 0 && <StatusBanner>其他分类已有该商品：{others.map(a => a.rel_path).join("、")}</StatusBanner>}
          {probing && probe && <small role="status">{probe.hint}</small>}
          {extras.map((extra, i) => <Fragment key={enhancements[i].id}>{extra.controls}</Fragment>)}
          <div>
            {!existing && <div className={"source-zone" + (dropHint !== undefined && !busy ? " receiving" : "")}>
              <Upload aria-hidden="true" />
              <p>{dropHint || "将文件或文件夹拖放到此处"}</p>
              <small>支持多个文件与文件夹混拖</small>
              <div className="flex items-center gap-5 mt-2">
                <button className="text-link" type="button" onClick={() => add(false)}><FilePlus />浏览文件</button>
                <button className="text-link" type="button" onClick={() => add(true)}><FolderOpen />浏览文件夹</button>
              </div>
            </div>}
            {!existing && renderSlots(controls, ctx)}
            {!existing && <label className="delete-sources"><input type="checkbox" checked={deleteSources}
              onChange={e => setDeleteSources(e.target.checked)} />导入后删除源资源（移入回收站）</label>}
            <div className="min-w-0 max-h-36 overflow-auto">
              {versionItems.map(({rel_path: path, name, is_dir}) => <div key={path} className="source-row min-w-0" data-selected={path === versionSource}>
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
          <div className="field">
            <div className="flex items-center justify-between min-w-0 gap-3">
              <span className="shrink-0">目标分类</span>
              {suggestion && target !== suggestion &&
                <button type="button" className="muted min-w-0 max-w-2/3 text-[11px] hover:underline"
                  title={"切换到推荐分类：" + suggestion} onClick={() => setChosen(suggestion)}>
                  <span className="truncate">推荐：{suggestion}</span>
                </button>}
            </div>
            <CategoryTreePicker paths={paths} value={target} change={setChosen} loading={loading} />
          </div>
        </fieldset>
        {failure && failure !== conflict && <p role="alert" className="import-error">{failure}</p>}
        <footer>
          <button type="button" disabled={busy} className="outline-btn" onClick={host.closeModal}>取消</button>
          <button className="primary" disabled={busy || !ready}>
            {busy ? "处理中…" : existing ? "写入并纳管" : mergeTarget ? "合并到已有资源" : method.submitLabel}
          </button>
        </footer>
      </form>
    </Modal>;
  }
  return render([]);
}
