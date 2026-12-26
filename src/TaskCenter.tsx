import { useEffect, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { Run } from "./api";
import { demandEnabled, loadCatalog } from "./catalogStore";
import { Modal } from "./shared";

interface Task {
  id:string; total:number; done:number; status:string; errors:string[];
  remaining:{path:string;id:string}[];
}
interface Props { root:string; busy:boolean; run:Run; refresh:()=>Promise<void>; close:()=>void }
type Step = [number,number,string];

export function TaskCenter({root,busy,run,refresh,close}:Props) {
  const [tasks,setTasks]=useState<Task[]>();
  const [error,setError]=useState("");
  const [confirm,setConfirm]=useState("");
  const [step,setStep]=useState<Step>();
  const [stopping,setStopping]=useState(false);
  const [revision,reload]=useState(0);
  useEffect(()=>{
    let current=true;
    invoke<Task[]>("list_tasks",{root}).then(data=>{if(current)setTasks(data);},
      e=>{if(current)setError(String(e));});
    return ()=>{current=false;};
  },[root,revision]);
  function execute(task:Task,undo=false) {
    run(async()=>{
      setConfirm(""); setError(""); setStopping(false);
      try {
        if(undo) await invoke("undo_task",{root,id:task.id});
        else {
          setStep([0,0,""]);
          const progress=new Channel<Step>();
          progress.onmessage=setStep;
          const saved=await loadCatalog().catch(()=>null);
          const ids=new Set(task.remaining.map(r=>r.id));
          const details=Object.fromEntries(Object.values(saved?.parts??{}).flat()
            .filter(p=>ids.has(p.id)&&p.detail).map(p=>[p.id,p.detail]));
          await invoke("adopt_products",{root,rows:[],resume:task.id,demand:demandEnabled(saved),progress,details,source:saved?.source??""});
        }
      } catch(e){setError(String(e));}
      finally {setStep(undefined); reload(v=>v+1); await refresh();}
    });
  }
  return <Modal title="批量任务中心" busy={busy} close={close}>
    <p>原地纳管 · {root}</p>
    {error && <p role="alert" className="break-all">{error}</p>}
    {step ? <section>
      <p>{step[1] ? "正在同步商品 "+step[0]+" / "+step[1]+" · #"+step[2] : "正在复核目录…"}</p>
      <progress className="w-full" max={step[1]||1} value={step[0]}/>
      <button className="outline-btn" disabled={stopping} onClick={async()=>{
        setStopping(true);
        try {await invoke("stop_adoption");} catch(e){setStopping(false);setError(String(e));}
      }}>{stopping?"将在当前商品完成后暂停":"暂停"}</button>
    </section> : <>
      {!tasks && !error && <p>加载中…</p>}
      {tasks?.length===0 && <p>暂无任务。从「新发现」确认原地批量纳管后，进度会自动保存在这里。</p>}
      {busy && <p>正在处理，请稍候…</p>}
      {tasks?.map(t=><section key={t.id} className="border-b py-3 space-y-2">
        <strong>{t.status} · 已纳管 {t.done} / {t.total} 个目录</strong>
        <p>{new Date(Number(t.id)).toLocaleString()}</p>
        <progress className="w-full" max={t.total} value={t.done}/>
        {!!t.errors.length && <details><summary>查看 {t.errors.length} 条异常</summary>
          <pre className="whitespace-pre-wrap break-all">{t.errors.join("\n")}</pre></details>}
        {!!t.remaining.length && <details><summary>待处理 {t.remaining.length} 个目录</summary>
          {t.remaining.map(r=><p key={r.path} className="break-all">#{r.id} · {r.path}</p>)}</details>}
        {confirm===t.id ? <>
          <p>将终止此任务并移除本次生成且未经修改的描述和封面。保留原素材，跳过有冲突的目录。</p>
          <button className="destructive" disabled={busy} onClick={()=>execute(t,true)}>确认撤销</button>
          <button className="outline-btn" onClick={()=>setConfirm("")}>取消</button>
        </> : <div className="flex gap-2">
          {!!t.remaining.length && <button className="primary" disabled={busy} onClick={()=>execute(t)}>继续同步剩余 {t.remaining.length} 项</button>}
          {!!t.done && <button className="outline-btn" disabled={busy} onClick={()=>setConfirm(t.id)}>撤销纳管</button>}
        </div>}
      </section>)}
    </>}
  </Modal>;
}
