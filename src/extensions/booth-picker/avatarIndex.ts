import type { Asset, Scan } from "../../core/api";
import type { Inventory } from "./api";
import { analyze, fit, roleList, states, type Fit, type Profile, type Role } from "./avatarFit.ts";

export type Filter = Fit | "compatible" | "all";
type Inspect = (root:string, path:string, signal:AbortSignal)=>Promise<Inventory>;
type StorageApi = Pick<Storage,"getItem"|"setItem">;
const listeners=new Set<()=>void>();
export function subscribe(listener:()=>void) {
  listeners.add(listener);
  return ()=>{ listeners.delete(listener); };
}
function notify() { listeners.forEach(fn=>fn()); }

export class AvatarIndex {
  role?:Role;
  filter:Filter="compatible";
  favorites=new Set<Role>();
  private overrides=new Map<string,Fit>();
  private profiles=new Map<string,Profile>();
  private batch?:AbortController;
  readonly complete=new Set<string>();
  readonly partial=new Set<string>();
  readonly errors=new Set<string>();
  warning="";
  private key:string;

  readonly scan:Scan;
  private storage:StorageApi;
  constructor(scan:Scan, storage:StorageApi) {
    this.scan=scan;
    this.storage=storage;
    this.key="avatar-fit:v1:"+scan.library_root;
    try {
      const data=JSON.parse(storage.getItem(this.key) || "{}");
      this.favorites=new Set(roleList.filter(role=>data.favorites?.includes(role)));
      for(const [key,value] of Object.entries(data.overrides??{})) {
        if(typeof value==="string" && Object.hasOwn(states,value)) this.overrides.set(key,value as Fit);
      }
    } catch { this.warning="读取本机角色设置失败"; }
  }

  private save(){
    try {
      this.storage.setItem(this.key,JSON.stringify({favorites:[...this.favorites],overrides:Object.fromEntries(this.overrides)}));
      this.warning="";
    } catch { this.warning="无法保存角色设置，本次修改只在当前窗口有效"; }
    notify();
  }

  select(role?:Role) {
    this.role=role;
    this.filter="compatible";
    notify();
  }
  change(filter:Filter) { this.filter=filter; notify(); }
  pin(role:Role) {
    if(!this.favorites.delete(role)) this.favorites.add(role);
    this.save();
  }

  private identity(a:Asset,role:Role) { return JSON.stringify([a.rel_path,a.url,role]); }
  manual(a:Asset,role:Role) { return this.overrides.get(this.identity(a,role)); }
  correct(a:Asset,role:Role,state?:Fit) {
    if(state) this.overrides.set(this.identity(a,role),state);
    else this.overrides.delete(this.identity(a,role));
    this.save();
  }

  profile(a:Asset) {
    let profile=this.profiles.get(a.rel_path);
    if(!profile) {
      profile=analyze(a,[]);
      this.profiles.set(a.rel_path,profile);
    }
    return profile;
  }
  state(a:Asset,role:Role) {
    return fit(this.profile(a),role,this.manual(a,role));
  }
  accepts(a:Asset) {
    if(!this.role || this.filter==="all") return true;
    const state=this.state(a,this.role);
    return this.filter==="compatible" ? state!=="unknown" && state!=="unsupported" : this.filter===state;
  }
  get running(){ return !!this.batch; }
  stop(){ this.batch?.abort(); }

  async read(a:Asset,inspect:Inspect,signal:AbortSignal,quiet=false) {
    const path=a.rel_path;
    try {
      const result=await inspect(this.scan.library_root,path,signal);
      if(signal.aborted) return;
      this.profiles.set(path,analyze(a,result.files));
      this.complete.add(path);
      this.errors.delete(path);
      if(result.partial) this.partial.add(path);
      else this.partial.delete(path);
    } catch {
      if(!signal.aborted) this.errors.add(path);
    }
    if(!quiet && !signal.aborted) notify();
  }

  async scanAll(inspect:Inspect) {
    if(this.running) return;
    const controller=new AbortController();
    this.batch=controller;
    notify();
    try {
      let last=Date.now();
      for(const a of this.scan.assets){
        if(controller.signal.aborted) break;
        if(this.complete.has(a.rel_path)) continue;
        await this.read(a,inspect,controller.signal,true);
        if(Date.now()-last>350) { last=Date.now(); notify(); }
      }
    } finally { this.batch=undefined; notify(); }
  }
}

const indexes=new WeakMap<Scan,AvatarIndex>();
export function avatarIndex(scan:Scan) {
  let index=indexes.get(scan);
  if(!index) {
    index=new AvatarIndex(scan,localStorage);
    indexes.set(scan,index);
  }
  return index;
}
