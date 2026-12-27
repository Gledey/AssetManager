import { useState } from "react";
import { File, Folder } from "lucide-react";
import { ActionBar, Modal, SegmentedControl, StatusBanner } from "../ui";
import type { ConflictAction } from "./api";
import { chooseConflict, mergeDecisions, type Decisions, type MergePlan, type ResolveConflicts } from "./merge";

type Prompt = { plans: MergePlan[]; finish: (value: Decisions | null) => void };

export function useMergeConflicts() {
  const [prompt, setPrompt] = useState<Prompt>();
  const resolveMergeConflicts: ResolveConflicts = async plans => {
    if (!plans.some(plan => plan.conflicts.length)) return mergeDecisions(plans, "rename");
    return new Promise(resolve => setPrompt({ plans, finish(value) {
      setPrompt(undefined);
      resolve(value);
    } }));
  };
  return { resolveMergeConflicts, dialog: prompt && <MergeConflictModal {...prompt} /> };
}

const options = [
  { value: "overwrite", label: "覆盖" },
  { value: "skip", label: "跳过" },
  { value: "rename", label: "保留两者" },
] as const;

export function MergeConflictModal({ plans, finish }: Prompt) {
  const [decisions, setDecisions] = useState(() => mergeDecisions(plans, "rename"));
  const applyAll = (action: ConflictAction) => setDecisions(mergeDecisions(plans, action));
  const choices = [...decisions.values()].flatMap(group => Object.values(group));
  const count = (action: ConflictAction) => choices.filter(value => value === action).length;
  const cancel = () => finish(null);
  return <Modal size="wide" title={"处理同名文件和文件夹 · " + choices.length + " 项"} close={cancel}>
    <StatusBanner>覆盖会先将旧文件或整个旧文件夹移入回收站。跳过不会复制或删除对应来源。保留两者会重命名新项。</StatusBanner>
    <ActionBar>
      <button type="button" className="danger" onClick={() => applyAll("overwrite")}>全部覆盖（旧项移入回收站）</button>
      <button type="button" className="outline-btn" onClick={() => applyAll("skip")}>全部跳过</button>
      <button type="button" className="outline-btn" onClick={() => applyAll("rename")}>全部重命名为 (1)</button>
    </ActionBar>
    <div className="mt-3 max-h-[42vh] overflow-auto pr-1">
      {plans.map(({ asset_rel_path: path, conflicts }) => conflicts.length > 0 &&
        <section key={path} className="list-card">
          <h3 className="break-all">合并至 {path}</h3>
          {conflicts.map(c => {
            const Icon = c.incoming_is_dir ? Folder : File;
            const value = decisions.get(path)![c.source];
            return <div className="list-row" key={c.source}>
              <div className="min-w-0">
                <strong className="flex items-start gap-2"><Icon />{c.name}</strong>
                <small className="block break-all">{c.incoming_is_dir ? "文件夹" : "文件"} · {c.source}</small>
                <div>{c.existing_stamp == null ? "同批已有" : "目标已有"}{c.existing_is_dir ? "文件夹" : "文件"} · {c.existing_name}</div>
                <div>保留两者 → {c.suggested_name}</div>
              </div>
              <div className="w-56 shrink-0">
                <SegmentedControl<ConflictAction> label={c.source} options={options} value={value}
                  onChange={action => setDecisions(old => chooseConflict(old, path, c, action))} />
              </div>
            </div>;
          })}
        </section>)}
    </div>
    <footer className="items-center">
      <span className="mr-auto text-sm" role="status">覆盖 {count("overwrite")} · 跳过 {count("skip")} · 保留两者 {count("rename")}</span>
      <button type="button" className="outline-btn" onClick={cancel}>取消</button>
      <button type="button" className="primary" onClick={() => finish(decisions)}>确认合并</button>
    </footer>
  </Modal>;
}
