import { useContext, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cloud, HardDrive, RefreshCw, Sparkles, Unlink } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { IS_WINDOWS } from "@/lib/platform";
import { Context, Preview } from "./Nodes";
import { PatternEditor } from "./PatternEditor";
import { normalizePattern, renderPattern } from "./pattern";
import { Modal, RequestSummary } from "./Generate";
import { capture } from "./capture";
import { estimate, type MediaGroup } from "./catalog";
import { inputs, pending, type Asset, type Board, type Job, type Request, type Tile, type TileData } from "./studio";

type Voice = {id:string; name:string; lang:string};
type Props = {
  node:Tile; board:Board; jobs:Job[]; groups:MediaGroup[]; status:string; reload:()=>void;
  change:(data:Partial<TileData>)=>void; disconnect:(id:string)=>void;
};
const voices = ["alloy","aria","coral","nova","shimmer","sage","echo","helio","onyx","fable"];

export function AudioTools({node,board,jobs,groups,status,reload,change,disconnect}:Props) {
  const {studio,save}=useContext(Context);
  const {t,i18n}=useTranslation("vandCanvas");
  const [installed,setInstalled]=useState<Voice[]>();
  const [failed,setFailed]=useState(false);
  const [attempt,refresh]=useState(0);
  const [confirm,review]=useState<{request:Request; cost:string}>();
  const submitting=useRef(false);
  const {email}=studio, d=node.data;
  const music=d.kind==="music";
  const kind=music?"music":"audio";
  const canLocal=music||IS_WINDOWS;
  const local=canLocal&&d.engine==="local";
  const group=groups.find(g=>g.id===15);
  const models=group?.models.filter(m=>m.kind===kind&&m.canGenerate===true)??[];
  const model=d.model?models.find(m=>m.id===d.model):models.find(m=>m.id==="suno-v6")??models[0];
  const {prompt,missing}=inputs(board,node,jobs);
  const job=jobs.find(j=>j.id===d.run);
  const storageError=useStore(studio.state,s=>s.error);
  const running=jobs.some(j=>j.node===node.id&&pending(j));
  const busy=storageError||running;
  const max=music?3000:1000;
  const count=Array.from(prompt).length;
  const audioOptions=music?{instrumental:d.audioOptions?.instrumental??true}:
    {voice:d.audioOptions?.voice??"alloy",format:d.audioOptions?.format??"mp3"};
  const request:Request={model:model?.id??"",kind,group:15,prompt,references:[],audioOptions};
  const cost=model?estimate(model,request,i18n.language.startsWith("zh")?"zh":"en"):"";
  const pattern=normalizePattern(d.pattern);
  const isSilent=!pattern.volume||!pattern.tracks.some(s=>s.enabled&&s.volume&&s.steps.some(Boolean));
  const rate=d.rate??1;
  const voice=d.voice??"";
  const issue=local&&music?(isSilent?"emptyPattern":""):
    missing?"invalid":!prompt?"noPrompt":count>max?"audioLength":
    local?(failed||!installed?.length||voice&&!installed.some(v=>v.id===voice)?"speechError":""):
    status||(!group?"noDefault":d.group!=null&&d.group!==15?"unavailable":!model?"unavailableKind":"");
  useEffect(()=>{
    if(!local||music)return;
    let active=true;
    setFailed(false);setInstalled(undefined);
    void invoke<Voice[]>("vand_media_voices",{email}).then(result=>{
      if(active)setInstalled(result);
    }).catch(()=>{if(active)setFailed(true)});
    return ()=>{active=false};
  },[local,music,email,attempt]);

  function render(){
    if(busy||issue||!local)return;
    const settings=music?{pattern}:{voice,rate};
    const label=music?t("beatName")+" · "+pattern.bpm+" BPM":
      (installed?.find(v=>v.id===voice)?.name??t("defaultVoice"))+" · "+rate+"×";
    void studio.renderLocal(board.id,node.id,kind,prompt,label,settings,()=>music?
      capture(email,renderPattern(pattern)):
      invoke<Asset>("vand_media_speech",{email,text:prompt,voice,rate}));
  }
  return <>
    {canLocal&&<div className="va-engine">
      <button aria-pressed={!local} onClick={()=>change({engine:"cloud"})}><Cloud/>{t("cloud")}</button>
      <button aria-pressed={local} onClick={()=>change({engine:"local"})}><HardDrive/>{t("device")}</button>
    </div>}
    {local?<p>{t("offlineHelp")}</p>:<>
      <div className="va-line"><small>{t("billing")}</small><b>{group?.name??t("unavailable")}</b>
        <button title={t("refresh")} aria-label={t("refresh")} disabled={status==="loading"} onClick={reload}><RefreshCw/></button>
      </div>
      <label>{t("model")}<select value={model?.id??""} onChange={e=>change({model:e.target.value,group:15})}>
        <option value="" disabled>{t("chooseModel")}</option>
        {models.map(m=><option key={m.id} value={m.id}>{m.id}</option>)}
      </select></label>
      {music?<label>{t("trackMode")}<select value={audioOptions.instrumental?"instrumental":"standard"}
        onChange={e=>change({audioOptions:{instrumental:e.target.value==="instrumental"}})}>
        <option value="instrumental">{t("instrumental")}</option>
        <option value="standard">{t("standard")}</option>
      </select></label>:<div className="va-params">
        <label>{t("voice")}<select value={audioOptions.voice} onChange={e=>change({audioOptions:{...audioOptions,voice:e.target.value}})}>
          {voices.map(v=><option key={v}>{v}</option>)}</select></label>
        <label>{t("format")}<select value={audioOptions.format} onChange={e=>change({audioOptions:{...audioOptions,format:e.target.value==="mp3"?"mp3":"wav"}})}>
          <option value="mp3">MP3</option><option value="wav">WAV</option></select></label>
      </div>}
    </>}
    {board.edges.filter(e=>e.target===node.id).map(e=><div className="va-source" key={e.id}>
      <span>{board.nodes.find(n=>n.id===e.source)?.data.text||t("prompt")}</span>
      <button onClick={()=>disconnect(e.id)} title={t("disconnect")}><Unlink/></button>
    </div>)}
    <label>{music?t("musicBrief"):t("spoken")}
      <textarea rows={4} maxLength={max*2} placeholder={t(music?"musicHint":"spokenHint")} value={d.text}
        onChange={e=>change({text:e.target.value})}/>
    </label>
    {(!local||!music)&&<small>{count} / {max}</small>}
    {local&&(music?<PatternEditor pattern={d.pattern} prompt={prompt} change={pattern=>change({pattern})}/>:<>
      <label>{t("voice")}<select disabled={!installed?.length} value={voice} onChange={e=>change({voice:e.target.value})}>
        <option value="">{t("defaultVoice")}</option>
        {installed?.map(v=><option key={v.id} value={v.id}>{v.name} · {v.lang}</option>)}
      </select></label>
      <label>{t("rate")} · {rate}×<input type="range" min={0.5} max={2} step={0.1} value={rate}
        onChange={e=>change({rate:e.target.valueAsNumber})}/></label>
      {issue==="speechError"&&<button onClick={()=>refresh(n=>n+1)}>{t("retry")}</button>}
    </>)}
    {!local&&model&&<div className="va-cost">{t("fee")} · {cost}</div>}
    {issue&&<p>{t(issue==="speechError"&&!installed&&!failed?"loading":issue)}</p>}
    {!local&&!group&&status!=="loading"&&status!=="catalogError"&&
      <button type="button" onClick={()=>window.dispatchEvent(new CustomEvent("vand:open-account-center",{detail:{reauthorize:true}}))}>
        {t("manageGroups")}
      </button>}
    {job&&["failed","expired","uncertain"].includes(job.status)&&
      <p className="va-error">{t(job.error||job.status)}</p>}
    <button className="va-primary" disabled={busy||!!issue} onClick={()=>local?render():review({request,cost})}>
      <Sparkles/>{t(running?"running":local?"renderWav":"generate")}</button>
    {job?.asset&&(job.tracks?.length?job.tracks:[job.asset]).map((a,i)=><div className="va-row" key={i}>
      <b>{t("audio")} {i+1}</b><Preview asset={a}/>
      <button onClick={()=>save(a)}>{t("export")}</button>
    </div>)}
    {confirm&&<Modal title={t("paid")} close={()=>review(undefined)}>
      <b>{group?.name}</b>
      <RequestSummary {...confirm} assets={[]}/>
      <p>{t("audioPrivacy")}</p>
      {job&&<p>{t("historyHint")}</p>}
      <div className="va-actions">
        <button onClick={()=>review(undefined)}>{t("cancel")}</button>
        <button className="va-primary" disabled={busy||local||!!issue||cost!==confirm.cost||
          JSON.stringify(request)!==JSON.stringify(confirm.request)} onClick={()=>{
          if(submitting.current)return;
          submitting.current=true;
          review(undefined);
          change({model:request.model,group:15,audioOptions});
          void studio.submit(board.id,node.id,confirm.request,confirm.cost).finally(()=>{submitting.current=false});
        }}>{t("confirm")}</button>
      </div>
    </Modal>}
  </>;
}
