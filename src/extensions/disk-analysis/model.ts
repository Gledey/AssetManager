export type Entry={
  path:string; size:number; allocated:number; aliases:string[]; links:number; protected:boolean;
};
export type Report={files:Entry[];groups:number[][];products:Record<string,string>;verified?:Record<string,number>;skipped:number};
export type Hint={kind:string;paths:string[];label:string;count?:number;allocated?:number};

export function bytes(n:number){
  if(n<1024) return n+" B";
  const units=["KiB","MiB","GiB","TiB","PiB"];
  let i=0;
  for(n/=1024;n>=1024 && i<units.length-1;n/=1024) i++;
  return n.toFixed(2)+" "+units[i];
}
const leaf=(path:string)=>path.slice(path.lastIndexOf("/")+1);
const parent=(path:string)=>path.slice(0,Math.max(0,path.lastIndexOf("/")));
const sum=<T,>(values:T[],field:(value:T)=>number)=>values.reduce((n,v)=>n+field(v),0);
const dependency=/(?:liltoon|vrcfury|modular[ _-]?avatar|poiyomi|vrcsdk|ndmf|physbone|dependenc(?:y|ies)|依赖)/i;

export function category(f:Entry){
  const name=leaf(f.path);
  if(f.protected) return "封面、元数据与系统文件";
  if(dependency.test(name)) return "公共依赖";
  if(/\.(?:unitypackage|vrca)$/i.test(name)) return "安装包";
  if(/\.(?:zip|rar|7z|gz|tar)$/i.test(name)) return "压缩包";
  if(/\.(?:png|jpg|jpeg|webp|mat|tga|exr|bmp|tiff?)$/i.test(name)) return "贴图与材质";
  if(/\.(?:psd|clip|spp|blend\d*|psb|kra)$/i.test(name)) return "可编辑源文件";
  if(/\.(?:fbx|vrm|obj|prefab|unity)$/i.test(name)) return "模型与场景";
  if(/\.(?:txt|pdf|md|url|html?)$/i.test(name)) return "说明与链接";
  if(/\.(?:wav|mp3|ogg|mp4|mov)$/i.test(name)) return "音视频";
  return "其他文件";
}

function suggestions(report:Report){
  const hints:Hint[]=[];
  const ids=new Map<string,string[]>(),versions=new Map<string,Map<string,string>>();
  const directories=new Map<string,string>();
  for(const [folder,id] of Object.entries(report.products)){
    if(!ids.has(id)) ids.set(id,[]);
    ids.get(id)!.push(folder);
  }
  for(const [id,paths] of ids) if(paths.length>1) hints.push({kind:"重复商品",paths,label:"BOOTH "+id});
  for(const {path} of report.files){
    for(let folder=parent(path);folder && !directories.has(folder.toLowerCase());folder=parent(folder)){
      directories.set(folder.toLowerCase(),folder);
    }
    const m=leaf(path).match(/^(.+?)[ _.-]*(?:v(?:er(?:sion)?)?)[ ._-]*(\d+(?:[._-]\d+)*)(\.(?:unitypackage|zip|rar|7z|blend|fbx|vrm))$/i);
    if(!m) continue;
    const key=parent(path)+"/"+(m[1]+m[3]).toLowerCase();
    if(!versions.has(key)) versions.set(key,new Map());
    versions.get(key)!.set(m[2],path);
  }
  for(const {path,allocated} of report.files){
    if(!/\.(zip|7z|rar|tar\.gz)$/i.test(path)) continue;
    const dir=directories.get(path.replace(/\.(zip|7z|rar|tar\.gz)$/i,"").toLowerCase());
    if(dir) hints.push({kind:"压缩包与目录",label:leaf(dir),paths:[path,dir+"/"],count:report.verified?.[path],allocated});
  }
  for(const [key,values] of versions) if(values.size>1){
    hints.push({kind:"不同版本",label:leaf(key),paths:[...values.values()].sort((a,b)=>b.localeCompare(a,"en",{numeric:true}))});
  }
  return hints;
}

export function analyze(report:Report){
  const {files,groups}=report;
  const exact=groups.map(ids=>{
    const entries=ids.map(i=>files[i]);
    const fixed=entries.filter(f=>f.protected || f.links>1);
    // Never count a protected file or a hard link towards savings. Otherwise reserve
    // the largest allocation, so a sparse copy cannot inflate the estimate.
    const keep=fixed.length ? fixed : [entries.reduce((a,b)=>a.allocated>=b.allocated?a:b)];
    const preserved=new Set(keep);
    const savings=sum(entries,f=>preserved.has(f)?0:f.allocated);
    const size=entries[0].size;
    const cross=new Set(entries.map(f=>parent(f.path))).size>1;
    const kind=entries.some(f=>category(f)==="公共依赖")?"公共依赖":category(entries[0]);
    return {entries,keep,savings,logical:(entries.length-1)*size,cross,kind,size};
  }).sort((a,b)=>b.savings-a.savings || b.logical-a.logical);
  const buckets=new Map<string,{name:string;count:number;size:number;allocated:number}>();
  for(const f of files){
    const name=category(f);
    const bucket=buckets.get(name)??{name,count:0,size:0,allocated:0};
    bucket.count++;bucket.size+=f.size;bucket.allocated+=f.allocated;
    buckets.set(name,bucket);
  }
  const related=suggestions(report);
  const archives=sum(related,h=>h.count ? h.allocated! : 0);
  // Optional alternative, not additive: preserve every verified directory, including
  // nested archives. Omit exact groups involving matching ZIPs from the extra allowance.
  const zipPaths=new Set(Object.keys(report.verified??{}));
  const folders=new Set([...zipPaths].map(p=>p.slice(0,-4)));
  function preserved(f:Entry) {
    if(f.protected || f.links>1) return true;
    for(let dir=parent(f.path);dir;dir=parent(dir)) if(folders.has(dir)) return true;
    return false;
  }
  const archiveEligible=sum(files,f=>zipPaths.has(f.path) && !preserved(f)?f.allocated:0);
  const backupEstimate=archiveEligible+sum(exact,g=>{
    if(g.entries.some(f=>zipPaths.has(f.path))) return 0;
    if(!g.entries.some(preserved)) return g.savings;
    return sum(g.entries,f=>preserved(f)?0:f.allocated);
  });
  return {exact,related,archives,archiveEligible,backupEstimate,total:sum(files,f=>f.size),allocated:sum(files,f=>f.allocated),
    empty:files.filter(f=>!f.size).length,links:sum(files,f=>f.aliases.length),
    duplicates:sum(exact,g=>g.entries.length-1),logical:sum(exact,g=>g.logical),savings:sum(exact,g=>g.savings),
    largest:[...files].sort((a,b)=>b.allocated-a.allocated || b.size-a.size),
    categories:[...buckets.values()].sort((a,b)=>b.allocated-a.allocated)};
}
