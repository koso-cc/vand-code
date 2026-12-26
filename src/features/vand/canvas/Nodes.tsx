import { createContext, memo, useContext, useEffect, useRef, useState } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "zustand";
import { Type, Film, Images, Layers, ImagePlus, Download, Scan, Play, LoaderCircle } from "lucide-react";
import { pending, type Asset, type Studio, type Tile } from "./studio";

export const Context=createContext<{
  studio:Studio; edit:(id:string,text:string)=>void; inspect:(id:string)=>void;
  show:(a:Asset)=>void; attach:(a:Asset)=>void; save:(a:Asset)=>void;
}>(null!);

export function Preview({asset,large=false}:{asset:Asset;large?:boolean}){
  const {studio,show}=useContext(Context),{t}=useTranslation("vandCanvas");
  const [uri,setUri]=useState(""),[failed,setFailed]=useState(false);
  const player=useRef<HTMLVideoElement>(null);
  const video=asset.mime.startsWith("video/");
  useEffect(()=>{
    let disposed=false,url="";
    setUri("");setFailed(false);
    if(video&&!large)return;
    void invoke<ArrayBuffer>("vand_media_read",{email:studio.email,id:asset.id}).then(bytes=>{
      if(disposed)return;
      url=URL.createObjectURL(new Blob([bytes],{type:asset.mime}));
      setUri(url);
    }).catch(()=>{if(!disposed)setFailed(true)});
    return ()=>{disposed=true;if(url)URL.revokeObjectURL(url)};
  },[asset.id,asset.mime,large,studio.email,video]);
  if(failed)return <small>{t("readError")}</small>;
  if(large&&video&&uri)return <video ref={player} src={uri} controls playsInline onError={()=>setFailed(true)}/>;
  const media=uri?<img src={uri} alt={t("image")} onError={()=>setFailed(true)}/>:
    video&&!large?<><Play size={22}/>{t("video")} · {(asset.bytes/1048576).toFixed(1)} MB</>:<LoaderCircle className="animate-spin" size={16}/>;
  return large?<>{media}</>:<button className="va-preview nodrag" onClick={()=>show(asset)} title={t("preview")}>{media}</button>;
}

export const icons={prompt:Type,image:ImagePlus,video:Film,asset:Images,group:Layers};

export const CreativeNode=memo(function CreativeNode({id,data,selected}:NodeProps<Tile>){
  const {studio,edit,inspect,save,attach}=useContext(Context);
  const {t}=useTranslation("vandCanvas");
  const job=useStore(studio.state,s=>data.run?s.lib.jobs.find(j=>j.id===data.run):undefined);
  const disconnected=useStore(studio.state,s=>s.offline.includes(data.run??""));
  const {kind}=data,Icon=icons[kind];
  const asset=data.asset??job?.asset;
  const generates=kind==="image"||kind==="video";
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
