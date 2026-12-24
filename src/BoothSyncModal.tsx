import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { api, type Asset } from "./api";
import { Modal } from "./shared";

interface Props {
  total: number;
  items: Asset[];
  close: () => void;
  refresh: () => Promise<void>;
}

export function BoothSyncModal({ total, items, close, refresh }: Props) {
  const [step, setStep] = useState<"confirm" | "running" | "done">("confirm");
  const [index, setIndex] = useState(0);
  const [result, setResult] = useState({ updated: 0, unchanged: 0, failures: [] as string[] });
  const [refreshError, setRefreshError] = useState("");

  async function sync() {
    if (step !== "confirm") return;
    setStep("running");
    const counts = { updated: 0, unchanged: 0, failures: [] as string[] };
    for (const [i, item] of items.entries()) {
      if (i) await new Promise(resolve => window.setTimeout(resolve, 650));
      setIndex(i);
      try {
        const status = await api.syncBooth(item.rel_path);
        counts[status]++;
      } catch (error) {
        counts.failures.push(item.rel_path + " · " + String(error));
      }
    }
    setIndex(items.length);
    setResult(counts);
    try { await refresh(); }
    catch (error) { setRefreshError("视图刷新失败，请手动刷新。" + String(error)); }
    setStep("done");
  }

  return <Modal title="同步当前视图 Booth 信息" close={close} busy={step === "running"}>
    {step === "confirm" && <>
      <p>当前视图共 {total} 项资源，其中 <strong>{items.length} 项为 Booth 资源</strong>。</p>
      <p className="my-3">确认后将逐项联网同步最新名称、规范链接、作者、发布时间、R-18、标签及封面。Booth 有首图时将替换不同的本地封面。</p>
      <p className="note">保留本地版本、备注名、简介与分类。无变化的资源将跳过。</p>
      <footer>
        <button className="outline-btn" onClick={close}>取消</button>
        <button className="primary" onClick={sync}>确认同步</button>
      </footer>
    </>}
    {step === "running" && <div role="status">
      <p className="flex items-center gap-2"><RefreshCw className="animate-spin" />
        {index < items.length ? "正在同步 " + (index + 1) + " / " + items.length + "…" : "正在刷新视图…"}
      </p>
      <progress className="w-full my-3" max={items.length} value={index} />
      <p className="break-all muted">{items[index]?.name}</p>
    </div>}
    {step === "done" && <>
      <p role="status">更新 {result.updated} 项　无变化 {result.unchanged} 项　失败 {result.failures.length} 项</p>
      {result.failures.length > 0 && <section className="part">
        <h3>失败明细</h3>
        <ul className="max-h-64 overflow-auto break-all space-y-2 text-sm">
          {result.failures.map((failure, i) => <li key={i}>{failure}</li>)}
        </ul>
      </section>}
      {refreshError && <p className="import-error">{refreshError}</p>}
      <footer><button className="primary" onClick={close}>完成</button></footer>
    </>}
  </Modal>;
}
