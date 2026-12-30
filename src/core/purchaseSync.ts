import { PurchaseHistory } from "./purchaseHistory.ts";

export type Purchase = { id: string; title: string; shop: string };
export type LibraryRequest = {action:string; page?:number; items?:Purchase[]; missing?:number};
type Page = {state:"page"; page:number; items:Purchase[]; more:boolean; missing:number};
type Response = Page | {state:"login"|"waiting"|"blocked"|"unsupported"};
type Snapshot = {items:Purchase[]; saved:number; missing:number};
type Transport = <T>(request:LibraryRequest)=>Promise<T>;
type Phase = "idle"|"loading"|"login"|"running"|"paused"|"error"|"saving"|"review"|"done";
type Mode = "incremental"|"full";
const fingerprint = (row:Purchase)=>JSON.stringify([row.id,row.title,row.shop]);
const signature = (page:Page)=>JSON.stringify([page.items.map(fingerprint),page.missing,page.more]);
const wait = (ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

// One session per app. No network operations on mount, and closing the dialog doesn't stop a job.
export class PurchaseSync {
  readonly history = new PurchaseHistory();
  checking=false;
  async check(task:()=>Promise<void>){
    if(this.busy || this.phase!=="done" || !this.saved)return;
    this.checking=true;this.notify();
    try{await task()}finally{this.checking=false;this.notify()}
  }
  phase:Phase="idle";
  mode:Mode="full";
  pages=0;
  added=0;
  changed=0;
  missing=0;
  removed=0;
  early=false;
  path="";
  error="";
  session=false;
  private send:Transport;
  private delay:typeof wait;
  private last?:Snapshot;
  private previous = new Map<string,number>();
  private pending = new Map<string,Purchase>();
  private signatures = new Set<string>();
  private anchor="";
  private stable=0;
  private lastIndex=-1;
  private furthest=-1;
  private revision=0;
  private active?:AbortController;
  private listeners=new Set<()=>void>();
  private view?:Purchase[];
  constructor(send:Transport,delay=wait){this.send=send;this.delay=delay}
  subscribe=(fn:()=>void)=>{this.listeners.add(fn);return ()=>{this.listeners.delete(fn)}};
  version=()=>this.revision;
  private notify(){this.revision++;for(const f of this.listeners)f()}
  get busy(){return this.checking||!!this.active||this.phase==="saving"||this.phase==="loading"}
  get saved(){return this.last?.saved}
  get count(){return this.pending.size}
  get items(){
    if (!this.pages) return this.last?.items??[];
    if (!this.view) {
      this.view=[...this.pending.values()];
      if (this.mode==="incremental" && this.phase!=="review") {
        for(const row of this.last?.items??[])if(!this.pending.has(row.id))this.view.push(row);
      }
    }
    return this.view;
  }
  async load(){
    if(this.phase!=="idle")return;
    this.phase="loading";this.notify();
    try{
      const data=await this.send<{path:string;snapshot:Snapshot|null}>({action:"load"});
      this.path=data.path;this.last=data.snapshot??undefined;
      this.history.bind(this.path,this.last?.items??[]);
      this.missing=this.last?.missing??0;
      this.phase="done";
    }catch(e){this.error=String(e);this.phase="error"}
    this.notify();
  }
  private reset(){
    this.pending.clear();this.signatures.clear();this.previous.clear();
    this.anchor="";this.error="";this.early=false;this.view=undefined;
    this.pages=this.missing=this.changed=this.added=this.stable=this.removed=0;
    this.lastIndex=this.furthest=-1;
  }
  async start(mode:Mode){
    if(this.busy)return;
    this.reset();
    this.mode=this.last?mode:"full";
    this.last?.items.forEach((row,i)=>this.previous.set(row.id,i));
    await this.run(false);
  }
  pause(){this.active?.abort()}
  async resume(){
    if(this.busy||!["paused","error"].includes(this.phase))return;
    if(!this.pages)return this.start(this.mode);
    await this.run(true);
  }
  async disconnect(){
    if(this.busy)return;
    this.phase="loading";this.notify();
    try{await this.send({action:"close"});this.session=false;this.reset();this.missing=this.last?.missing??0;this.phase="done"}
    catch(e){this.phase="error";this.error=String(e)}
    this.notify();
  }
  async clear(){
    if(this.busy)return;
    await this.disconnect();
    if(this.phase==="error")return;
    this.phase="loading";this.notify();
    try{this.history.clear();await this.send({action:"clear"});this.last=undefined;this.reset();this.phase="done"}
    catch(e){this.phase="error";this.error=String(e)}
    this.notify();
  }
  private async poll(signal:AbortSignal,expected:number,login:boolean):Promise<Page>{
    let waiting=0;
    for(let i=0;i<600;i++){
      signal.throwIfAborted();
      const r=await this.send<Response>({action:"read"});
      signal.throwIfAborted();
      if(r.state==="page"&&r.page===expected)return r;
      if(r.state==="blocked")throw Error("BOOTH 限制访问，已停止。请稍后再试");
      if(r.state==="unsupported")throw Error("页面结构无法识别，已停止并保留上次快照");
      if(r.state==="login"){
        if(!login)throw Error("登录已失效，请重新打开登录窗口");
        await this.delay(1000);continue;
      }
      if(++waiting>36)throw Error("未读到预期页面，请确认已进入未筛选的 BOOTH 下载库");
      if(login && r.state==="page" && waiting===1)await this.send({action:"visit",page:expected});
      await this.delay(650);
    }
    throw Error("等待登录超时，请重试");
  }
  private ingest(page:Page){
    const sig=signature(page);
    if(this.signatures.has(sig) || !page.items.length)throw Error("遇到重复页或空页，已停止以保护上次快照");
    this.signatures.add(sig);this.anchor=sig;
    let aligned=page.missing===0;
    const count=this.pending.size;
    for(const row of page.items){
      const i=this.previous.get(row.id);
      const known=i===undefined?undefined:this.last?.items[i];
      const same=known && fingerprint(known)===fingerprint(row);
      if(!same || this.pending.has(row.id) || (this.lastIndex>=0&&i!==this.lastIndex+1))aligned=false;
      this.lastIndex=i??-1;
      if(this.pending.has(row.id))continue;
      if(i!==undefined)this.furthest=Math.max(this.furthest,i);
      this.pending.set(row.id,row);
      if(!known)this.added++;
      else if(!same)this.changed++;
    }
    if(count===this.pending.size)throw Error("分页没有新增记录，请重新同步");
    this.stable=aligned?this.stable+1:0;
    this.pages=page.page;this.missing+=page.missing;this.view=undefined;
    this.early=this.mode==="incremental" && page.more && this.stable>=2 &&
      // Reuse the tail only if the entire old prefix is accounted for.
      this.pending.size-this.added===this.furthest+1 && this.furthest===this.lastIndex &&
      this.lastIndex+1<this.previous.size && this.missing===0 && !this.last?.missing;
    this.notify();
  }
  private async run(resume:boolean){
    const controller=new AbortController();this.active=controller;
    const {signal}=controller;
    this.error="";this.phase="login";this.notify();
    try{
      const target=resume?this.pages:1;
      let hidden=false;
      if(this.session){
        const current=await this.send<Response>({action:"read"}).catch(()=>null);
        signal.throwIfAborted();
        if(current?.state==="page"){
          await this.send({action:"visit",page:target});
          hidden=true;
          await this.delay(500);
        }
      }
      if(!hidden){
        await this.send({action:"open"});this.session=true;
      }
      let first=await this.poll(signal,target,!hidden);
      signal.throwIfAborted();
      if(resume && signature(first)!==this.anchor)throw Error("暂停期间页内容发生变化，请从首页重新同步");
      await this.send({action:"hide"});
      this.phase="running";this.notify();
      for(;;){
        signal.throwIfAborted();
        if(!resume)this.ingest(first);
        resume=false;
        signal.throwIfAborted();
        if(this.early||!first.more)break;
        if(this.pages>=10000)throw Error("超过分页上限");
        await this.delay(2500);
        signal.throwIfAborted();
        await this.send({action:"visit",page:this.pages+1});
        await this.delay(500);
        first=await this.poll(signal,this.pages+1,false);
      }
      if(!this.early){
        this.removed=(this.last?.items??[]).filter(row=>!this.pending.has(row.id)).length;
        if(this.removed||this.missing){this.view=undefined;this.phase="review";return}
      }
      await this.save();
    }catch(e){
      this.phase=signal.aborted?"paused":"error";
      if(!signal.aborted)this.error=String(e);
    }finally{
      this.active=undefined;this.notify();
    }
  }
  async accept(){
    if(this.phase==="review"&&!this.busy){
      try{await this.save()}catch(e){this.phase="review";this.error=String(e)}
      this.notify();
    }
  }
  private async save(){
    this.phase="saving";this.notify();
    const items=this.early?this.items:[...this.pending.values()];
    const result=await this.send<{saved:number;path:string}>({action:"save",items,missing:this.missing});
    this.last={saved:result.saved,items,missing:this.missing};
    this.history.bind(result.path,items);
    this.path=result.path;this.phase="done";this.view=items;this.error="";
  }
}
