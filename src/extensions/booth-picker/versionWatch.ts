import type { PurchaseHistory } from "../../core/purchaseHistory";
import type { Asset, Detail, Scan } from "../../core/api";
import { assess, localVersions, products, releaseNotes, type Local, type Notes, type ReleasePage, type Status } from "./versions.ts";

type Snapshot={at:number; notes?:Notes; error?:string; ignored?:string};
type Result={status:Status; reason:string; latest?:Notes["history"][number]; hidden:boolean};
type StorageApi=Pick<Storage,"getItem"|"setItem">;
type Inspect=(path:string)=>Promise<Detail>;
type Load=(id:string)=>Promise<ReleasePage>;
const day=24*60*60*1000;

export class Watch {
  readonly groups:Map<string,Asset[]>;
  readonly cache=new Map<string,Snapshot>();
  readonly locals=new Map<string,Local>();
  private inspect:Inspect;
  private load:Load;
  private delay:number;
  private storage:StorageApi;
  private prefix:string;
  private control?:AbortController;
  private listeners=new Set<()=>void>();
  private revision=0;
  private nextCheck=0;
  checkingPurchases=false;
  daily=false;
  done=0;
  total=0;
  message="";
  warning="";

  constructor(scan:Scan,storage:StorageApi,inspect:Inspect,load:Load,delay=2500){
    this.groups=products(scan.assets);
    this.inspect=inspect;
    this.load=load;
    this.delay=delay;
    this.storage=storage;
    this.prefix="release:v1:"+JSON.stringify(scan.library_root)+":";
    try {
      this.daily=storage.getItem(this.prefix+"daily")==="1";
      this.nextCheck=Number(storage.getItem(this.prefix+"next"))||0;
      for(const id of this.groups.keys()){
        const raw=storage.getItem(this.prefix+id);
        if(!raw)continue;
        const s=JSON.parse(raw);
        if(Number.isFinite(s.at) && (!s.notes || (Array.isArray(s.notes.history)
          && s.notes.history.every((r:Notes["history"][number])=>typeof r?.version==="string"
            && typeof r.text==="string" && typeof r.source==="string" && typeof r.clear==="boolean")
          && typeof s.notes.dateOnly==="string")))this.cache.set(id,s);
      }
    }catch{this.warning="未能完整读取上次检查结果，请重新检查";}
  }
  get running(){return !!this.control;}
  subscribe=(fn:()=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn)};};
  private notify(){for(const fn of this.listeners)fn();}
  private write(key:string,value:string){
    try {this.storage.setItem(this.prefix+key,value);return true;}
    catch {this.warning="本机存储不可用，部分检查结果只在本次会话有效";return false;}
  }
  private save(id:string,s:Snapshot){
    this.cache.set(id,s);
    this.write(id,JSON.stringify(s));
  }
  result(id:string):Result {
    const snapshot=this.cache.get(id),local=this.locals.get(id);
    if(!snapshot)return {status:"pending",reason:"尚未联网检查",hidden:false};
    if(snapshot.error)return {status:"failed",reason:snapshot.error,hidden:false};
    if(!local || !snapshot.notes)return {status:"pending",reason:"正在核对本地文件",hidden:false};
    const result=assess(local,snapshot.notes);
    return {...result,hidden:(result.status==="new" || result.status==="possible") && !!result.latest && result.latest.version===snapshot.ignored};
  }
  ignore(id:string){
    const last=this.cache.get(id),current=this.result(id);
    if(!last || !current.latest)return;
    this.save(id,{...last,ignored:current.hidden?undefined:current.latest.version});
    this.notify();
  }
  setDaily(on:boolean){
    if(this.write("daily",on?"1":"0"))this.daily=on;
    this.notify();
  }
  async checkDue(now=Date.now()){
    if(!this.daily || this.running || now<this.nextCheck || !this.groups.size)return;
    const ids=[...this.groups.keys()].filter(id=>now-(this.cache.get(id)?.at??0)>=day);
    if(ids.length)await this.run(ids);
  }
  dispose(){
    this.revision++;
    this.cancel();
  }
  cancel(){
    this.control?.abort();
  }
  private async local(id:string){
    const rows:Detail[]=[];
    for(const a of this.groups.get(id)??[]){
      const row=await this.inspect(a.rel_path);
      if(row.rel_path!==a.rel_path || !products([row]).has(id))throw Error("本地商品发生变化，请刷新资源库");
      rows.push(row);
    }
    return localVersions(rows);
  }
  async reconcile(){
    if(this.running)return;
    const token=++this.revision;
    for(const [id,snapshot] of this.cache){
      if(!snapshot.notes || snapshot.error)continue;
      try{
        const local=await this.local(id);
        if(this.revision!==token)return;
        if(this.cache.get(id)===snapshot)this.locals.set(id,local);
      }catch{
        if(this.revision!==token)return;
        if(this.cache.get(id)===snapshot)this.cache.set(id,{...snapshot,error:"读取本地记录失败，请刷新后重试"});
      }
    }
    this.notify();
  }
  async run(ids=[...this.groups.keys()], history?:PurchaseHistory){
    if(this.running)return;
    const generation=history?.generation;
    const queue=[...new Set(ids)].filter(id=>history ? history.has(id) : this.groups.has(id));
    if(!queue.length)return;
    const control=new AbortController();
    this.control=control;
    this.checkingPurchases=!!history;
    const signal=control.signal;
    const stopped=()=>{
      if(history?.generation!==generation)control.abort();
      return signal.aborted;
    };
    this.total=queue.length;
    this.done=0;
    this.message="";
    this.notify();
    let failed=0;
    try{
      for(const id of queue){
        if(stopped())break;
        const managed=this.groups.has(id);
        const ignored=()=>this.cache.get(id)?.ignored;
        try{
          const local=managed ? await this.local(id) : undefined;
          if(stopped())break;
          const page=await this.load(id);
          if(stopped())break;
          const notes=releaseNotes(page);
          if(local){
            this.locals.set(id,local);
            this.save(id,{notes,at:Date.now(),ignored:ignored()});
          } else {
            const latest=notes.history[0];
            history?.record(id,latest?.version??"",!!latest?.clear);
          }
          failed=0;
        }catch(e){
          if(stopped())break;
          const error=String(e);
          if(managed)this.save(id,{error,at:Date.now(),ignored:ignored()});
          else history?.record(id,"",false,true);
          if(/HTTP (401|403|429|503)/.test(error) || ++failed>=3){
            this.done++;
            this.message="访问受限或多次失败，已停止。请稍后再检查。";
            break;
          }
        }
        this.done++;
        this.notify();
        if(this.done<queue.length && this.delay>0)await new Promise<void>(resolve=>{
          const finish=()=>{clearTimeout(timer);signal.removeEventListener("abort",finish);resolve();};
          const timer=setTimeout(finish,this.delay);
          signal.addEventListener("abort",finish,{once:true});
        });
      }
    }finally{
      if((signal.aborted && !history) || this.message){
        this.nextCheck=Date.now()+day;
        this.write("next",String(this.nextCheck));
      }
      this.control=undefined;
      this.checkingPurchases=false;
      if(signal.aborted)this.message="已停止，已完成的结果保留在本机";
      this.notify();
    }
  }
}
