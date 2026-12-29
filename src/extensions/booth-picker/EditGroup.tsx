import { useEffect, useRef, useState } from "react";
import type { Asset } from "../../core/api";
import type { CoreHost } from "../../core/host";
import { Modal } from "../../ui";
import { avatarIndex } from "./avatarIndex";
import { roleList, states, type Role } from "./avatarFit";
import { identity, kinds, shopName, slots, wardrobe, type Group, type Kind, type Rule, type Slot } from "./wardrobe";

// Draw a local bitmap without adding data: or blob: to the WebView's image policy.
async function render(canvas:HTMLCanvasElement,file:Blob) {
  const image=await createImageBitmap(file);
  try {
    const scale=Math.min(1,960/image.width,720/image.height);
    canvas.width=Math.max(1,Math.round(image.width*scale));
    canvas.height=Math.max(1,Math.round(image.height*scale));
    canvas.getContext("2d")!.drawImage(image,0,0,canvas.width,canvas.height);
  } finally { image.close(); }
}

export function Preview({image}:{image:string}) {
  const ref=useRef<HTMLCanvasElement>(null);
  const [broken,setBroken]=useState(false);
  useEffect(()=>{
    try {
      const bytes=Uint8Array.from(atob(image.split(",")[1]),c=>c.charCodeAt(0));
      void render(ref.current!,new Blob([bytes],{type:"image/jpeg"})).catch(()=>setBroken(true));
    } catch { setBroken(true); }
  },[image]);
  return broken ? <small>效果图无法显示</small> : <canvas className="ward-preview" ref={ref} aria-label="搭配效果图"/>;
}

function Rules({assets,rule:r,change}:{assets:Asset[];rule:Rule;change:(v:Partial<Rule>)=>void}) {
  function options(values:string[]) {
    const counts=new Map<string,number>();
    for(const value of values) if(value) counts.set(value,(counts.get(value)??0)+1);
    return [...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))
      .map(([name,n])=><option key={name} value={name}>{name} · {n}</option>);
  }
  return <>
    <label className="field">关键词<input value={r.keyword} placeholder="多个词用空格分隔，需全部命中"
      onChange={e=>change({keyword:e.target.value})}/></label>
    <div className="ward-pair">
      <label className="field">作者<input list="ward-authors" placeholder="不限" value={r.author} onChange={e=>change({author:e.target.value})}/></label>
      <datalist id="ward-authors">{options(assets.map(a=>a.author))}</datalist>
      <label className="field">店铺<input list="ward-shops" placeholder="不限" value={r.shop} onChange={e=>change({shop:e.target.value})}/></label>
      <datalist id="ward-shops">{options(assets.map(shopName))}</datalist>
    </div>
    <label className="field">包含标签<input list="ward-tags" value={r.include} placeholder="类型、风格等，用逗号分隔" onChange={e=>change({include:e.target.value})}/></label>
    <datalist id="ward-tags">{options(assets.flatMap(a=>a.tags))}</datalist>
    <div className="ward-pair">
      <label className="field">匹配方式<select value={r.any?"any":"all"} onChange={e=>change({any:e.target.value==="any"})}>
        <option value="all">全部标签</option><option value="any">任一标签</option></select></label>
      <label className="field">排除标签<input value={r.exclude} list="ward-tags" placeholder="命中任一即排除" onChange={e=>change({exclude:e.target.value})}/></label>
      <label className="field">使用记录<select value={r.usage} onChange={e=>change({usage:e.target.value as Rule["usage"]})}>
        <option value="all">不限</option><option value="used">使用过</option><option value="unused">无记录</option>
      </select></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={r.favorite} onChange={e=>change({favorite:e.target.checked})}/>仅我的收藏</label>
    </div>
  </>;
}

