import type { ImportContext } from "../../core/extension";
import { useState } from "react";
import { splitFolder } from "./api";

export async function detectBatch(sources: string[]) {
  if (sources.length > 10000) throw Error("每批最多 10000 项，请选择更小范围");
  if (sources.length !== 1) return sources;
  try { return await splitFolder(sources[0], 3, true); }
  catch (e) {
    if (String(e).includes("普通文件夹")) return [];
    throw e;
  }
}

export function openBatch({ host, sources, chosen }: ImportContext, paths: string[]) {
  host.openModal("booth-batch:import", {
    paths, sources, root: sources.length === 1 ? sources[0] : undefined, category: chosen,
  });
}

export function BatchControls(ctx: ImportContext) {
  const { sources, attempt } = ctx;
  const open = (paths: string[]) => openBatch(ctx, paths);
  const [depth, setDepth] = useState(1);
  if (!sources.length) return null;
  return <>
    {sources.length === 1 && <label className="field mt-2">下载总目录拆分深度
      <select className="scan-depth" value={depth} onChange={e => setDepth(Number(e.target.value))}>
        {[1,2,3,4,5].map(n => <option key={n} value={n}>{n === 1 ? "只拆第一层" : "最多 " + n + " 层"}</option>)}
      </select>
      {depth > 1 && <small>遇到模型、贴图目录或 README 时会提前停止。请在预览中核对拆分结果。</small>}
    </label>}
    <button className="outline-btn mt-2" type="button" onClick={() => attempt(async () => {
      if (sources.length > 10000) throw Error("请每批选择不超过 10000 项");
      open(sources.length === 1 ? await splitFolder(sources[0], depth) : sources);
    })}>{sources.length === 1 ? "预览文件夹拆分与识别" : "分别识别这 " + sources.length + " 项"}</button>
  </>;
}
