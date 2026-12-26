import { createContext, memo, useContext, useEffect, useRef, useState } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "zustand";
import { Type, Film, Images, Layers, ImagePlus, Download, Scan, Play, LoaderCircle, Music2, AudioLines } from "lucide-react";
import { pending, mediaError, type Asset, type Studio, type Tile } from "./studio";
import { capture, videoFrame } from "./capture";

export const Context=createContext<{
  studio:Studio; edit:(id:string,text:string)=>void; inspect:(id:string)=>void;
  show:(a:Asset)=>void; attach:(a:Asset)=>void; save:(a:Asset)=>void;
}>(null!);

export function Preview({asset,large=false,onFrame}:{asset:Asset;large?:boolean;onFrame?:(asset:Asset,next:boolean)=>void}){
  const {studio,show}=useContext(Context),{t}=useTranslation("vandCanvas");
  const [uri,setUri]=useState(""),[failed,setFailed]=useState(false);
  const player=useRef<HTMLVideoElement>(null);
  const video=asset.mime.startsWith("video/");
  const audio=asset.mime.startsWith("audio/");
  const [busy,setBusy]=useState(false), [error,setError]=useState("");
  const [ready,setReady]=useState(false);
  async function extract(next:boolean){
    const el=player.current;
    if(!el||busy||!onFrame)return;
    setBusy(true);setError("");
    try {
      const bytes=await videoFrame(el);
      if(player.current!==el)return;
      const frame=await capture(studio.email,bytes);
      if(player.current===el)onFrame(frame,next);
    }catch(err){setError(mediaError(err))}
    finally{setBusy(false)}
  }
  function seek(last:boolean){
    const el=player.current;
    if(!el||!Number.isFinite(el.duration))return;
    el.pause();
    el.currentTime=last?Math.max(0,el.duration-0.001):0;
  }
  useEffect(()=>{
    let disposed=false,url="";
    setUri("");setFailed(false);
    if((video||audio)&&!large)return;
    void invoke<ArrayBuffer>("vand_media_read",{email:studio.email,id:asset.id}).then(bytes=>{
      if(disposed)return;
      url=URL.createObjectURL(new Blob([bytes],{type:asset.mime}));
      setUri(url);
    }).catch(()=>{if(!disposed)setFailed(true)});
    return ()=>{disposed=true;if(url)URL.revokeObjectURL(url)};
  },[asset.id,asset.mime,large,studio.email,video,audio]);
  if(failed)return <small>{t("readError")}</small>;
  if(large&&audio&&uri)return <audio src={uri} controls onError={()=>setFailed(true)}/>;
  if(large&&video&&uri)return <>
    <video ref={player} src={uri} controls playsInline onError={()=>setFailed(true)} onLoadedData={()=>setReady(true)}
      onSeeking={()=>setReady(false)} onSeeked={()=>setReady(true)}/>
    {onFrame&&<div className="va-actions va-frames">
      <button disabled={!ready||busy} onClick={()=>seek(false)}>{t("firstFrame")}</button>
      <button disabled={!ready||busy} onClick={()=>seek(true)}>{t("lastFrame")}</button>
      <button disabled={!ready||busy} onClick={()=>void extract(false)}>{t("saveFrame")}</button>
      <button className="va-primary" disabled={!ready||busy} onClick={()=>void extract(true)}>{t("nextShot")}</button>
    </div>}
    {error&&<p className="va-error" role="alert">{t(error)}</p>}
  </>;
  const media=uri?<img src={uri} alt={t("image")} onError={()=>setFailed(true)}/>:
    (video||audio)&&!large?<><Play size={22}/>{audio?asset.mime==="audio/wav"?"WAV":"MP3":t("video")} · {(asset.bytes/1048576).toFixed(2)} MB</>:<LoaderCircle className="animate-spin" size={16}/>;
  return large?<>{media}</>:<button className="va-preview nodrag" onClick={()=>show(asset)} title={t("preview")}>{media}</button>;
}

export const icons={prompt:Type,image:ImagePlus,video:Film,audio:AudioLines,music:Music2,asset:Images,group:Layers};

export const CreativeNode=memo(function CreativeNode({id,data,selected}:NodeProps<Tile>){
  const {studio,edit,inspect,save,attach}=useContext(Context);
  const {t}=useTranslation("vandCanvas");
  const job=useStore(studio.state,s=>data.run?s.lib.jobs.find(j=>j.id===data.run):undefined);
  const disconnected=useStore(studio.state,s=>s.offline.includes(data.run??""));
  const {kind}=data,Icon=icons[kind];
  const asset=data.asset??job?.asset;
  const generates=kind==="image"||kind==="video"||kind==="audio"||kind==="music";
  if(kind==="group")return <div className="va-frame"><Layers size={15}/>{data.text}</div>;
  return <div className={"va-node va-"+kind+(selected?" va-selected":"")}>
    {generates&&<Handle type="target" position={Position.Left}/>}
    <div className="va-node-head"><Icon size={16}/><b>{t(kind)}</b>
      {generates&&<small>{job?t(disconnected?"reconnect":job.status):t("ready")}</small>}
    </div>
    {kind==="prompt"?<textarea aria-label={t("prompt")} maxLength={4000} rows={6} className="nodrag nowheel" value={data.text}
      onChange={e=>edit(id,e.target.value)} onFocus={()=>inspect(id)} placeholder={t("promptHint")}/>:
      asset?<Preview key={asset.id} asset={asset}/>:<button className="va-empty nodrag" onClick={()=>inspect(id)}>
        {job&&pending(job)?<LoaderCircle size={25} className="animate-spin"/>:<Icon size={25}/>}
        <span>{job?t(disconnected?"reconnect":job.error||job.status):t("params")}</span>
      </button>}
    <div className="va-node-bottom">
      {asset&&<><button className="nodrag" title={t("export")} onClick={()=>save(asset)}><Download size={15}/></button>
        {asset.mime.startsWith("image/")&&<button className="nodrag" title={t("useImage")} onClick={()=>attach(asset)}><Film size={15}/></button>}</>}
      <button className="nodrag" onClick={()=>inspect(id)}><Scan size={14}/><span>{job?.request.model||data.model||t(kind==="prompt"?"savePrompt":generates?"params":"preview")}</span></button>
    </div>
    {(kind==="prompt"||kind==="image"||data.asset?.mime.startsWith("image/"))&&<Handle type="source" position={Position.Right}/>}
  </div>;
});
