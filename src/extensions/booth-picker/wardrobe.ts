import type { Asset, Scan } from "../../core/api";
import { itemId } from "../../core/itemId.ts";
import { roleList, states, type Fit, type Role } from "./avatarFit.ts";

export const slots = {
  base:"素体", hair:"发型", dress:"衣服", shoes:"鞋子", accessory:"饰品",
  makeup:"妆容与贴图", motion:"动作与表情", shader:"Shader 与依赖", other:"其他",
};
export type Slot = keyof typeof slots;
export const kinds = { folder:"收藏夹", smart:"智能分类", outfit:"搭配方案" };
export type Kind = keyof typeof kinds;
export type Rule = {
  keyword:string; author:string; shop:string; include:string; exclude:string; any:boolean;
  usage:"all"|"used"|"unused"; favorite:boolean; fit:"compatible"|"all"|Fit;
};
type Lookup=(asset:Asset,role:Role)=>Fit;
const normalize=(s:string)=>s.normalize("NFKC").trim().toLowerCase();
const tags=(s:string)=>normalize(s).split(/[,、\n]/).map(t=>t.trim()).filter(Boolean);
export function shopName(a:Asset) {
  if(!itemId(a.url)) return "";
  const hostname=new URL(a.url).hostname;
  return hostname==="booth.pm" ? "" : hostname;
}

function predicate(group:Group,lookup:Lookup,store:Wardrobe) {
  const {role,rule:r}=group;
  const words=normalize(r.keyword).split(/\s+/).filter(Boolean);
  const include=tags(r.include),exclude=tags(r.exclude);
  const author=normalize(r.author),shop=normalize(r.shop);
  return (a:Asset)=>{
    if(r.favorite && !store.starred(a)) return false;
    if(r.usage!=="all" && (r.usage==="used")!==!!store.lastUsed(a)) return false;
    if(author && normalize(a.author)!==author) return false;
    if(shop && shopName(a)!==shop) return false;
    if(role && r.fit!=="all") {
      const state=lookup(a,role);
      if(r.fit==="compatible" ? state==="unknown" || state==="unsupported" : state!==r.fit) return false;
    }
    const labels=new Set(a.tags.map(normalize));
    if(exclude.some(t=>labels.has(t))) return false;
    if(include.length && !(r.any ? include.some(t=>labels.has(t)) : include.every(t=>labels.has(t)))) return false;
    const haystack=normalize([a.name,a.alias,a.author,a.description,a.rel_path,a.url,...a.tags].join(" "));
    return words.every(w=>haystack.includes(w));
  };
}

type Ref = { key:string; name:string };
export type Group = {
  id:string; kind:Kind; name:string; members:(Ref & {slot:Slot})[];
  role:Role | ""; rule:Rule; note:string; image:string;
};
type Snapshot = { favorites:Ref[]; usage:Record<string,number>; groups:Group[] };
type StorageApi = Pick<Storage,"getItem"|"setItem">;

export function emptyGroup(kind:Kind,name=""):Group {
  return {id:crypto.randomUUID(), kind, name, members:[], role:"", note:"", image:"",
    rule:{keyword:"",author:"",shop:"",include:"",exclude:"",any:false,usage:"all",favorite:false,fit:"compatible"}};
}
export function identity(a:Asset) {
  const id=itemId(a.url);
  return id ? "booth:"+id : "path:"+a.rel_path;
}
const ref=(a:Asset):Ref=>({key:identity(a),name:a.alias || a.name || a.rel_path});

function valid(data:Snapshot) {
  const text=(v:unknown)=>typeof v==="string";
  const validRef=(r:Ref)=>r && text(r.key) && text(r.name);
  return Array.isArray(data.favorites) && data.favorites.every(validRef)
    && data.usage && typeof data.usage==="object" && !Array.isArray(data.usage)
    && Object.values(data.usage).every(Number.isFinite)
    && Array.isArray(data.groups) && data.groups.every(g=>g && text(g.id) && text(g.name)
      && Object.hasOwn(kinds,g.kind) && (!g.role || roleList.includes(g.role))
      && g.rule && [g.rule.keyword,g.rule.author,g.rule.shop,g.rule.include,g.rule.exclude].every(text)
      && ["all","used","unused"].includes(g.rule.usage) && typeof g.rule.any==="boolean"
      && typeof g.rule.favorite==="boolean" && (["compatible","all"].includes(g.rule.fit) || Object.hasOwn(states,g.rule.fit))
      && text(g.note) && text(g.image)
      && (!g.image || g.image.startsWith("data:image/jpeg;base64,"))
      && Array.isArray(g.members) && g.members.every(m=>validRef(m) && Object.hasOwn(slots,m.slot)));
}

const listeners=new Set<()=>void>();
export function subscribeWardrobe(fn:()=>void) {
  listeners.add(fn);
  return ()=>{listeners.delete(fn);};
}
function changed(){for(const fn of listeners) fn();}

