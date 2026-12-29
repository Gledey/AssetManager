import { Channel, invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import type { Report } from "./model";

export type Progress=["inventory"|"hash"|"verify"|"archive",number,number];
export async function scanDisk(root:string,deep:boolean,signal:AbortSignal,onProgress:(p:Progress)=>void) {
  const requestId=crypto.randomUUID();
  const progress=new Channel<Progress>();
  const cancel=()=>void emit("cancel-disk-analysis",requestId).catch(()=>{});
  progress.onmessage=p=>signal.aborted ? cancel() : onProgress(p);
  signal.addEventListener("abort",cancel,{once:true});
  try {
    return await invoke<Report>("analyze_disk",{root,deep,requestId,progress});
  } finally { signal.removeEventListener("abort",cancel); }
}
