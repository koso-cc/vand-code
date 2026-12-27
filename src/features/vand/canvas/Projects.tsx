import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { Star, Archive, ArchiveRestore, Copy } from "lucide-react";
import { Modal } from "./Generate";
import { duplicateSelection, uid, type Board, type Studio } from "./studio";
import "./timeline-copy";

export function Projects({studio,close}:{studio:Studio;close:()=>void}){
  const {t}=useTranslation("vandTimeline");
  const {lib}=useStore(studio.state);
  const [search,query]=useState(""),[filter,scope]=useState("allBoards");
  const boards=lib.boards.filter(b=>(filter==="showArchive"?b.archived:!b.archived&&(filter!=="showFavorites"||b.favorite))
    &&b.name.toLowerCase().includes(search.trim().toLowerCase()));
  function change(id:string,patch:Pick<Partial<Board>,"archived"|"favorite">){
    const v=studio.lib();
    studio.save({...v,boards:v.boards.map(b=>b.id===id?{...b,...patch}:b)});
  }
  function copy(b:Board){
    const v=studio.lib();
    const all=duplicateSelection(b,b.nodes.map(n=>n.id),0);
    const nodes=all.nodes.slice(b.nodes.length);
    const next={...b,id:uid(),name:(b.name||t("untitled"))+" (2)",archived:false,favorite:false,
      nodes:nodes.map(n=>({...n,selected:false})),edges:all.edges.slice(b.edges.length)};
    studio.save({...v,current:next.id,boards:[next,...v.boards]});
    close();
  }
  return <Modal title={t("projectList")} close={close}>
    <input type="search" aria-label={t("searchBoard")} placeholder={t("searchBoard")} value={search} onChange={e=>query(e.target.value)}/>
    <div className="vt-bar">{["allBoards","showFavorites","showArchive"].map(f=>
      <button key={f} aria-pressed={filter===f} onClick={()=>scope(f)}>{t(f)}</button>)}</div>
    {!boards.length&&<p>{t("noProjects")}</p>}
    {boards.map(b=><div className="vt-bar" key={b.id}>
      <button className="vt-project" onClick={()=>{studio.save({...studio.lib(),current:b.id});close()}}>{b.name||t("untitled")}</button>
      <button aria-label={t("favoriteBoard")} title={t("favoriteBoard")} aria-pressed={!!b.favorite}
        onClick={()=>change(b.id,{favorite:!b.favorite})}><Star/></button>
      <button aria-label={t("projectCopy")} title={t("projectCopy")} onClick={()=>copy(b)}><Copy/></button>
      <button aria-label={t(b.archived?"restoreBoard":"archiveBoard")} title={t(b.archived?"restoreBoard":"archiveBoard")}
        onClick={()=>change(b.id,{archived:!b.archived})}>{b.archived?<ArchiveRestore/>:<Archive/>}</button>
    </div>)}
  </Modal>;
}
