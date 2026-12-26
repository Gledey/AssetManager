import {coreName} from "./boothMatch.ts";

export type Association=[string,string];
const prefix="booth-alias-v1:";

export function feedbackKey(path:string){
  const name=path.split(/[\\/]/).at(-1)??"";
  if(/^\s*[【[]?\d{5,9}[\s_】\]-]/u.test(name))return "";
  const key=coreName(name);
  return key.length<=128 ? key : "";
}

export function readFeedback(root:string):Association[]{
  const data:unknown=JSON.parse(localStorage.getItem(prefix+root)??"[]");
  if(!Array.isArray(data))throw Error("本机别名记录格式无效");
  return data.filter((pair):pair is Association=>Array.isArray(pair)&&pair.length===2&&
    typeof pair[0]==="string"&&typeof pair[1]==="string"&&/^[1-9]\d{0,18}$/.test(pair[1]));
}

export function storeFeedback(root:string,next:Association[]){
  if(!root)throw Error("缺少资源库");
  localStorage.setItem(prefix+root,JSON.stringify(next));
}

// Replace a positive mapping only with explicit consent. Negative feedback is ID-specific.
export function recordFeedback(root:string,path:string,id:string,accept:boolean,replace=false){
  const key=feedbackKey(path);
  if(!key || !/^[1-9]\d{0,18}$/.test(id))throw Error("请先选择有效的商品和素材名称");
  const prior=readFeedback(root);
  const positive="core:"+key;
  const negative="reject:"+key;
  const other=prior.find(([name,old])=>name===positive&&old!==id);
  if(accept&&other&&!replace)throw Error("已有不同关联 #"+other[1]+"，请确认替换");
  const next=prior.filter(([name,old])=>!(name===positive&&(accept||old===id))&&!(name===negative&&old===id));
  next.push([accept?positive:negative,id]);
  storeFeedback(root,next);
  return next;
}
