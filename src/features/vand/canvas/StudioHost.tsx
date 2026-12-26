import { lazy, Suspense, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useVandProfile } from "../VandAccount";
import type { Profile } from "../billing";
import { createStudio } from "./studio";
import "./copy";

const Canvas = lazy(()=>import("./Canvas"));

export function StudioHost(){
  const profile=useVandProfile();
  return profile ? <Session key={profile.email} profile={profile}/> : null;
}
function Session({profile}:{profile:Profile}){
  const {t}=useTranslation("vandCanvas");
  const [studio]=useState(()=>createStudio(profile.email,t("untitled")));
  const location=useLocation(), navigate=useNavigate();
  useEffect(()=>{
    if(studio.state.getState().damaged)return;
    const id=window.setInterval(studio.tick,1500);
    return ()=>window.clearInterval(id);
  },[studio]);
  if(location.pathname!=="/canvas")return null;
  return <Suspense fallback={null}>
    <Canvas studio={studio} profile={profile} close={()=>navigate("/",{replace:true})}/>
  </Suspense>;
}
