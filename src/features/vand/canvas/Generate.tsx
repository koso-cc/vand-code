import { useState, useContext, useRef, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { Sparkles, X, Unlink, Bookmark } from "lucide-react";
import { estimate, type MediaGroup, type MediaModel } from "./catalog";
import { Context, Preview } from "./Nodes";
import { inputs, pending, type Asset, type Board, type Job, type Params, type Request, type Tile, type TileData } from "./studio";
import { videoInputIssue, type VideoOptions, type VideoRequestFields } from "./video-options";
import "./video-copy";

type GenerationRequest = Request & VideoRequestFields;

export function Modal({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
  const element=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const d=element.current!;
    d.showModal();
    return ()=>d.close();
  },[]);
  const {t}=useTranslation("vandCanvas");
  return <dialog className="va-modal" aria-label={title} ref={element} onCancel={e=>{e.preventDefault();close()}}>
    <header><b>{title}</b><button aria-label={t("close")} onClick={close}><X size={17}/></button></header>
    {children}
  </dialog>;
}
const defaultOf=<T,>(items:T[],value?:T)=>value!==undefined&&items.includes(value)?value:items[0];
function params(m:MediaModel,d:Params):Params {
  return { size:defaultOf(m.sizes,d.size),resolution:defaultOf(m.resolutions,d.resolution),
    duration:defaultOf(m.durations,d.duration),aspectRatio:defaultOf(m.aspectRatios,d.aspectRatio) };
}

