import type { Asset, Board, Job } from "./studio";

export const FPS = 24;
export const MAX_SECONDS = 120;
export const MAX_CLIPS = 48;
export type Lane = "picture" | "voice" | "bed" | "caption";
export type Clip = {
  id: string;
  lane: Lane;
  asset?: string;
  text: string;
  start: number;
  trim: number;
  seconds: number;
  gain: number;
};
export type EditList = { ratio: "16:9" | "9:16" | "1:1"; clips: Clip[] };
export const emptyEdit = (): EditList => ({ratio:"16:9",clips:[]});
export const quantize = (seconds:number) => Math.round(seconds*FPS)/FPS;
export const timeLabel = (seconds:number) =>
  String(Math.floor(seconds/60)).padStart(2,"0")+":"+String(Math.floor(seconds%60)).padStart(2,"0")+"."+Math.floor(seconds*10%10);

export function addClip(asset?: Asset, lane?: Lane, duration = 3, start = 0, text = ""): Clip {
  const kind = asset?.mime.startsWith("audio/") ? (lane === "bed" ? "bed" : "voice") : asset ? "picture" : "caption";
  return {id:crypto.randomUUID(),lane:kind,asset:asset?.id,text,start:quantize(start),trim:0,
    seconds:Math.max(1/FPS, Math.min(MAX_SECONDS, Math.floor(duration*FPS)/FPS)),gain:kind==="bed"?25:100};
}

export function layout(list:EditList) {
  let frames=0;
  const clips=list.clips.map(clip=>{
    const count=Math.round(clip.seconds*FPS);
    const frame=clip.lane==="picture"?frames:Math.round(clip.start*FPS);
    if(clip.lane==="picture") frames+=count;
    return {...clip,frames:count,frame,start:frame/FPS,seconds:count/FPS};
  });
  return {clips,seconds:frames/FPS,frames};
}

export function checkList(list:EditList,assets:Asset[]){
  if(!["16:9","9:16","1:1"].includes(list.ratio)||list.clips.length>MAX_CLIPS||
    new Set(list.clips.map(c=>c.id)).size!==list.clips.length)return "badList";
  for(const c of list.clips){
    if(!["picture","voice","bed","caption"].includes(c.lane)||typeof c.id!=="string"||!c.id||
      typeof c.text!=="string"||c.text.length>120||![c.gain,c.start,c.seconds,c.trim].every(Number.isFinite)||
      c.gain<0||c.gain>150||c.start<0||c.trim<0||c.trim>86400||c.seconds<1/FPS)return "badList";
    if(c.lane==="caption"){
      if(!c.text.trim()||c.asset)return "needCaption";
    }else{
      const a=assets.find(a=>a.id===c.asset);
      if(!a||(c.lane==="picture"?!/^(image|video)\//.test(a.mime):!a.mime.startsWith("audio/")))return "missingClip";
    }
  }
  const {clips,frames}=layout(list);
  if(!frames)return "needPicture";
  if(frames>MAX_SECONDS*FPS)return "tooLong";
  if(clips.some(c=>c.frame>=frames))return "outside";
  const subs=clips.filter(c=>c.lane==="caption").sort((a,b)=>a.frame-b.frame);
  if(subs.some((c,i)=>i>0&&c.frame<subs[i-1].frame+subs[i-1].frames))return "overlap";
}

export function moveClip(list:EditList,id:string,direction:-1|1):EditList{
  const clips=[...list.clips];
  const at=clips.findIndex(c=>c.id===id);
  if(at<0)return list;
  let to=at+direction;
  while(clips[to]&&clips[to].lane!==clips[at].lane)to+=direction;
  if(!clips[to])return list;
  [clips[at],clips[to]]=[clips[to],clips[at]];
  return {...list,clips};
}

// One result per storyboard row. Prefer the rendered video to its input still.
export function boardShots(board:Board,jobs:Job[]){
  const result=(id:string|undefined)=>id?jobs.find(j=>j.id===id)?.asset:undefined;
  const rendered=new Set(board.nodes.filter(n=>n.data.kind==="video"&&result(n.data.run)).map(n=>n.id));
  const skip=new Set(board.edges.filter(e=>rendered.has(e.target)).map(e=>e.source));
  return board.nodes.filter(n=>!skip.has(n.id)).map(n=>n.data.asset??result(n.data.run))
    .filter((a):a is Asset=>!!a&&/^(image|video)\//.test(a.mime));
}
