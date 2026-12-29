import { coreName, normalize, prepareMatcher, type Candidate, type Clues } from "../booth-picker/boothMatch.ts";
import { validateProducts, type Product } from "../booth-catalog/boothCatalog.ts";

export function keyword(path:string) {
  const leaf=path.split(/[\\/]/).at(-1)?.normalize("NFKC")??"";
  if (/^\s*[【[]?\d{5,9}[\s_】\]-]/u.test(leaf) || /[:@]/.test(leaf)) return "";
  const raw=leaf.replace(/\.(?:zip|7z|rar|unitypackage|vrm|fbx|blend)$/i,"")
    .replace(/[_-]\d+[_\.]\d+[_\.]\d+$/,"");
  const key=coreName(raw) || (/^[A-Z]{3}[ _-][A-Za-z]{4,}$/u.test(raw) ? normalize(raw) : "");
  if (!key || key.length>96) return "";
  const words=raw.match(/[\p{L}\p{N}]+/gu)??[];
  const main:string[]=[];
  for (const word of words){
    main.push(word);
    if (normalize(main.join(""))===key) break;
  }
  const name=main.join(" ");
  if(normalize(name)!==key || name.length>96) return "";
  // A long Japanese title after a shop or series prefix is more selective.
  const jp=main.at(-1);
  if(jp && /^[一-龯ぁ-ヿ]{7,}$/u.test(jp)) return jp;
  return name.length>20 ? name.replace(/([a-z])([A-Z])/g,"$1 $2").slice(0,96) : name;
}

type Reply=Record<string,{state:string;items:Product[]}>;
export async function searchNames(names:string[], send:(names:string[])=>Promise<Reply>,
  active:()=>boolean, progress:(done:number)=>void, wait=4000) {
  const results=new Map<string,Product[]>();
  const deadline=Date.now()+180000;
  let pending=[...new Set(names)];
  if(pending.length>16) throw Error("每次最多检索 16 个关键词");
  while(pending.length && active() && Date.now()<deadline) {
    const response=await send(pending);
    if(!active())break;
    for(const key of pending){
      const reply=response[key];
      if(!reply || !Array.isArray(reply.items) || reply.items.length>10) throw Error("目录检索响应无效");
      if(reply.state==="found" || reply.state==="empty"){
        validateProducts(reply.items);
        results.set(key,reply.items);
      } else if(!["pending","busy","failed"].includes(reply.state)) throw Error("目录返回未知状态");
    }
    pending=pending.filter(n=>!results.has(n)&&response[n].state!=="failed");
    progress(results.size);
    if(pending.length) await new Promise(resolve=>setTimeout(resolve,wait));
  }
  return results;
}

// Preserve local ambiguity and actual file clues. Network results are candidates only.
export function rerank(path:string, old:Candidate[], data:Map<string,Product[]>, clues?:Clues, learned:[string,string][] = []) {
  const rows=data.get(keyword(path));
  if(!rows?.length || clues?.folder_id) return old;
  const fresh=new Map(rows.map(r=>[r.id,r]));
  const placeholder=(c:Candidate)=>c.title==="BOOTH #"+c.id;
  const enriched=old.map(c=>placeholder(c)&&fresh.has(c.id)?{...c,...fresh.get(c.id)!}:c);
  // Strong or conflicting local evidence keeps its score and explicit selection.
  if(old.some(c=>c.score>=82))return enriched.some((c,i)=>c!==old[i])?enriched:old;
  const leaf=path.split(/[\\/]/).at(-1)!;
  const merged=new Map([...rows,...enriched.filter(c=>!placeholder(c))].map(r=>[r.id,r]));
  const core=coreName(leaf);
  const blocked=new Set(learned.filter(([key])=>core && key==="reject:"+core).map(([,id])=>id));
  const ranked=prepareMatcher([...merged.values()])(clues??{names:[leaf],primary:leaf,ids:[]},learned);
  const choices=new Map([...ranked,...enriched,...rows.map(r=>({...r,reason:"目录检索结果",score:0,confident:false}))]
    .filter(r=>!blocked.has(r.id)&&!clues?.dependency_ids?.includes(r.id)).map(r=>[r.id,r]));
  for(const r of ranked) if(choices.has(r.id)) choices.set(r.id,r);
  return [...choices.values()].slice(0,10);
}
