import { useEffect, useReducer, useState } from "react";
import { Heart, Layers, Pencil, Plus, X } from "lucide-react";
import type { BadgeProps, DetailProps, HostProps, ModalProps } from "../../core/extension";
import { Modal } from "../../ui";
import { avatarIndex } from "./avatarIndex";
import { emptyGroup, kinds, slots, subscribeWardrobe, wardrobe, type Group, type Kind, type Slot } from "./wardrobe";
import { EditGroup, Preview } from "./EditGroup";
import "./wardrobe.css";

function useChanges(){
  const [,update]=useReducer(n=>n+1,0);
  useEffect(()=>subscribeWardrobe(update),[]);
}

export function Favorite({host,asset}:BadgeProps) {
  const store=wardrobe(host.scan!);
  const on=store.starred(asset), title=on?"取消收藏":"收藏素材";
  return <button className="icon" title={title} aria-label={title} aria-pressed={on}
    onClick={()=>store.favorite(asset)}><Heart fill={on?"currentColor":"none"}/></button>;
}

export function Membership({host,asset}:BadgeProps) {
  const store=wardrobe(host.scan!);
  const g=store.group();
  const part=g?.kind==="outfit" && store.member(g.id,asset);
  return <>{store.starred(asset) && <span className="ward-heart"><Heart fill="currentColor" size={14}/></span>}
    {part && <span className="ward-part">{slots[part.slot]}</span>}</>;
}

export function Details({host,asset}:DetailProps) {
  useChanges();
  const store=wardrobe(host.scan!);
  const last=store.lastUsed(asset);
  const groups=store.groups.filter(g=>store.member(g.id,asset));
  return <div className="ward-details">
    <div className="flex items-center flex-wrap gap-2">
      <Favorite host={host} asset={asset}/>
      <button className="text-link" onClick={()=>host.openModal("wardrobe",{asset})}>
        <Layers size={15}/>收藏夹与搭配{groups.length ? " · "+groups.length : ""}</button>
      <button className="text-link ml-auto" onClick={()=>store.use(asset)}>标记使用</button>
    </div>
    {groups.length>0 && <small>{groups.map(g=>g.name).join(" · ")}</small>}
    {!!last && <small>最近使用 {new Date(last).toLocaleString()}　
      <button onClick={()=>store.use(asset,null)}>清除记录</button></small>}
  </div>;
}

export function WardrobeBar({host}:HostProps) {
  const scan=host.scan!, store=wardrobe(scan), index=avatarIndex(scan);
  const g=store.group();
  const [preview,setPreview]=useState(false);
  function select(id:string) {
    const group=store.group(id);
    if(group?.role) {
      index.select(group.role);
      index.change("all");
    }
    store.select(id);
  }
  return <section className="ward-bar" aria-label="虚拟集合">
    <div className="flex items-center flex-wrap gap-2">
      <select aria-label="查看集合" value={store.active} onChange={e=>select(e.target.value)}>
        <option value="">全部集合</option>
        <option value="favorites">我的收藏 · {store.favorites.length}</option>
        <option value="used">最近使用</option>
        <option value="new">最近入库 · 30 天</option>
        {Object.entries(kinds).map(([key,label])=>{
          const groups=store.groups.filter(it=>it.kind===key);
          return groups.length>0 && <optgroup key={key} label={label}>
            {groups.map(it=><option key={it.id} value={it.id}>{it.name}</option>)}
          </optgroup>;
        })}
      </select>
      {store.active && <button className="icon" title="退出集合" aria-label="退出集合" onClick={()=>select("")}><X/></button>}
      {g && <button className="icon" aria-label="编辑集合" title="编辑集合与挑选素材" onClick={()=>host.openModal("wardrobe",{group:g})}><Pencil/></button>}
      <button className="text-link" onClick={()=>host.openModal("wardrobe",{})}><Plus size={15}/>新建集合</button>
      {g?.image && <button className="text-link" onClick={()=>setPreview(true)}>查看效果图</button>}
    </div>
    {g && <small>{kinds[g.kind]}{g.role && " · "+g.role}
      {g.kind!=="smart" ? " · "+g.members.length+" 件，编辑集合可挑选素材" :
        g.role && index.complete.size<scan.assets.length ? " · 适配文件尚未全部扫描" : " · 随资源库动态更新"}
      {g.note && " · "+g.note}</small>}
    {store.warning && <small role="alert">{store.warning}</small>}
    {preview && g?.image && <Modal title={g.name} close={()=>setPreview(false)}>
      <Preview image={g.image}/>
    </Modal>}
  </section>;
}

export function Organizer({host,payload}:ModalProps) {
  useChanges();
  const scan=host.scan!,store=wardrobe(scan);
  const {asset,group}=payload as {asset?:BadgeProps["asset"];group?:ReturnType<typeof store.group>};
  const [editing,setEditing]=useState(!asset);
  const close=host.closeModal;
  const [draft,setDraft]=useState<Group>(()=>group??{...emptyGroup("folder"),role:avatarIndex(scan).role??""});
  function create(kind:Kind) {
    setDraft({...emptyGroup(kind),role:avatarIndex(scan).role??""});
    setEditing(true);
  }
  if(editing) return <EditGroup host={host} initial={draft} asset={asset} close={close}
    saved={g=>{
      if(asset) { setEditing(false);return; }
      if(g.role) {
        const index=avatarIndex(scan);
        index.select(g.role);
        index.change("all");
      }
      store.select(g.id);
      close();
    }}/>;
  if(!asset) return null;
  return <Modal title="收藏夹与搭配" close={close}>
    <p className="mb-3 truncate">{asset.alias || asset.name}</p>
    <small>选择后立即保存，同一商品可加入多个集合。智能分类由规则自动更新。</small>
    {store.groups.filter(g=>g.kind!=="smart").map(g=>{
      const member=store.member(g.id,asset);
      return <div className="ward-row" key={g.id}>
        <label><input type="checkbox" checked={!!member}
          onChange={e=>store.assign(g.id,asset,e.target.checked?"other":null)}/>{g.name}</label>
        {g.kind==="outfit" && <select aria-label={g.name+" 部位"} value={member?.slot??""}
          onChange={e=>store.assign(g.id,asset,(e.target.value || null) as Slot|null)}>
          <option value="">未加入搭配</option>
          {Object.entries(slots).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>}
      </div>;
    })}
    {store.warning && <p role="alert">{store.warning}</p>}
    <footer>
      <button className="outline-btn" onClick={()=>create("folder")}>新建收藏夹</button>
      <button className="outline-btn" onClick={()=>create("outfit")}>新建搭配</button>
      <button className="primary" onClick={close}>完成</button>
    </footer>
  </Modal>;
}
