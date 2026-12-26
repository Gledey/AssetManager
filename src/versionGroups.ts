export interface VersionItem {
  path: string;
  version: string;
  id: string;
}

export function compareVersions(a: string, b: string) {
  const parse=(v:string) => {
    const parts=v.trim().toLowerCase().replace(/^v(?=\d)/,"").split("+")[0].match(/\d+|[a-z]+/g) ?? [];
    const pos=parts.findIndex(p=>/^[a-z]/.test(p));
    return {numbers:pos<0?parts:parts.slice(0,pos),suffix:pos<0?"":parts.slice(pos).join(".")};
  };
  const l=parse(a),r=parse(b);
  for(let i=0;i<Math.max(l.numbers.length,r.numbers.length);i++){
    const diff=(l.numbers[i]??"0").localeCompare(r.numbers[i]??"0","en",{numeric:true});
    if(diff) return diff;
  }
  if(!l.suffix || !r.suffix) return Number(!l.suffix)-Number(!r.suffix) || Number(!!a)-Number(!!b);
  return l.suffix.localeCompare(r.suffix,"en",{numeric:true});
}

// Only confirmed rows are submitted. Never infer identity from the version string.
export function groupVersions(items: VersionItem[], preferred = new Map<string, string>()) {
  const groups = new Map<string, VersionItem[]>();
  for (const row of items) {
    if (!row.id) continue;
    if (!groups.has(row.id)) groups.set(row.id, []);
    groups.get(row.id)!.push(row);
  }
  return [...groups].map(([id, members]) => {
    members.sort((a, b) => compareVersions(b.version, a.version));
    const source = members.find(m => m.path === preferred.get(id)) ?? members[0];
    const paths = members.map(m => m.path);
    const leaves = paths.map(path => path.replace(/[\\/]+$/,"").split(/[\\/]/).at(-1)!.normalize("NFC").toLowerCase());
    return { id, paths, members, source, collision: new Set(leaves).size < paths.length };
  });
}
