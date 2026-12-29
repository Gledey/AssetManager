import { useEffect, useState } from "react";
import type { ModalProps } from "../../core/extension";
import { Modal, ActionBar, DisclosureCard, EmptyState, ProgressPanel, StatusBanner } from "../../ui";
import { listTasks, undoTask, adoptProducts, stopAdoption, type Step, type Task } from "./api";

export function TaskCenter({ host, back }: ModalProps & { back?: () => void }) {
  const [pending,setPending]=useState(false);
  const { root, busy, run, refresh, closeModal: close } = host;
  const [tasks,setTasks]=useState<Task[]>();
  const [error,setError]=useState("");
  const [confirm,setConfirm]=useState("");
  const [step,setStep]=useState<Step>();
  const [stopping,setStopping]=useState(false);
  const [revision,reload]=useState(0);
  useEffect(()=>{
    let current=true;
    listTasks(root).then(data=>{if(current)setTasks(data);},
      e=>{if(current)setError(String(e));});
    return ()=>{current=false;};
  },[root,revision]);
  function execute(task:Task,undo=false) {
    run(async()=>{
      setConfirm(""); setError(""); setStopping(false);
      try {
        if(undo) await undoTask(root, task.id);
        else {
          setStep([0,0,""]);
          await adoptProducts(root, task.remaining, setStep, { resume: task.id });
        }
      } catch(e){setError(String(e));}
      finally {setStep(undefined); reload(v=>v+1); await refresh();}
    });
  }
  return <Modal title="批量任务中心" busy={busy} close={close} size="wide">
    <small className="block break-all">原地纳管 · {root}</small>
    <StatusBanner error>{error}</StatusBanner>
    {step ? <ProgressPanel value={step[0]} total={step[1]} label={step[1] ? "正在同步商品 #" + step[2] : "正在复核目录…"}>
      <ActionBar><button className="outline-btn" disabled={stopping} onClick={async () => {
        setStopping(true);
        try { await stopAdoption(); } catch (e) { setStopping(false); setError(String(e)); }
      }}>{stopping ? "将在当前商品完成后暂停" : "暂停并保存进度"}</button></ActionBar>
    </ProgressPanel> : <>
      <ActionBar>
        <button className="outline-btn" disabled={busy} onClick={back ?? host.openDiscover}>返回待处理中心</button>
        <button className={pending?"primary":"outline-btn"} aria-pressed={pending} disabled={busy}
          onClick={()=>{setPending(!pending);setConfirm("");}}>仅未完成或异常</button>
      </ActionBar>
      {!tasks && !error && <ProgressPanel label="正在读取任务…"/>}
      {tasks?.length === 0 && <EmptyState>暂无历史原地纳管任务。新发现的移动纳管不生成任务记录。</EmptyState>}
      {busy && <StatusBanner>正在处理，请稍候…</StatusBanner>}
      {pending && !!tasks?.length && tasks.every(t=>!t.remaining.length&&!t.errors.length) && <EmptyState>没有未完成或异常任务。</EmptyState>}
      {tasks?.filter(t=>!pending||t.remaining.length||t.errors.length).map(t => <section key={t.id} className="list-card">
        <ProgressPanel label={t.status + " · 已纳管目录"} value={t.done} total={t.total}>
          <small>{new Date(Number(t.id)).toLocaleString()}</small>
        </ProgressPanel>
        {!!t.errors.length && <DisclosureCard title={"查看 " + t.errors.length + " 条异常"}>
          <div className="whitespace-pre-wrap max-h-48 overflow-auto">{t.errors.join("\n")}</div>
        </DisclosureCard>}
        {!!t.remaining.length && <DisclosureCard title={"待处理 " + t.remaining.length + " 个目录"}>
          <div className="max-h-48 overflow-auto">{t.remaining.map(r =>
            <p key={r.path} className="list-row">#{r.id} · {r.path}</p>)}</div>
        </DisclosureCard>}
        {confirm === t.id ? <>
          <StatusBanner>将终止此任务并移除本次生成且未经修改的描述和封面。保留原素材，跳过有冲突的目录。</StatusBanner>
          <ActionBar>
            <button className="outline-btn" onClick={() => setConfirm("")}>取消</button>
            <button className="destructive" disabled={busy} onClick={() => execute(t, true)}>确认撤销</button>
          </ActionBar>
        </> : (!!t.remaining.length || !!t.done) && <ActionBar>
          {!!t.remaining.length && <button className="primary" disabled={busy} onClick={() => execute(t)}>继续同步剩余 {t.remaining.length} 项</button>}
          {!!t.done && <button className="outline-btn" disabled={busy} onClick={() => setConfirm(t.id)}>撤销纳管</button>}
        </ActionBar>}
      </section>)}
    </>}
  </Modal>;
}
