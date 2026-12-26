import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { useStore } from "zustand";
import { ArrowLeft, ArrowRight, Captions, Clapperboard, Download, Film, Mic, Music, Play, Plus, Trash2, Upload } from "lucide-react";
import { Modal } from "./Generate";
import { Preview } from "./Nodes";
import type { Asset, Board, Studio } from "./studio";
import { addClip, boardShots, checkList, emptyEdit, layout, MAX_CLIPS, moveClip, timeLabel, type Clip, type EditList, type Lane } from "./timeline-core";
import "./timeline-copy";
import "./timeline.css";

const icons={picture:Film,voice:Mic,bed:Music,caption:Captions};
const lanes=Object.keys(icons) as Lane[];
const ext=(asset:Asset)=>asset.mime.split("/")[1].toUpperCase();
function Numeric({label,value,onChange,max}:{label:string;value:number;onChange:(n:number)=>void;max:number}){
  return <label>{label}<input type="number" min={0} step="any" max={max} value={+value.toFixed(4)}
    onChange={e=>onChange(Math.max(0,Math.min(max,Number(e.target.value))))}/></label>;
}

type Props={studio:Studio;board:Board;assets:Asset[];close:()=>void;save:(edit:EditList,key?:string)=>void};
export function Timeline({studio,board,assets,close,save}:Props){
  const {t}=useTranslation("vandTimeline");
  const {lib:{jobs},error}=useStore(studio.state);
  const list=board.editList??emptyEdit(),plan=layout(list);
  const [focus,select]=useState<string>(),[source,choose]=useState<string>();
  const [voice,setVoice]=useState<Lane>("voice");
  const [progress,setProgress]=useState<number>(),[message,notice]=useState("");
  const [preview,show]=useState(""),[playhead,seek]=useState(0);
  const operation=useRef<AbortController>();
  const busy=progress!==undefined;
  const selected=plan.clips.find(c=>c.id===focus)??plan.clips[0];
  const asset=assets.find(a=>a.id===selected?.asset);
  const current=assets.find(a=>a.id===source)??assets[0];
  const issue=checkList(list,assets);
  const length=Math.max(1,plan.seconds,...plan.clips.map(c=>c.start+c.seconds));
  useEffect(()=>()=>operation.current?.abort(),[]);
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview)},[preview]);
  function update(next:EditList,key?:string){
    show("");seek(0);notice("");save(next,key);
  }
  function patch(change:Partial<Clip>){
    update({...list,clips:list.clips.map(c=>c.id===selected.id?{...c,...change}:c)},selected.id);
  }
  function append(clips:Clip[]){
    if(list.clips.length+clips.length>MAX_CLIPS){notice("clipLimit");return}
    update({...list,clips:[...list.clips,...clips]});
    select(clips[0].id);
  }
  async function run(task:(signal:AbortSignal)=>Promise<void>){
    if(operation.current)return;
    const controller=new AbortController();
    operation.current=controller;notice("");setProgress(-1);
    try{await task(controller.signal)}
    catch(err){
      const code=err instanceof Error?err.message:String(err);
      const known=["encoder","aac","decode","captionLong","trimError","noShots","clipLimit","writeError"];
      notice(controller.signal.aborted?"cancelled":known.includes(code)?code:code.startsWith("media_")?"writeError":"cutFailed");
    }finally{operation.current=undefined;setProgress(undefined)}
  }
  function add(items:Asset[]|null){
    void run(async signal=>{
      if(!items){
        const file=await invoke<Asset|null>("vand_media_import",{email:studio.email});
        if(!file||signal.aborted)return;
        const lib=studio.lib();
        studio.save({...lib,imported:[file,...lib.imported.filter(a=>a.id!==file.id)]});
        choose(file.id);items=[file];
      }
      if(!items.length)throw Error("noShots");
      if(items.length+list.clips.length>MAX_CLIPS)throw Error("clipLimit");
      const clips:Clip[]=[];
      for(const a of items){
        const duration=a.mime.startsWith("image/")?3:await (await import("./timeline-render")).probe(studio.email,a);
        if(signal.aborted)return;
        const job=jobs.find(j=>j.asset?.id===a.id||j.tracks?.some(track=>track.id===a.id));
        clips.push(addClip(a,voice,duration,0,job?.request.prompt.slice(0,60)??""));
      }
      append(clips);
    });
  }
  function render(draft:boolean){
    void run(async signal=>{
      setProgress(0);show("");seek(0);
      const engine=await import("./timeline-render");
      const result=await engine.renderMovie(studio.email,list,assets,draft,signal,setProgress);
      if(signal.aborted)return;
      if(result===true)notice("completeCut");
      else if(result)show(URL.createObjectURL(result));
    });
  }
  function addCaption(){
    const start=plan.clips.reduce((end,c)=>c.lane==="caption"?Math.max(end,c.start+c.seconds):end,0);
    append([addClip(undefined,"caption",Math.min(3,Math.max(.25,plan.seconds-start)),start)]);
  }
  const clipName=(clip:Clip)=>{
    const a=assets.find(a=>a.id===clip.asset);
    return clip.text|| (a?ext(a)+" · "+a.id.slice(0,6):t(clip.lane));
  };
  return <Modal title={t("cut")+" · "+board.name} close={()=>{if(operation.current)operation.current.abort();else close()}}>
    <div className="vt-editor">
      <fieldset disabled={busy}>
        <div className="vt-bar">
          <button onClick={()=>add(null)}><Upload/>{t("cutImport")}</button>
          <button onClick={()=>add(boardShots(board,jobs))}><Clapperboard/>{t("addAll")}</button>
          {current&&<>
            <select aria-label={t("source")} value={current.id} onChange={e=>choose(e.target.value)}>
              {assets.map(a=><option key={a.id} value={a.id}>{ext(a)} · {a.id.slice(0,7)} {jobs.find(j=>j.asset?.id===a.id)?.request.prompt.slice(0,24)}</option>)}
            </select>
            {current.mime.startsWith("audio/")&&<select aria-label={t("voice")} value={voice} onChange={e=>setVoice(e.target.value as Lane)}>
              <option value="voice">{t("voice")}</option><option value="bed">{t("bed")}</option>
            </select>}
            <button onClick={()=>add([current])}><Plus/>{t("addSource")}</button>
          </>}
          <button onClick={addCaption}><Captions/>{t("captionAdd")}</button>
        </div>
        <div className="vt-work">
          <div className="vt-player">
            {preview?<video src={preview} controls playsInline onTimeUpdate={e=>seek(e.currentTarget.currentTime)}/>:
              asset?<Preview key={asset.id} asset={asset} large/>:
              <span>{selected?.text||t("emptyCut")}</span>}
          </div>
          <div className="vt-settings">
            <div className="vt-bar"><select aria-label={t("ratio")} value={list.ratio}
              onChange={e=>update({...list,ratio:e.target.value as EditList["ratio"]})}>
              <option>16:9</option><option>9:16</option><option>1:1</option>
            </select><strong>{timeLabel(plan.seconds)}</strong><small> / 02:00</small></div>
            {selected&&<>
              <div className="vt-bar"><b>{t(selected.lane)}</b>
                {selected.lane==="picture"&&([-1,1] as const).map(d=>{
                  const next=moveClip(list,selected.id,d);
                  return <button key={d} disabled={list===next} aria-label={t(d<0?"leftCut":"rightCut")}
                    onClick={()=>update(next)}>{d<0?<ArrowLeft/>:<ArrowRight/>}</button>;
                })}
                {["voice","bed"].includes(selected.lane)&&<select aria-label={t("voice")} value={selected.lane}
                  onChange={e=>patch({lane:e.target.value as Lane})}>
                  <option value="voice">{t("voice")}</option><option value="bed">{t("bed")}</option>
                </select>}
                <button aria-label={t("removeCut")} onClick={()=>update({...list,clips:list.clips.filter(c=>c.id!==selected.id)})}><Trash2/></button>
              </div>
              {selected.lane==="caption"&&<textarea aria-label={t("captionText")} placeholder={t("captionText")} maxLength={120}
                value={selected.text} onChange={e=>patch({text:e.target.value})}/>}
              <div className="vt-fields">
                {selected.lane!=="picture"&&<Numeric label={t("begin")} max={120} value={list.clips.find(c=>c.id===selected.id)!.start} onChange={start=>patch({start})}/>}
                <Numeric label={t("duration")} max={120} value={list.clips.find(c=>c.id===selected.id)!.seconds} onChange={seconds=>patch({seconds})}/>
                {asset&&!asset.mime.startsWith("image/")&&<>
                  <Numeric label={t("trim")} max={86400} value={selected.trim} onChange={trim=>patch({trim})}/>
                  <Numeric label={t("volume")} max={150} value={selected.gain} onChange={gain=>patch({gain})}/>
                </>}
              </div>
            </>}
          </div>
        </div>
        <div className="vt-tracks">
          <div/><div className="vt-ruler">{[0,1,2,3,4].map(i=><small key={i}>{timeLabel(i*length/4)}</small>)}</div>
          {lanes.map(lane=>{
            const Icon=icons[lane],items=plan.clips.filter(c=>c.lane===lane);
            const ends:number[]=[];
            const rows=items.map(c=>{
              const row=ends.findIndex(end=>end<=c.frame);
              const level=row<0?ends.length:row;
              ends[level]=c.frame+c.frames;
              return <button className={"vt-"+lane} key={c.id} title={clipName(c)} aria-pressed={selected?.id===c.id}
                style={{left:c.start/length*100+"%",width:c.seconds/length*100+"%",top:level*36}}
                onClick={()=>{select(c.id);show("");seek(0)}}><span>{clipName(c)}</span></button>;
            });
            return <div key={lane} className="vt-track"><span><Icon size={15}/>{t(lane)}</span>
              <div style={{height:Math.max(1,ends.length)*36}}>{rows}
                {preview&&<i style={{left:playhead/length*100+"%"}}/>}</div></div>;
          })}
        </div>
      </fieldset>
      <small>{t("cutHint")}</small>
      <div className="vt-bar vt-footer">
        {busy?<><progress max={100} value={progress!<0?undefined:progress}/><span>{progress!<0?t("loadingCut"):progress+"%"}</span>
          <button onClick={()=>operation.current?.abort()}>{t("stopCut")}</button></>:<>
          {error&&<span className="va-error" role="alert">{t("cutLost")}</span>}
          {(message||issue)&&<span role="status" className={message==="completeCut"?"":"va-error"}>{t(message||issue!)}</span>}
          <div className="va-spacer"/>
          <button disabled={!!issue} onClick={()=>render(true)}><Play/>{t("previewCut")}</button>
          <button className="va-primary" disabled={!!issue} onClick={()=>render(false)}><Download/>{t("exportCut")}</button>
        </>}
      </div>
    </div>
  </Modal>;
}
