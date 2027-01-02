import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, type ReactNode } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import {
  Background, ReactFlow, ReactFlowProvider, useReactFlow, applyNodeChanges, applyEdgeChanges,
  type Edge, type OnNodesChange, type OnEdgesChange, type Connection
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowLeft, CirclePlus, Trash2, FolderOpen, Upload, History, Undo2, Redo2, Scan,
  Plus, Minus, Copy, Layers, RefreshCw, Bookmark, Boxes, SlidersHorizontal, Pencil, X, LayoutTemplate, Grid2X2 } from "lucide-react";
import type { Profile } from "../billing";
import { modelAuthorization } from "../modelPicker";
import { type MediaGroup, mediaGroups, publicMediaGroups } from "./catalog";
import { CreativeNode, Context, icons, Preview } from "./Nodes";
import { Generate, Modal, RequestSummary } from "./Generate";
import { Blueprints } from "./Blueprints.tsx";
import { Batch } from "./Batch";
import { Timeline } from "./Timeline";
import { Collection } from "./Collection";
import { Projects } from "./Projects";
import { Clapperboard, Folders, Library } from "lucide-react";
import { useChatStore, sessionKey } from "@/features/chat/store";
import { IS_MAC } from "@/lib/platform";
import { AudioTools } from "./AudioTools";
import { link, tile, duplicateSelection, newBoard, toggleFrame, mayConnect, pending, mediaError,
  type Studio, type Asset, type Tile, type TileData, type Board, type Job } from "./studio";
import "./copy";
import "./studio-copy";
import "./canvas.css";