type Props={host:CoreHost;initial:Group;asset?:Asset;close:()=>void;saved:(g:Group)=>void};
export function EditGroup({host,initial,asset,close,saved}:Props) {
  const scan=host.scan!, store=wardrobe(scan);
  const existing=store.group(initial.id);
  const [g,set]=useState(initial);
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState("");
  const [confirm,ask]=useState(false);
  const smart=g.kind==="smart", outfit=g.kind==="outfit";
  const change=(delta:Partial<Group>)=>set(prev=>({...prev,...delta}));
  const rule=(delta:Partial<Rule>)=>change({rule:{...g.rule,...delta}});
  const [query,search]=useState("");
  const available=scan.assets.filter(a=>!host.adult || host.adult==="all" || a.is_adult===(host.adult==="only"));
  const current=new Map(available.map(a=>[identity(a),a]));
  const selected=new Set(g.members.map(m=>m.key));
  const words=query.trim().toLowerCase().split(/\s+/);
  const matches=[...current].filter(([key,a])=>{
    if(selected.has(key)) return false;
    const text=[a.alias,a.name,a.author,a.url,...a.tags].join(" ").toLowerCase();
    return words.every(word=>text.includes(word));
  }).slice(0,30);
  async function image(file:File) {
    setBusy(true);fail("");
    try {
      if(file.size>24*1024*1024 || !["image/jpeg","image/png","image/webp"].includes(file.type)) throw Error();
      const canvas=document.createElement("canvas");
      await render(canvas,file);
      change({image:canvas.toDataURL("image/jpeg",0.8)});
    } catch {fail("请使用 24 MiB 以内的 PNG、JPEG 或 WebP 图片");}
    finally {setBusy(false);}
  }
  function save() {
    if(store.groups.some(it=>it.id!==g.id && it.name===g.name.trim())) {fail("已有同名集合");return;}
    const next={...g,name:g.name.trim(),role:g.kind==="folder"?"":g.role,image:outfit?g.image:"",note:outfit?g.note:""} as Group;
    if(asset && !selected.has(identity(asset))) next.members=[...next.members,{key:identity(asset),name:asset.alias||asset.name,slot:"other"}];
    if(smart) next.members=[];
    if(store.save(next)) saved(next);
    else fail(store.warning);
  }
  return <Modal title={(existing?"编辑":"新建")+kinds[g.kind]} close={close} busy={busy}>
    <div className="ward-form">
      {!existing && <div className="flex flex-wrap gap-2">
        {Object.entries(kinds).map(([k,label])=>k==="smart" && asset ? null :
          <button className={k===g.kind?"primary":"outline-btn"} key={k} disabled={busy}
            onClick={()=>change({kind:k as Kind})}>{label}</button>)}
      </div>}
      <label className="field">集合名称<input autoFocus maxLength={80} value={g.name}
        placeholder={outfit?"例如 Shinano · 夏日私服":"输入名称"} onChange={e=>change({name:e.target.value})}/></label>
      {(outfit || smart) && <div className="ward-pair">
        <label className="field">角色<select value={g.role} onChange={e=>change({role:e.target.value as Role|""})}>
          <option value="">不限</option>{roleList.map(r=><option key={r}>{r}</option>)}
        </select></label>
        {smart && g.role && <label className="field">适配条件<select value={g.rule.fit} onChange={e=>rule({fit:e.target.value as Rule["fit"]})}>
          <option value="compatible">全部兼容</option>
          {Object.entries(states).map(([k,label])=><option key={k} value={k}>{label}</option>)}
          <option value="all">所有状态</option>
        </select></label>}
      </div>}
      {smart && <><Rules assets={available} rule={g.rule} change={rule}/>
        <small>按全库动态匹配，浏览时仍受目录和列表筛选限制。角色条件使用当前已扫描的适配信息。</small></>}
      {outfit && <>
        <label className="field">搭配备注<textarea value={g.note} maxLength={1200} onChange={e=>change({note:e.target.value})}/></label>
        <label className="field">效果图 · 仅在本机保存缩略图<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
          onChange={e=>{const file=e.target.files?.[0];if(file) void image(file);e.target.value="";}}/></label>
        {g.image && <><Preview key={g.image} image={g.image}/><button className="text-link" disabled={busy} onClick={()=>change({image:""})}>移除效果图</button></>}
      </>}
      {!smart && <small>{asset?"保存后自动加入当前素材。":"从资源卡片右键菜单或详情页添加素材。"}仅保存引用，不移动文件。</small>}
      {!smart && !asset && <>
        <label className="field">挑选素材<input aria-label="挑选素材" value={query} placeholder="输入名称、编号、作者或标签，最多展示 30 件" onChange={e=>search(e.target.value)}/></label>
        {query.trim() && <div className="ward-results">
          {matches.length===0 && <small>没有匹配的未选素材</small>}
          {matches.map(([key,a])=><button key={key} onClick={()=>change({members:[...g.members,{key,name:a.alias||a.name,slot:"other"}]})}>
            ＋ {a.alias || a.name} <small>{a.author} {g.role && outfit && states[avatarIndex(scan).state(a,g.role)]}</small>
          </button>)}
        </div>}
      </>}
      {!smart && g.members.map(m=><div className="ward-row" key={m.key}>
        <span>{current.has(m.key) ? current.get(m.key)?.alias || current.get(m.key)?.name : host.adult && host.adult!=="all" ? "未找到或已隐藏" : m.name+" · 未找到"}</span>
        {outfit && <select value={m.slot} aria-label={(current.get(m.key)?.name || "素材")+" 部位"} onChange={e=>change({members:g.members.map(item=>item===m?{...m,slot:e.target.value as Slot}:item)})}>
          {Object.entries(slots).map(([k,label])=><option key={k} value={k}>{label}</option>)}
        </select>}
        <button className="text-link" onClick={()=>change({members:g.members.filter(item=>item!==m)})}>移除</button>
      </div>)}
      {confirm && <p>将删除此集合及其本机记录，原始素材保持不变。</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <footer>
      {existing && <button className="destructive" disabled={busy} onClick={()=>{
        if(!confirm) ask(true);else if(store.remove(g.id)) close();else fail(store.warning);
      }}>{confirm?"确认删除":"删除集合"}</button>}
      <button className="outline-btn" onClick={close} disabled={busy}>取消</button>
      <button className="primary" disabled={!g.name.trim() || busy} onClick={save}>保存集合</button>
    </footer>
  </Modal>;
}