export function RequestSummary({request:r,cost,assets}:{request:GenerationRequest;cost:string;assets:Asset[]}){
  const {t}=useTranslation("vandCanvas");
  return <div className="va-summary">
    <b>{r.model}</b>
    <small>{[r.group?"#"+r.group:t("local"),r.size,r.resolution,r.aspectRatio,r.duration && r.duration+"s"].filter(Boolean).join(" · ")}</small>
    <p>{r.prompt}</p>
    {r.audioOptions&&<small>{r.kind==="music"?t(r.audioOptions.instrumental?"instrumental":"standard"):
      [r.audioOptions.voice,r.audioOptions.format?.toUpperCase()].join(" · ")}</small>}
    {r.videoOptions?.mode==="extend"&&<p>{t("videoPreviousUrl")} · {r.videoOptions.previousVideoUrl}</p>}
    {r.videoOptions?.mode==="first_last_frame"&&<>
      <p>{t("videoFirstUrl")} · {r.videoOptions.firstFrameUrl}</p>
      {r.videoOptions.lastFrameUrl&&<p>{t("videoLastUrl")} · {r.videoOptions.lastFrameUrl}</p>}
    </>}
    {r.references.length>0&&<div className="va-refs">{r.references.map(id=>{
      const asset=assets.find(a=>a.id===id);
      return asset?<Preview key={id} asset={asset}/>:<small key={id}>{t("linkMissing")}</small>;
    })}</div>}
    {cost&&<div className="va-cost">{t("fee")} · {cost}</div>}
  </div>;
}
export function Generate({node,board,groups,assets,jobs,change,disconnect,bookmark,importReference,groupId,setGroup}:{
  node:Tile;board:Board;groups:MediaGroup[];assets:Asset[];jobs:Job[];
  change:(data:Partial<TileData>&VideoRequestFields)=>void;disconnect:(id:string)=>void;bookmark:(text:string)=>void;importReference:()=>void;
  groupId:number;setGroup:(id:number)=>void;
}){
  const {studio}=useContext(Context);
  const {t,i18n}=useTranslation("vandCanvas");
  const [confirm,setConfirm]=useState<{request:GenerationRequest;cost:string}|null>(null);
  const submitting=useRef(false);
  const locked=useStore(studio.state,s=>s.error);
  const d:TileData&VideoRequestFields=node.data;
  const isImage=d.kind==="image";
  const hasKind=(candidate:MediaGroup)=>candidate.models.some(m=>m.kind===d.kind&&(m.canGenerate!==false||m.videoWorkflow==="extend"));
  const group=d.group!==undefined
    ?groups.find(g=>g.id===d.group)
    :(groups.find(g=>g.id===groupId&&hasKind(g))??groups.find(hasKind)??groups.find(g=>g.id===groupId)??groups[0]);
  const models=group?.models.filter(m=>m.kind===d.kind&&(m.canGenerate!==false||m.videoWorkflow==="extend"))??[];
  const {prompt,references,missing}=inputs(board,node,jobs);
  const matches=(m:MediaModel)=>m.canGenerate!==false&&m.minRefs<=references.length&&m.maxRefs>=references.length;
  const preferred=isImage?"gpt-image-2-1k":"grok-imagine-video";
  const model=d.model?models.find(m=>m.id===d.model):models.find(m=>m.id===preferred&&matches(m))??models.find(matches)??models[0];
  const input=paramsOrEmpty(model,d);
  const job=jobs.find(j=>j.id===d.run);
  const incomplete=jobs.some(j=>j.node===node.id&&pending(j));
  const videoOptions=isImage?undefined:d.videoOptions;
  const workflow=model?.videoWorkflow;
  const videoIssue=videoInputIssue(videoOptions,workflow,references.length);
  const price=model?estimate(model,{...input,references,videoOptions},i18n.language.startsWith("zh")?"zh":"en"):"";
  const error=!group?(d.group?t("unavailable"):t("chooseGroup")):
    !models.length?t("unavailableKind"):!model?t("unavailable"):
    missing?t("missing"):videoIssue?t(videoIssue):references.length<model.minRefs||references.length>model.maxRefs?
    t("limits",{count:references.length,min:model.minRefs,max:model.maxRefs}):
    !prompt?t("noPrompt"):prompt.length>4000?t("tooLong"):"";
  const request:GenerationRequest={group:group?.id??0,model:model?.id??"",kind:isImage?"image":"video",prompt,references,...input,
    ...(videoOptions?{videoOptions}:{})};
  const options=(key:keyof Params,values:(string|number)[],label:string)=>values.length>0&&
    <label>{t(label)}<select value={input[key]??""} onChange={e=>change({[key]:key==="duration"?Number(e.target.value):e.target.value})}>
      {values.map(v=><option key={v} value={v}>{v}</option>)}</select></label>;
  const clear={size:undefined,resolution:undefined,aspectRatio:undefined,duration:undefined,videoOptions:undefined};
  const frames=videoOptions?.mode==="first_last_frame"?videoOptions:undefined;
  const previous=videoOptions?.mode==="extend"?videoOptions.previousVideoUrl:"";
  const editVideo=(options?:VideoOptions)=>change({videoOptions:options});
  const urlInput=(label:string,value:string,update:(url:string)=>void)=><label>{t(label)}
    <input type="url" maxLength={8192} spellCheck={false} placeholder="https://" value={value} onChange={e=>update(e.target.value.trim())}/>
  </label>;
  const links=board.edges.filter(e=>e.target===node.id);
  return <>
    <label>{t("billing")}
      <select value={group?.id??""} onChange={e=>{
        setGroup(+e.target.value);change({group:+e.target.value,model:undefined,...clear});
      }}><option disabled value="">{t("chooseGroup")}</option>
        {groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
      </select>
    </label>
    {!group&&groups.length>0&&!groups.some(g=>g.id===15)&&<p>{t("noDefault")}</p>}
    <label>{t("model")}<select value={model?.id??""} onChange={e=>change({model:e.target.value,group:group?.id,...clear})}>
      <option value="" disabled>{t("chooseModel")}</option>
      {models.map(m=><option key={m.id} value={m.id}>{m.id}{m.videoWorkflow==="extend"&&` · ${t("videoExtendMode")}`}</option>)}
    </select></label>
    {model&&<div className="va-params">
      {options("size",model.sizes,"size")}{options("aspectRatio",model.aspectRatios,"aspect")}
      {options("resolution",model.resolutions,"resolution")}{options("duration",model.durations,"duration")}
    </div>}
    {workflow==="extend"&&urlInput("videoPreviousUrl",previous,previousVideoUrl=>editVideo({mode:"extend",previousVideoUrl}))}
    {workflow==="first_last_frame"&&<>
      <button type="button" aria-pressed={!!frames} onClick={()=>editVideo(frames?undefined:{mode:"first_last_frame",firstFrameUrl:""})}>{t("videoFrameMode")}</button>
      {frames&&<>
        {urlInput("videoFirstUrl",frames.firstFrameUrl,firstFrameUrl=>editVideo({...frames,firstFrameUrl}))}
        {urlInput("videoLastUrl",frames.lastFrameUrl??"",lastFrameUrl=>editVideo({...frames,lastFrameUrl:lastFrameUrl||undefined}))}
      </>}
    </>}
    {videoOptions&&workflow!==videoOptions.mode&&<button onClick={()=>editVideo()}>{t("videoClearMode")}</button>}
    {links.length===0?<small>{t("inputHint")}</small>:links.map(e=>{
      const from=board.nodes.find(n=>n.id===e.source);
      const image=from?.data.asset??jobs.find(j=>j.id===from?.data.run)?.asset;
      return <div key={e.id} className="va-source">
        {image&&<Preview asset={image}/>}
        <span>{from?.data.kind==="prompt"?from.data.text||t("prompt"):t("reference")}</span>
        <button onClick={()=>disconnect(e.id)} title={t("disconnect")}><Unlink size={14}/></button>
      </div>;
    })}
    <label>{t(links.length?"extra":"prompt")}
      <textarea rows={3} maxLength={4000} placeholder={t("promptHint")} value={d.text} onChange={e=>change({text:e.target.value})}/>
    </label>
    {!isImage&&<label>{t("motion")}<select value="" onChange={e=>{
      const sentence=e.target.value;
      if(sentence&&!d.text.includes(sentence))change({text:[d.text.trim(),sentence].filter(Boolean).join("\n")});
    }}>
      <option value="">{t("motionAdd")}</option>
      {["push","pull","orbit","track","still"].map(key=><option key={key} value={t(key)}
        disabled={d.text.includes(t(key))||d.text.length+t(key).length>=4000}>{t(key)}</option>)}
    </select></label>}
    {prompt&&<button onClick={()=>bookmark(prompt)} disabled={prompt.length>4000}><Bookmark size={15}/>{t("savePrompt")}</button>}
    {model&&!videoOptions&&workflow!=="extend"&&model.maxRefs>0&&references.length<model.maxRefs&&<button onClick={importReference}>＋ {t("addRef")}</button>}
    {model&&<div className="va-cost">{t("fee")} · {price}</div>}
    {error&&<p>{error}</p>}
    {job&&["failed","uncertain","expired"].includes(job.status)&&<p className="va-error">{t(job.status==="failed"?job.error||job.status:job.status)}</p>}
    <button className="va-primary" disabled={locked||!!error||incomplete}
      onClick={()=>setConfirm({request,cost:price})}><Sparkles size={16}/>{t(incomplete?"running":job?"again":"generate")}</button>
    {confirm&&<Modal title={t("paid")} close={()=>setConfirm(null)}>
      <b>{group?.name}</b>
      <RequestSummary {...confirm} assets={assets}/>
      <p>{t(confirm.request.videoOptions?"videoPrivacy":"privacy")}</p>
      {job&&<p>{t("historyHint")}</p>}
      <div className="va-actions">
        <button onClick={()=>setConfirm(null)}>{t("cancel")}</button>
        <button className="va-primary" disabled={!!error||locked||incomplete||JSON.stringify(request)!==JSON.stringify(confirm.request)||confirm.cost!==price}
          onClick={()=>{
            if(submitting.current)return;
            submitting.current=true;
            setConfirm(null);
            change({group:request.group,model:request.model,...input});
            void studio.submit(board.id,node.id,confirm.request,price).finally(()=>{submitting.current=false});
          }}>{t("confirm")}</button>
      </div>
    </Modal>}
  </>;
}
const paramsOrEmpty=(model:MediaModel|undefined,data:Params):Params=>model?params(model,data):{};
