import type { Product } from "./boothCatalog";
import { readings } from "./boothReadings.ts";

export interface Clues { primary?: string; archive_names?: string[]; product_ids?: string[]; dependency_ids?: string[]; names: string[]; ids: string[]; folder_id?: string; readme_ids?: string[]; query?: string }
export interface Candidate extends Product {
  reason: string;
  titleContained?: boolean;
  score: number;
  confident: boolean;
}

export function normalize(input: string) {
  return input.normalize("NFKC").toLowerCase()
    .replace(/[【(\[]\s*\d{1,3}\s*%\s*off\s*[】)\]]/gu, " ")
    .replace(/\.(?:unitypackage|zip|7z|rar|fbx|prefab|unity|vrm|txt|md|url|png|jpg)$/u, "")
    .replace(/[【〖\[(][^】〗\])]*(?:対応|セール|割引|無料|vrchat|vrc想定|試作品)[^】〗\])]*[】〗\])]/gu, " ")
    .replace(/無料ダウンロード可|(?:vrchat|vrc)(?:向け|想定|用)?|オリジナル3d(?:モデル|アバター)/gu, " ")
    .replace(/[_\s-]\d+\.\d+(?:\.\d+)?$/u, "")
    .replace(/(?:^|[^\p{L}\p{N}])(?:v(?:er(?:sion)?)?\.?[\s_-]*\d+(?:\.\d+)*|20\d{2}[-_.]?\d{2}[-_.]?\d{2}|[248]k|unity(?:\s*20\d\d(?:\.\d+)*)?|sdk\d*|vrchat|vrc|readme|booth)(?![\p{L}\p{N}])/gu, " ")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

export function distinctive(key: string) {
  return key.length >= (/[^\x00-\x7f]/.test(key) ? 2 : 4)
    && /\p{L}/u.test(key) && !/^(?:model\d*|dress|avatar|textures?|sample|prefab|materials?|base|main|patch|update|extras?|manual|docs?|readme|本体|差分|说明书|补丁|贴图|テクスチャ|衣服|説明書)$/.test(key);
}

// Only strip whole suffix tokens. A bare avatar name can itself be a product.
const avatars = new Set([
  "shinano","しなの","manuka","マヌカ","moe","萌","maya","舞夜","kikyo","桔梗",
  "selestia","セレスティア","airi","愛莉","milltina","ミルティナ","chocolat","ショコラ",
  "rurune","ルルネ","kaguya","かぐや","mizuki","瑞希","karin","カリン","lime","ライム",
  "sio","しお","komano","狛乃","inaba","イナバ","minase","水瀬"
]);
export function coreName(input:string) {
  const stem=input.normalize("NFKC").toLowerCase()
    .replace(/\.(?:zip|7z|rar|unitypackage|vrm|fbx|psd|blend|prefab|unity)$/u,"");
  let text=stem;
  for(let pass=0;pass<12;pass++){
    const trimmed=text.replace(/[ _.-]+(?:v(?:er(?:sion)?)?\.?[ _-]*\d+(?:[._]\d+)*|\d+\.\d+\.\d+|full(?:[ _-]?(?:set|pack))?|tex(?:tures?)?|psd|fbx|materials?|patch|update|差分|テクスチャ)$/u,"");
    if(trimmed!==text){text=trimmed;continue;}
    const suffix=text.match(/[ _.-]+(?:for[ _.-]+)?([^ _.-]+)$/u);
    if(!suffix || !avatars.has(suffix[1])) break;
    text=text.slice(0,suffix.index);
  }
  const key=normalize(text);
  return distinctive(key) && !avatars.has(key) && !/^(?:fullset|full|sailor|shirt|costume|outfit|hair|body|unitypackage|original|common|package|folder|download|default|accessories)$/.test(key) ? key : "";
}

function alternates(keys: string[]) {
  return new Set(keys.flatMap(readings).filter(distinctive));
}

// Only use a shared fragment if a single catalog item owns it.
function chunks(value: string) {
  const found: string[] = [];
  for (const run of value.match(/[a-z]+|[ぁ-ヿ一-龯]+/gu) ?? []) {
    const size = /^[a-z]/.test(run) ? 5 : 3;
    for (let i = 0; i + size <= run.length; i++) found.push(run.slice(i, i + size));
  }
  return found;
}

