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