export class Wardrobe {
  active="";
  warning="";
  private key:string;
  private storage:StorageApi;
  private raw:string|null=null;
  private locked=false;
  private stars=new Set<string>();
  private data:Snapshot={favorites:[],usage:{},groups:[]};

  constructor(root:string,storage:StorageApi) {
    this.key="wardrobe:v1:"+root;
    this.storage=storage;
    try {
      this.raw=storage.getItem(this.key) ?? null;
      if(this.raw!==null) {
        const value=JSON.parse(this.raw);
        if(!valid(value)) throw Error();
        this.data=value;
        this.stars=new Set(this.favorites.map(f=>f.key));
      }
    } catch {
      this.warning="无法读取本机收藏数据，已停止写入以保留原记录";
      this.locked=true;
    }
  }

  private commit(changes:Partial<Snapshot>) {
    if(this.locked) return false;
    const next={...this.data,...changes};
    try {
      if((this.storage.getItem(this.key) ?? null)!==this.raw) {
        this.warning="收藏数据已在其他窗口更改，请刷新资源库后重试";
        changed();
        return false;
      }
      const raw=JSON.stringify(next);
      this.storage.setItem(this.key,raw);
      this.data=next;
      if(changes.favorites) this.stars=new Set(this.favorites.map(f=>f.key));
      this.raw=raw;
      this.warning="";
    } catch {
      this.warning="本机存储空间不足或不可用，修改未保存。可尝试移除效果图。";
      changed();
      return false;
    }
    changed();
    return true;
  }

  get groups(){return this.data.groups;}
  get favorites(){return this.data.favorites;}
  group(id=this.active){return this.groups.find(g=>g.id===id);}
  select(id:string){this.active=id;changed();}
  save(group:Group) {
    const g={...group,name:group.name.trim()};
    if(!g.name) return false;
    const groups=this.group(g.id) ? this.groups.map(old=>old.id===g.id?g:old) : [...this.groups,g];
    return this.commit({groups});
  }
  remove(id:string) {
    if(!this.commit({groups:this.groups.filter(g=>g.id!==id)})) return false;
    if(this.active===id) this.select("");
    return true;
  }
  member(id:string,a:Asset){
    const key=identity(a);
    return this.group(id)?.members.find(m=>m.key===key);
  }
  assign(id:string,a:Asset,slot:Slot|null) {
    const g=this.group(id);
    if(!g || g.kind==="smart") return false;
    const members=g.members.filter(m=>m.key!==identity(a));
    if(slot) members.push({...ref(a),slot});
    return this.save({...g,members});
  }
  starred(a:Asset){return this.stars.has(identity(a));}
  favorite(a:Asset) {
    const key=identity(a);
    const favorites=this.stars.has(key) ? this.favorites.filter(f=>f.key!==key) : [...this.favorites,ref(a)];
    return this.commit({favorites});
  }
  lastUsed(a:Asset){return this.data.usage[identity(a)];}
  use(a:Asset,time:number|null=Date.now()) {
    const usage={...this.data.usage};
    if(time===null) delete usage[identity(a)];
    else usage[identity(a)]=time;
    return this.commit({usage});
  }

  // Apply virtual collections after the grid's category, safety, search and role filters.
  arrange(visible:Asset[],now=Date.now(),lookup:Lookup=()=>"unknown",active=this.active) {
    if(!active) return visible;
    const group=this.group(active);
    const match=group?.kind==="smart" ? predicate(group,lookup,this) : undefined;
    const members=new Set((group?.members ?? this.favorites).map(m=>m.key));
    const seen=new Set<string>();
    const items=visible.filter(a=>{
      const key=identity(a);
      if(seen.has(key)) return false;
      if(match) {
        if(!match(a)) return false;
      } else if(active==="used") {
        if(!this.lastUsed(a)) return false;
      } else if(active==="new") {
        const age=now-Date.parse(a.created_at);
        if(!(age>=0 && age<=30*86400000)) return false;
      } else if(!members.has(key)) return false;
      seen.add(key);
      return true;
    });
    if(group?.kind==="outfit") {
      const order=Object.keys(slots);
      const ranks=new Map(group.members.map(m=>[m.key,order.indexOf(m.slot)]));
      items.sort((a,b)=>ranks.get(identity(a))!-ranks.get(identity(b))!);
    }
    if(active==="used") items.sort((a,b)=>this.lastUsed(b)-this.lastUsed(a));
    if(active==="new") items.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
    return items;
  }
}

const stores=new WeakMap<Scan,Wardrobe>();
export function wardrobe(scan:Scan) {
  let store=stores.get(scan);
  if(!store) {
    store=new Wardrobe(scan.library_root,localStorage);
    stores.set(scan,store);
  }
  return store;
}