export function prepareMatcher(products: Product[]) {
  const rows = new Map(products.map(p => [p.id, p]));
  const index = [...rows.values()].map(product => {
    const fragments = product.title.match(/[a-zA-Z][a-zA-Z0-9 _-]{4,}/g) ?? [];
    // A separated English subtitle is stronger than an arbitrary Latin fragment.
    const title=product.title.normalize("NFKC");
    const subtitle=title.match(/[」』][\s‐‑–—-]+([a-zA-Z][a-zA-Z0-9 _-]{6,})(?=【|$)/u)?.[1]
      ?? title.match(/[ぁ-ヿ一-龯]\s+[-‐–—]([a-zA-Z][a-zA-Z0-9 _]{6,})[-‐–—]\s*$/u)?.[1];
    const aliases=subtitle && !avatars.has(normalize(subtitle)) ? [...product.aliases,subtitle] : product.aliases;
    const labels = [product.title, ...aliases, ...fragments].map((raw, i) => ({
      name: normalize(raw), fragment: i > aliases.length, alias: i > 0 && i <= aliases.length,
    })).filter(label => distinctive(label.name));
    return { product, labels, shop: normalize(product.shop), variants: alternates(labels.map(l => l.name)) };
  });
  const owners = new Map<string, string>();
  // Include CJK bigrams so two-character clues can reach longer titles.
  const postings = new Map<string, Set<number>>();
  function grams(key: string) {
    if (key.length < 3) return [key];
    const parts = Array.from({ length: key.length - 2 }, (_, i) => key.slice(i, i + 3));
    for (let i=0;i+1<key.length;i++) if (/^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]{2}$/u.test(key.slice(i,i+2))) parts.push(key.slice(i,i+2));
    return parts;
  }
  index.forEach(({ labels, variants }, i) => {
    for (const name of [...labels.map(l => l.name), ...variants]) {
      for (const part of grams(name)) {
        if (!postings.has(part)) postings.set(part, new Set());
        postings.get(part)!.add(i);
      }
    }
  });
  const positions = new Map(index.map((row, i) => [row.product.id, i]));
  // Resolve ownership only for queried fragments using the existing postings.
  function owner(part:string) {
    const cached=owners.get(part);
    if(cached!==undefined) return cached;
    let hit="";
    for(const i of postings.get(part.slice(0,3)) ?? []) {
      const entry=index[i];
      if(!entry.labels.some(l=>l.name.includes(part)) && ![...entry.variants].some(v=>v.includes(part))) continue;
      if(hit) {hit="";break;}
      hit=entry.product.id;
    }
    owners.set(part,hit);
    return hit;
  }
  return (clues: Clues, learned: [string, string][] = []) => {
    const query = clues.query?.trim().normalize("NFKC").toLowerCase();
    if (query) {
      const normalized=normalize(query);
      const result: Candidate[] = [];
      for (const p of rows.values()) {
        const labels=[p.title,p.shop,...p.aliases].map(s=>s.normalize("NFKC").toLowerCase());
        const score=p.id===query ? 110 : labels.includes(query) ? 90 :
          labels.some(s=>s.includes(query) || (normalized && normalize(s).includes(normalized))) ? 60 : 0;
        if(score) result.push({...p,score,confident:false,reason:p.id===query?"商品编号":"关键词匹配"});
      }
      return result.sort((a,b)=>b.score-a.score).slice(0,10);
    }
    const id = clues.folder_id;
    if (id && /^[1-9]\d{4,8}$/.test(id)) {
      const item = rows.get(id);
      return [{ ...(item ?? {id, title: "BOOTH #" + id, shop: "", aliases: []}),
        reason: item ? "文件夹商品编号一致" : "文件夹编号待核验",
        confident: !!item, score: item ? 120 : 82 }];
    }
    const core=clues.primary ? coreName(clues.primary) : "";
    const rawKeys=clues.names.map(normalize).filter(distinctive);
    const keys=[...new Set(rawKeys.filter(k=>!core || !avatars.has(k)))];
    if(core && !keys.includes(core)) keys.push(core);
    const archiveKeys=new Set((clues.archive_names??[]).map(coreName).filter(Boolean));
    const numberedPackage=clues.primary?.match(/^(.+)[_-]\d{1,2}_\d{1,2}_\d{1,3}\.(?:zip|rar|7z)$/i);
    const outer=numberedPackage && coreName(numberedPackage[1]);
    if (outer && archiveKeys.has(outer) && !keys.includes(outer)) keys.push(outer);
    const variants = alternates(keys);
    const partial = new Map<string, Set<string>>();
    for (const key of [...keys, ...variants]) {
      for (const part of chunks(key)) {
        const id = owner(part);
        if (!id) continue;
        if (!partial.has(id)) partial.set(id, new Set());
        partial.get(id)!.add(part);
      }
    }
    const numbers = new Set(clues.names.flatMap(n => n.normalize("NFKC").match(/(?<!\d)[1-9]\d{5,8}(?!\d)/g) ?? [])
      .filter(id => !/^20\d{6}$|^20\d\d(?:0[1-9]|1[0-2])$|^\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(id) && rows.has(id)));
    const dependencies=new Set(clues.dependency_ids);
    const linked=new Set((clues.product_ids??[]).filter(id=>/^[1-9]\d{0,18}$/.test(id) && !dependencies.has(id)));
    const readme = new Set((clues.readme_ids ?? []).filter(id=>/^[1-9]\d{0,18}$/.test(id)));
    const direct = new Set(clues.ids.filter(id => /^[1-9]\d{0,18}$/.test(id)));
    for (const id of linked) direct.add(id);
    const rejected=new Set(learned.filter(([key])=>core && key==="reject:"+core).map(([,id])=>id));
    const known = new Map<string, string>();
    for (const [key, id] of learned) {
      if ((rawKeys.includes(key) || (core && key==="core:"+core)) && !rejected.has(id) && /^[1-9]\d{0,18}$/.test(id)) known.set(id, key);
    }
    const results: Candidate[] = [];
    for (const id of new Set([...known.keys(), ...direct, ...readme])) {
      if (!rows.has(id) && !rejected.has(id)) results.push({ id, title: "BOOTH #" + id, aliases: [], shop: "",
        score: known.has(id) ? 115 : direct.has(id) ? 105 : 61, reason: known.has(id) ? "本机确认过的名称" : direct.has(id) ? "商品链接或 ID" : "说明文档链接", confident: false });
    }
    const shortlist = new Set<number>();
    for (const id of [...known.keys(), ...direct, ...numbers, ...readme]) {
      const i = positions.get(id);
      if (i !== undefined) shortlist.add(i);
    }
    for (const key of [...keys, ...variants]) {
      for (const g of grams(key)) for (const i of postings.get(g) ?? []) shortlist.add(i);
    }
    for (const key of archiveKeys) {
      for (const i of postings.get(key.slice(0,3))??[]) shortlist.add(i);
    }
    for (const i of shortlist) {
      const {product, labels, shop, variants: forms} = index[i];
      if(rejected.has(product.id)) continue;
      if(dependencies.has(product.id) && !known.has(product.id) && !direct.has(product.id)) continue;
      let score = 0;
      let reason = "";
      let titleContained = false;
      if (known.has(product.id)) {
        score = 115;
        reason = known.get(product.id)?.startsWith("core:") ? "本机确认过的商品别名" : "本机确认过的名称";
      } else if (direct.has(product.id)) {
        score = 105;
        reason = linked.has(product.id) ? "说明文档明确标注的商品链接" : "素材中的商品链接或 ID";
      } else if (numbers.has(product.id)) {
        score = 82;
        reason = "文件中的数字与商品编号一致";
      } else if (keys.length) {
        const overlap = partial.get(product.id);
        if (overlap && !keys.some(key => /\d$/.test(key) && labels.some(l =>
          /\d$/.test(l.name) && l.name.replace(/\d+$/, "") === key.replace(/\d+$/, "") && l.name !== key))) {
          score = 40 + Math.min(20, overlap.size);
          reason = "独有名称片段 · " + [...overlap][0];
        }
        for (const {name, fragment, alias} of labels) {
          for (const key of keys) {
            if (/\d$/.test(key) && /\d$/.test(name) && key.match(/\d+$/)?.[0] !== name.match(/\d+$/)?.[0]) continue;
            const value = key === name ? (fragment ? 74 : key.length <= 3 ? 80 : 90) :
              key.includes(name) && name.length >= key.length * 0.55 && (name.length >= 5 || /[^\x00-\x7f]{2}/.test(name)) ? 64 :
              name.includes(key) && (key.length >= name.length * 0.55 || /[^\x00-\x7f]{2}/.test(key)) ? 60 : 0;
            if (core && avatars.has(name)) continue;
            if (value > score) {
              score = value;
              titleContained = !fragment && !alias && key !== name && key.includes(name);
              reason = core===key && key===name && !rawKeys.includes(key) ? "商品核心名称一致" : (alias ? "别名" : "商品名") + (key === name && !fragment ? "一致" : "部分相符");
            }
          }
        }
        if (score && distinctive(shop) && keys.some(key => key.includes(shop))) {
          score += 9;
          reason += " · 店铺相符";
        }
        if (score < 73 && (labels.some(l => variants.has(l.name)) ||
            keys.some(key => forms.has(key)))) {
          score = 73;
          reason = "假名读音、日英词或简化名称相符";
        }
      }
      if(score<78 && labels.some(l=>!l.fragment && archiveKeys.has(l.name))){
        score=78;
        reason="压缩包内名称一致";
      }
      if (readme.has(product.id)) {
        if (!score) {score=61; reason="说明文档链接";}
        else {score+=3; reason+=" · 说明文档佐证";}
      }
      if (score) results.push({ ...product, score, reason, confident: false, titleContained });
    }
    results.sort((a, b) => b.score - a.score);
    const best = results[0];
    const conflictingTitle=best && (linked.has(best.id) || known.get(best.id)?.startsWith("core:")) && results.some(r=>r.id!==best.id && r.score>=90);
    if (!conflictingTitle && best && best.score >= 85 && best.score - (results[1]?.score ?? 0) >= 9 &&
        ![...direct, ...known.keys(), ...numbers].some(id => id !== best.id)) best.confident = true;
    return results.slice(0, 3);
  };
}

export function rank(products: Product[], clues: Clues, learned: [string, string][] = []) {
  return prepareMatcher(products)(clues, learned);
}