const nodeTypes={creative:CreativeNode};
const panes={params:SlidersHorizontal,library:FolderOpen,history:History,prompts:Bookmark,models:Boxes};
const openAccountReauth=()=>{window.dispatchEvent(new CustomEvent("vand:open-account-center",{detail:{reauthorize:true}}))};
type Props={studio:Studio;profile:Profile;close:()=>void};
type Pane=keyof typeof panes;
export default function Canvas(props:Props){
  const {t}=useTranslation("vandCanvas");
  const modal=useRef<HTMLDialogElement>(null);
  const [ready,setReady]=useState(false);
  // The flow viewport must be measurable before its first fitView.
  useEffect(()=>{const el=modal.current!;el.showModal();setReady(true);return ()=>el.close()},[]);
  const {studio,profile}=props;
  const [groups,setGroups]=useState<MediaGroup[]>();
  const [previewGroups,setPreviewGroups]=useState<MediaGroup[]>([]);
  const [failure,setFailure]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [groupId,setGroup]=useState(15);
  const loadStatus=useStore(studio.state,s=>s.loadStatus);
  const loaded=loadStatus==="ready";
  useEffect(()=>{
    if(!loaded)return;
    let active=true;
    setFailure(false);
    setGroups(undefined);
    void invoke("vand_plaza").then(data=>{
      if(!active)return;
      const authorized=mediaGroups(data,profile);
      const preview=publicMediaGroups(data);
      setGroups(authorized);
      setPreviewGroups(preview);
      setGroup(current=>{
        if(authorized.some(g=>g.id===current))return current;
        if(authorized.length)return (authorized.find(g=>g.models.some(m=>m.canGenerate!==false))??authorized[0]).id;
        if(preview.some(g=>g.id===current))return current;
        return preview[0]?.id??15;
      });
    }).catch(()=>{if(active)setFailure(true)});
    return ()=>{active=false};
  },[loaded,profile,refresh]);
  const lib=useStore(studio.state,s=>s.lib);
  const board=lib.boards.find(b=>b.id===lib.current)!;
  return <dialog ref={modal} className="va-root" aria-label={t("title")} onCancel={e=>{e.preventDefault();props.close()}}>
    {!ready?null:!loaded?<div className="va-banner">
      <p role={loadStatus==="loading"?"status":"alert"}>{t(loadStatus==="loading"?"loadCanvas":loadStatus)}</p>
      <div className="va-actions">
        {loadStatus!=="loading"&&<button onClick={()=>void studio.hydrate()}>{t("retryLoad")}</button>}
        <button onClick={props.close}>{t("back")}</button>
      </div>
    </div>:
    <ReactFlowProvider key={board.id}>
      <Editor {...props} board={board} groups={groups??[]} previewGroups={previewGroups} groupId={groupId} setGroup={setGroup}
        reload={()=>setRefresh(n=>n+1)} status={failure?"catalogError":!groups?"loading":!groups.length?"noModels":""}/>
    </ReactFlowProvider>}
  </dialog>;
}
type EditorProps=Props&{board:Board;groups:MediaGroup[];previewGroups:MediaGroup[];groupId:number;setGroup:(id:number)=>void;reload:()=>void;status:string};
function Editor({profile,studio,board,groups,previewGroups,groupId,setGroup,close,reload,status}:EditorProps){
  const {t,i18n}=useTranslation("vandCanvas");
  const {t:movie}=useTranslation("vandTimeline");
  const {lib,error,saving,recovered,offline}=useStore(studio.state);
  const {jobs,imported}=lib;
  const [pane,setPane]=useState<Pane>("params");
  const [focus,setFocus]=useState(() => board.nodes.find(n=>["image","video","audio","music"].includes(n.data.kind))?.id);
  const [templates,showTemplates]=useState(false);
  const [panelOpen,openPanel]=useState<"timeline"|"library"|"projects">();
  const [batch,showBatch]=useState(false);
  const [preview,show]=useState<Asset>();
  const [remove,setRemove]=useState(false);
  const [warning,warn]=useState("");
  const [category,setCategory]=useState("image");
  const [folded,fold]=useState(()=>window.innerWidth<780);
  const [zoom,setZoom]=useState(board.view?.zoom??1);
  const selected=board.nodes.find(n=>n.id===focus);
  const canvas=useReactFlow<Tile,Edge>();
  const viewport=useRef<HTMLDivElement>(null);
  const initialWidth=useRef(0);
  const mounted=useRef(false);
  useLayoutEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false};
  },[]);
  useEffect(()=>{
    const el=viewport.current!;
    const resize=new ResizeObserver(entries=>{
      const width=entries[0]?.contentRect.width;
      if(!width)return;
      const previous=initialWidth.current;
      initialWidth.current=width;
      if((previous&&width<previous*.77)||(!previous&&width<660&&board.view)){
        void canvas.fitView({padding:.12,maxZoom:1.1});
      }
    });
    resize.observe(el);
    return ()=>resize.disconnect();
  },[canvas,board.id]);
  const undo=useRef<Board[]>([]),redo=useRef<Board[]>([]),clip=useRef<{board:Board;ids:string[]}>(),
    drag=useRef<Board>(),lastEdit=useRef({key:"",time:0});
  const assets=useMemo(()=>[...new Map([...imported,...jobs.flatMap(j=>j.tracks?.length?j.tracks:j.asset?[j.asset]:[])].map(a=>[a.id,a])).values()],[jobs,imported]);
  const catalogGroups=groups.length?groups:previewGroups;
  const catalogGroup=catalogGroups.find(g=>g.id===groupId)??catalogGroups[0];
  const previewOnly=!groups.length&&previewGroups.length>0;
  useEffect(()=>{
    if(!catalogGroup||catalogGroup.models.some(m=>m.kind===category))return;
    const firstKind=(["image","video","audio","music"] as const).find(k=>catalogGroup.models.some(m=>m.kind===k));
    if(firstKind)setCategory(firstKind);
  },[catalogGroup?.id]);
  const current=()=>studio.lib().boards.find(b=>b.id===board.id)!;
  function save(b:Board){
    const v=studio.lib();
    if(!mounted.current||v.current!==board.id)return;
    studio.save({...v,boards:v.boards.map(x=>x.id===board.id?b:x)});
  }
  async function moveView(move:()=>Promise<boolean>){
    if(!await move()||!mounted.current||studio.lib().current!==board.id)return;
    save({...current(),view:canvas.getViewport()});
  }
  function remember(b:Board){
    undo.current=[...undo.current.slice(-39),b];redo.current=[];
  }
  function editBoard(next:Board,coalesce=""){
    const prev=current();
    if(prev===next)return;
    if(!coalesce||lastEdit.current.key!==coalesce||Date.now()-lastEdit.current.time>650)remember(prev);
    lastEdit.current={key:coalesce,time:Date.now()};
    save(next);
  }
  function rewind(back:boolean){
    const stack=back?undo:redo, other=back?redo:undo, target=stack.current.pop();
    if(target){
      const b=current();
      other.current.push(b);
      // History edits the graph, never rewinds a paid task or its output.
      save({...target,view:b.view,archived:b.archived,favorite:b.favorite,nodes:target.nodes.map(n=>{
        const last=studio.lib().jobs.find(j=>j.node===n.id);
        return last?{...n,data:{...n.data,run:last.id}}:n;
      })});
    }
  }
  function change(id:string,patch:Partial<TileData>){
    const b=current();
    editBoard({...b,nodes:b.nodes.map(n=>n.id===id?{...n,data:{...n.data,...patch}}:n)},patch.text!==undefined?id:"");
  }
  const inspect=useCallback((id:string)=>{setFocus(id);setPane("params");fold(false)},[]);
  function center(){
    const r=viewport.current!.getBoundingClientRect();
    return canvas.screenToFlowPosition({x:r.left+r.width*.5-105,y:r.top+r.height*.5-110});
  }
  function append(nodes:Tile[],edges:Edge[]=[],focusId=nodes[nodes.length-1].id){
    const b=current();
    editBoard({...b,nodes:[...b.nodes.map(n=>({...n,selected:false})),...nodes.map(n=>({...n,selected:n.id===focusId}))],edges:[...b.edges,...edges]});
    inspect(focusId);
    requestAnimationFrame(()=>void canvas.fitView({duration:200,padding:.12,maxZoom:1.1}));
  }
  function add(kind:TileData["kind"],extra?:Partial<TileData>){
    const pos=center(),b=current();
    while(b.nodes.some(n=>!n.parentId&&Math.abs(n.position.x-pos.x)<250&&Math.abs(n.position.y-pos.y)<210))pos.x+=310;
    append([tile(kind,pos,extra)]);
  }
  function attach(asset:Asset){
    if(!asset.mime.startsWith("image/"))return;
    const pos=center(),ref=tile("asset",{x:pos.x-300,y:pos.y},{asset}),video=tile("video",pos);
    append([ref,video],[link(ref.id,video.id)]);
  }
  function storeFrame(asset:Asset,continueVideo:boolean){
    const v=studio.lib();
    studio.save({...v,imported:[asset,...v.imported.filter(a=>a.id!==asset.id)]});
    if(!viewport.current||v.current!==board.id)return;
    show(undefined);
    if(continueVideo)attach(asset);
    else add("asset",{asset});
  }
  function reference(asset:Asset,id:string){
    const node=current()?.nodes.find(n=>n.id===id);
    if(!node||!asset.mime.startsWith("image/")){warn("invalid");return}
    const pos=canvas.getInternalNode(id)?.internals.positionAbsolute??node.position;
    let y=pos.y+300;
    while(current().nodes.some(n=>Math.abs(n.position.x-(pos.x-315))<255&&Math.abs(n.position.y-y)<240))y+=270;
    const ref=tile("asset",{x:pos.x-315,y},{asset});
    append([ref],[link(ref.id,node.id)],id);
  }
  async function importMedia(forNode?:string){
    try{
      const asset=await invoke<Asset|null>("vand_media_import",{email:studio.email});
      if(!asset)return;
      const v=studio.lib();
      studio.save({...v,imported:[asset,...v.imported.filter(a=>a.id!==asset.id)]});
      if(!viewport.current||v.current!==board.id)return;
      if(forNode)reference(asset,forNode);else add("asset",{asset});
    }catch(e){warn(mediaError(e))}
  }
  async function download(asset:Asset){
    try{await invoke("vand_media_export",{email:studio.email,id:asset.id})}catch(e){warn(mediaError(e))}
  }
  const activeWorkspace = useChatStore((s) => {
    const candidate = s.active?.workspacePath ?? s.workspaces.find((w) => !w.path.startsWith("//wsl") && !w.path.startsWith("\\\\wsl"))?.path;
    return candidate && !candidate.startsWith("//wsl") && !candidate.startsWith("\\\\wsl") ? candidate : undefined;
  });
  async function sendToWorkspace(asset:Asset){
    if(!activeWorkspace)return;
    try{
      const saved=await invoke<{absolutePath:string;relativePath:string}>("vand_media_save_to_workspace",{
        email:studio.email,id:asset.id,workspace:activeWorkspace,
      });
      const chat=useChatStore.getState();
      const target=chat.active;
      if(target){
        const key=sessionKey(target.engine,target.sessionId,target.workspacePath);
        const existing=chat.drafts[key]??"";
        const mention=`@${saved.relativePath}`;
        const next=existing.trim()?`${existing.trimEnd()} ${mention} `:`${mention} `;
        chat.setDraft(key,next);
      }
      show(undefined);
      close();
    }catch(e){warn(mediaError(e))}
  }
  function restoreJob(job:Job){
    const {prompt,kind,references,...options}=job.request;
    const pos=center(),n=tile(kind,pos,job.local?{...job.local,engine:"local",text:prompt}:{...options,text:prompt});
    const refs=references.map(id=>assets.find(a=>a.id===id));
    if(refs.some(a=>!a)){warn("linkMissing");return}
    const list=refs.map((asset,i)=>tile("asset",{x:pos.x-320,y:pos.y+265*i},{asset}));
    append([...list,n],list.map(a=>link(a.id,n.id)));
  }
  function bookmark(text:string){
    if(!text.trim()||text.length>4000)return;
    const v=studio.lib();studio.save({...v,prompts:[text,...v.prompts.filter(p=>p!==text)]});
    setPane("prompts");
  }
  const ids=board.nodes.filter(n=>n.selected).map(n=>n.id);
  const selectedIds=ids.length?ids:focus?[focus]:[];
  function erase(nodeIds:string[],edgeIds:string[]){
    let b=current();
    for(const id of nodeIds)if(b.nodes.find(n=>n.id===id)?.data.kind==="group") b=toggleFrame(b,[id],"");
    editBoard({...b,nodes:b.nodes.filter(n=>!nodeIds.includes(n.id)),edges:b.edges.filter(e=>!nodeIds.includes(e.source)&&!nodeIds.includes(e.target)&&!edgeIds.includes(e.id))});
    if(focus&&nodeIds.includes(focus))setFocus(undefined);
  }
  const onNodesChange:OnNodesChange<Tile>=changes=>{
    if(!mounted.current||studio.lib().current!==board.id)return;
    const b=current(), nodes=applyNodeChanges(changes,b.nodes);
    if(changes.some(c=>c.type==="position"||c.type==="dimensions"&&c.resizing)){
      if(!drag.current)drag.current=b;
    }
    // Position samples are transient; persist one history entry per drag.
    const v=studio.lib();
    studio.state.setState({lib:{...v,boards:v.boards.map(x=>x.id===b.id?{...b,nodes}:x)}});
    if(changes.some(c=>c.type==="position"&&!c.dragging)&&drag.current){
      remember(drag.current);drag.current=undefined;save({...b,nodes});
    }
  };
  const onEdgesChange:OnEdgesChange<Edge>=changes=>{
    if(!mounted.current||studio.lib().current!==board.id)return;
    const b=current(),edges=applyEdgeChanges(changes,b.edges);
    if(changes.some(c=>c.type==="remove"))editBoard({...b,edges});else save({...b,edges});
  };
  function connect({source,target}:Connection){
    const b=current();
    if(mayConnect(b,source,target)){
      editBoard({...b,edges:[...b.edges,link(source,target)]});
      inspect(target);
    }
  }
  function makeBoard(){
    const b=newBoard(t("untitled")+" "+(lib.boards.length+1));
    const v=studio.lib();
    studio.save({...v,current:b.id,boards:[b,...v.boards]});
  }
  function deleteBoard(){
    const v=studio.lib();
    if(v.jobs.some(j=>j.board===board.id&&pending(j))){warn("busy");setRemove(false);return}
    const boards=v.boards.filter(b=>b.id!==board.id);
    if(!boards.length)boards.push(newBoard(t("untitled")));
    studio.save({...v,current:boards[0].id,boards});
  }
  function duplicate(){
    const b=duplicateSelection(current(),selectedIds);
    editBoard(b);setFocus(b.nodes.find(n=>n.selected)?.id);
  }
  function keys(e:React.KeyboardEvent){
    if((e.target as HTMLElement).closest("input,textarea,select,dialog.va-modal"))return;
    const key=e.key.toLowerCase(),cmd=e.metaKey||e.ctrlKey;
    if(cmd&&key==="z")rewind(!e.shiftKey);
    else if(cmd&&key==="y")rewind(false);
    else if(cmd&&key==="c"&&selectedIds.length)clip.current={board,ids:selectedIds};
    else if(cmd&&key==="v"&&clip.current){
      const data=clip.current,cloned=duplicateSelection(data.board,data.ids);
      const copies=cloned.nodes.slice(data.board.nodes.length);
      if(copies.length)append(copies,cloned.edges.slice(data.board.edges.length).filter(e=>[...copies,...board.nodes].some(n=>n.id===e.source)));
    }
    else if(cmd&&key==="d"&&selectedIds.length)duplicate();
    else if(key==="delete"||key==="backspace")erase(ids,board.edges.filter(e=>e.selected).map(e=>e.id));
    else return;
    e.preventDefault();e.stopPropagation();
  }
  const panel=(key:Pane)=>{fold(key===pane&&!folded);setPane(key)};
  const action=(name:string,icon:ReactNode,fn:()=>void,disabled=false)=><button aria-label={t(name)} title={t(name)} onClick={fn} disabled={disabled}>{icon}</button>;
  const waiting=jobs.filter(pending).length;
  const listSep=i18n.language.startsWith("zh")?"、":", ";
  const authorization=modelAuthorization(profile);
  const currentGroupNames=authorization.groups.length
    ?authorization.groups.map(g=>g.name)
    :profile.group_name?.trim()?[profile.group_name.trim()]:[];
  const statusText=status==="noModels"
    ?(authorization.requiresReauth
      ?t("reauthForModels")
      :currentGroupNames.length&&previewGroups.length
        ?t("noMediaGroupAuthorized",{
          current:currentGroupNames.join(listSep),
          available:previewGroups.slice(0,3).map(g=>g.name).join(listSep),
        })
        :t("noModels"))
    :status?t(status):"";
  const showStatus=status&&(status==="loading"
    ?<div className="va-source"><span>{statusText}</span>{action("refresh",<RefreshCw size={14}/>,reload,true)}</div>
    :<div className="va-status-card">
      <span>{statusText}</span>
      <div className="va-actions">
        {status==="noModels"&&<button type="button" className="va-primary" onClick={openAccountReauth}>{t("manageGroups")}</button>}
        <button type="button" onClick={reload}><RefreshCw size={14}/>{t("refresh")}</button>
      </div>
    </div>);
  const groupSelected=board.nodes.some(n=>selectedIds.includes(n.id)&&n.data.kind==="group");
  return <Context.Provider value={{studio,edit:(id,text)=>change(id,{text}),inspect,show,save:download,attach}}>
    <div className="va-shell" onKeyDown={keys}>
      {IS_MAC && <div className="va-drag" data-tauri-drag-region/>}
      <header className="va-header">
        {action("back",<ArrowLeft/>,close)}
        <strong>V&amp; Canvas</strong>
        <select aria-label={t("title")} value={board.id} onChange={e=>studio.save({...studio.lib(),current:e.target.value})}>
          {lib.boards.filter(b=>!b.archived||b.id===board.id).map(b=><option key={b.id} value={b.id}>{b.name||t("untitled")}</option>)}
        </select>
        <button aria-label={movie("projectList")} title={movie("projectList")} onClick={()=>openPanel("projects")}><Folders/></button>
        {action("newBoard",<CirclePlus/>,makeBoard)}
        {action("rename",<Pencil/>,()=>{fold(false);setPane("params");setFocus(undefined)})}
        {action("removeBoard",<Trash2/>,()=>setRemove(true))}
        <i className="va-header-sep" aria-hidden="true"/>
        <button className="va-blueprints" title={t("templates")} aria-label={t("templates")} onClick={()=>showTemplates(true)}>
          <LayoutTemplate/><span>{t("templates")}</span>
        </button>
        <button className="va-blueprints" title={movie("libraryOpen")} aria-label={movie("libraryOpen")} onClick={()=>openPanel("library")}>
          <Library/><span>{movie("libraryOpen")}</span>
        </button>
        <button className="va-blueprints vt-open" title={movie("cut")} aria-label={movie("cut")} onClick={()=>openPanel("timeline")}>
          <Clapperboard/><span>{movie("cut")}</span>
        </button>
        <div className="va-spacer"/>
        <small className="va-saved" role="status">{t(saving?"saving":error?"saveFailed":"saved")}</small>
        <button className="va-count" data-active={waiting>0||undefined} onClick={()=>panel("history")}><History/>{waiting||t("history")}</button>
      </header>
      {recovered&&<div className="va-banner" role="status">{t("recovered")}</div>}
      {error&&<div className="va-banner" role="alert">{t("saveError")}<button disabled={saving} onClick={()=>void studio.retrySave()}>{t("retrySave")}</button></div>}
      {warning&&<div className="va-banner" role="alert">{t(warning)}{action("close",<X/>,()=>warn(""))}</div>}
      {(status==="catalogError"||status==="noModels")&&<div className="va-banner" role={status==="catalogError"?"alert":"status"}>
        <span>{statusText}</span>
        <div className="va-actions">
          {status==="noModels"&&<button type="button" className="va-banner-primary" onClick={openAccountReauth}>{t("manageGroups")}</button>}
          {status==="noModels"&&previewGroups.length>0&&(folded||pane!=="models")&&
            <button type="button" onClick={()=>{fold(false);setPane("models")}}>{t("browseCatalog")}</button>}
          <button type="button" onClick={reload}><RefreshCw size={14}/>{t("refresh")}</button>
        </div>
      </div>}
      <div className="va-content">
        <div ref={viewport} className="va-viewport">
          <ReactFlow<Tile,Edge> nodes={board.nodes} edges={board.edges} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
            nodeTypes={nodeTypes} onConnect={connect} isValidConnection={e=>mayConnect(current(),e.source,e.target)}
            onNodeClick={(_,n)=>{setFocus(n.id);setPane("params")}}
            onPaneClick={()=>setFocus(undefined)} onMoveEnd={(event,view)=>{
              if(!mounted.current||studio.lib().current!==board.id)return;
              setZoom(view.zoom);
              // React Flow can emit a move on mount while fitting the restored board.
              if(event)save({...current(),view});
            }}
            fitView={!board.view} fitViewOptions={{padding:.13,maxZoom:1.12}} defaultViewport={board.view}
            minZoom={.12} maxZoom={2.25} deleteKeyCode={null} nodesConnectable nodesDraggable
            defaultEdgeOptions={{style:{stroke:"var(--va-wire)",strokeWidth:2}}}>
            <Background gap={19} size={1.2} color="var(--va-dot)"/>
          </ReactFlow>
          <div className="va-tools va-top">
            {(["prompt","image","video","audio","music"] as const).map(k=>{const Icon=icons[k];return <button key={k} aria-label={t(k)} title={t(k)} onClick={()=>add(k)}><Icon/><span>{t(k)}</span></button>})}
            {action("import",<Upload/>,()=>void importMedia())}
            <i/>
            {action(groupSelected?"ungroup":"group",<Layers/>,()=>editBoard(toggleFrame(current(),selectedIds,t("group"))),!selectedIds.length)}
            {action("duplicate",<Copy/>,duplicate,!selectedIds.length)}
            {action("remove",<Trash2/>,()=>erase(selectedIds,board.edges.filter(e=>e.selected).map(e=>e.id)),!selectedIds.length&&!board.edges.some(e=>e.selected))}
          </div>
          <div className="va-tools va-bottom">
            {action("undo",<Undo2/>,()=>rewind(true),!undo.current.length)}
            {action("redo",<Redo2/>,()=>rewind(false),!redo.current.length)}<i/>
            {action("zoomOut",<Minus/>,()=>void moveView(canvas.zoomOut))}<small>{Math.round(zoom*100)}%</small>
            {action("zoomIn",<Plus/>,()=>void moveView(canvas.zoomIn))}
            {action("fit",<Scan/>,()=>void moveView(()=>canvas.fitView({duration:200,padding:.14,maxZoom:1.1})))}
          </div>
          {!board.nodes.length&&<div className="va-empty-canvas">{t("emptyCanvas")}</div>}
        </div>
        {!folded&&<aside className="va-side">
          <header><b>{t(pane)}</b>{action("close",<X/>,()=>fold(true))}</header>
          <div className="va-body" key={pane==="params"?pane+focus:pane}>
            {pane==="params"&&<>
              {!selected?<><label>{t("boardName")}<input autoFocus maxLength={60} value={board.name}
                onChange={e=>editBoard({...current(),name:e.target.value},"name")}/></label><p>{t("pick")}</p><p>{t("referenceTip")}</p></>:
                selected.data.kind==="group"||selected.data.kind==="prompt"?<>
                  <label>{t(selected.data.kind)}<textarea rows={6} maxLength={4000} value={selected.data.text}
                    onChange={e=>change(selected.id,{text:e.target.value})}/></label>
                  {selected.data.kind==="prompt"&&<button disabled={!selected.data.text.trim()} onClick={()=>bookmark(selected.data.text)}>{t("savePrompt")}</button>}
                </>:selected.data.asset?<><Preview asset={selected.data.asset}/><button onClick={()=>download(selected.data.asset!)}>{t("export")}</button>{activeWorkspace&&<button onClick={()=>void sendToWorkspace(selected.data.asset!)}>{t("saveToWorkspace")}</button>}</>:
                selected.data.kind==="audio"||selected.data.kind==="music"?
                <AudioTools node={selected} board={board} jobs={jobs} groups={groups} status={status} reload={reload} change={patch=>change(selected.id,patch)}
                  disconnect={id=>erase([],[id])}/>:
                <>{showStatus}<Generate key={selected.id} node={selected} board={board} groups={groups} assets={assets} jobs={jobs} groupId={groupId} setGroup={setGroup}
                  change={patch=>change(selected.id,patch)} bookmark={bookmark} disconnect={id=>erase([],[id])} importReference={()=>void importMedia(selected.id)}/>
                  <button disabled={error||!!status} onClick={()=>showBatch(true)}><Grid2X2/>{t("batchOpen")}</button></>}
              {selected&&<button onClick={()=>erase([selected.id],[])}><Trash2/>{t("remove")}</button>}
            </>}
            {pane==="history"&&<>
              {!jobs.length&&!lib.directorRuns?.length&&<p>{t("empty")}</p>}
              {lib.directorRuns?.map(run=><div key={run.id} className="va-row">
                <div className="va-line"><b>{t("directorRun")}</b><small>{new Date(run.created).toLocaleString()}</small></div>
                <p className={run.status==="uncertain"?"va-error":""}>{t(run.status)}</p>
                <small>{run.request.model}</small>
              </div>)}
              {jobs.map(j=><div key={j.id} className="va-row">
                <div className="va-line"><b>{t(j.request.kind)}</b><small>{new Date(j.created).toLocaleString()}</small></div>
                <p className={["failed","expired","uncertain"].includes(j.status)?"va-error":""}>{t(offline.includes(j.id)?"reconnect":j.status==="failed"?j.error||j.status:j.status)}</p>
                {j.taskId&&<small>{j.taskId}</small>}
                <RequestSummary request={j.request} cost={j.cost} assets={assets}/>
                {j.tracks?.length?j.tracks.map((a,i)=><Preview key={i} asset={a}/>):j.asset&&<Preview asset={j.asset}/>}
                {offline.includes(j.id)&&<button onClick={()=>void studio.poll(j)}>{t("retry")}</button>}
                <button onClick={()=>restoreJob(j)}>{t("restore")}</button>
              </div>)}
            </>}
            {pane==="library"&&<>
              <button className="va-primary" onClick={()=>void importMedia()}><Upload/>{t("import")}</button>
              <p>{t("importHint")}</p>
              {assets.map(a=><div key={a.id} className="va-row"><Preview asset={a}/>
                <div className="va-actions"><button onClick={()=>add("asset",{asset:a})}>{t("add")}</button>
                <button onClick={()=>download(a)}>{t("export")}</button>
                {activeWorkspace&&<button onClick={()=>void sendToWorkspace(a)}>{t("saveToWorkspace")}</button>}</div></div>)}
            </>}
            {pane==="prompts"&&<>
              {!lib.prompts.length&&<p>{t("empty")}</p>}
              {lib.prompts.map((text,i)=><div key={i} className="va-row"><p>{text}</p>
                <div className="va-actions"><button onClick={()=>add("prompt",{text})}>{t("add")}</button>
              <button onClick={()=>{const v=studio.lib();studio.save({...v,prompts:v.prompts.filter(p=>p!==text)})}}>{t("remove")}</button></div></div>)}
            </>}
            {pane==="models"&&<>
              {showStatus}
              {previewOnly&&<p>{t("previewCatalogHint")}</p>}
              <label>{t("billing")}<select value={catalogGroup?.id??""} onChange={e=>setGroup(+e.target.value)}>
                <option value="" disabled>{t("chooseGroup")}</option>
                {catalogGroups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
              </select></label>
              {!catalogGroup&&catalogGroups.length>0&&<p>{t("noDefault")}</p>}
              <div className="va-categories">{["image","video","audio","music"].map(k=>
                <button key={k} aria-pressed={k===category} onClick={()=>setCategory(k)}>{t(k)}</button>)}</div>
              {catalogGroup&&!catalogGroup.models.some(m=>m.kind===category)&&<small>{t("empty")}</small>}
              {catalogGroup?.models.filter(m=>m.kind===category).map(m=><div className="va-row" key={m.id}><b>{m.id}</b>
                {m.canGenerate===true?
                  <button onClick={()=>add(m.kind,{model:m.id,group:catalogGroup.id})}>{t("add")}</button>:
                  <small>{t(previewOnly?"unauthorizedGroup":"catalogOnly")}</small>}</div>)}
              <button onClick={reload}><RefreshCw/>{t("refresh")}</button>
            </>}
          </div>
        </aside>}
        <nav className="va-nav">{(Object.keys(panes) as Pane[]).map(k=>{
          const Icon=panes[k];return <button key={k} title={t(k)} aria-pressed={!folded&&pane===k} onClick={()=>panel(k)}><Icon/><span>{t(k)}</span></button>;
        })}</nav>
      </div>
      {panelOpen==="timeline"&&<Timeline board={board} studio={studio} assets={assets} close={()=>openPanel(undefined)}
        save={(editList,key)=>editBoard({...current(),editList},key?"cut-"+key:"")}/>}
      {panelOpen==="projects"&&<Projects studio={studio} close={()=>openPanel(undefined)}/>}
      {panelOpen==="library"&&<Collection studio={studio} board={board} assets={assets} close={()=>openPanel(undefined)} append={append} origin={center()}/>}
      {templates&&<Blueprints profile={profile} studio={studio} close={()=>showTemplates(false)} onCreate={b=>{
        const v=studio.lib();
        studio.save({...v,current:b.id,boards:[b,...v.boards]});
      }}/>}
      {batch&&selected&&<Batch board={board} node={selected} groups={groups} groupId={groupId}
        assets={assets} close={()=>showBatch(false)}/>}
      {preview&&<Modal title={t("preview")} close={()=>show(undefined)}>
        <div className="va-large"><Preview large asset={preview} onFrame={storeFrame}/></div>
        <div className="va-actions">
          <button onClick={()=>download(preview)}>{t("export")}</button>
          {activeWorkspace&&<button className="va-primary" onClick={()=>void sendToWorkspace(preview)}>{t("saveToWorkspace")}</button>}
        </div>
      </Modal>}
      {remove&&<Modal title={t("removeBoard")} close={()=>setRemove(false)}><p>{t("confirmDelete")}</p>
        <div className="va-actions"><button onClick={()=>setRemove(false)}>{t("cancel")}</button>
          <button className="va-primary" onClick={deleteBoard}>{t("remove")}</button></div></Modal>}
    </div>
  </Context.Provider>;
}
