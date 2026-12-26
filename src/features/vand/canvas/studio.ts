import { invoke } from "@tauri-apps/api/core";
import { createStore } from "zustand/vanilla";
import i18n from "@/lib/i18n";
import { sha256Hex } from "@/lib/sha256";
import { notifyTurnComplete, notifyTurnError } from "@/lib/notifications";
import type { Edge, Node, Viewport, XYPosition } from "@xyflow/react";
import type { EditList } from "./timeline-core";
import type { Pattern } from "./pattern";

export type Asset = { id: string; mime: string; bytes: number };
export type Kind = "image" | "video" | "audio" | "music";
export type LocalSettings = { voice?: string; rate?: number; pattern?: Pattern };
export type Params = { size?: string; duration?: number; resolution?: string; aspectRatio?: string };
export type AudioOptions = {voice?:string; format?:"wav"|"mp3"; instrumental?:boolean};
export type Request = Params & import("./video-options").VideoRequestFields & {
  audioOptions?: AudioOptions;
  kind: Kind; group: number; model: string; prompt: string; references: string[];
};
export type Poll = {
  tracks?: Asset[];
  status: "queued" | "running" | "completed" | "failed" | "expired"; asset?: Asset; error?: string;
};
export type Job = {
  id: string; board: string; node: string; created: number; request: Request; cost: string;
  local?: LocalSettings;
  tracks?: Asset[];
  taskId?: string; status: Poll["status"] | "sending" | "uncertain"; asset?: Asset; error?: string;
};
export type TileData = Params & LocalSettings & import("./video-options").VideoRequestFields & {
  audioOptions?: AudioOptions;
  engine?: "local"|"cloud";
  kind: "prompt" | "asset" | "group" | Kind; text: string; model?: string; group?: number;
  asset?: Asset; run?: string;
};
export type Tile = Node<TileData, "creative">;
export type Board = { id: string; name: string; nodes: Tile[]; edges: Edge[]; editList?: EditList; archived?: boolean; favorite?: boolean; view?: Viewport };
type Library = {
  boards: Board[]; current: string; jobs: Job[]; imported: Asset[]; prompts: string[];
};
type State = { lib: Library; error: boolean; damaged: boolean; offline: string[] };
export const uid = () => crypto.randomUUID();
export const pending = (j: Job) => ["queued", "running", "sending"].includes(j.status);
export const tile = (kind: TileData["kind"], position: XYPosition, extra?: Partial<TileData>): Tile =>
  ({ id: uid(), type: "creative", position, data: { kind, text: "", ...extra } });
export const link = (source: string, target: string): Edge => ({ id: source + ":" + target, source, target });
export function newBoard(name: string): Board {
  const nodes = [tile("prompt", {x:0, y:72}), tile("image", {x:334, y:0}), tile("video", {x:668, y:72})];
  return { id: uid(), name, nodes, edges: [link(nodes[0].id,nodes[1].id),link(nodes[1].id,nodes[2].id)] };
}
export function mayConnect(b: Board, source: string, target: string) {
  if (source === target || b.edges.some(e => e.source === source && e.target === target)) return false;
  const from = b.nodes.find(n => n.id === source)?.data, to = b.nodes.find(n => n.id === target)?.data;
  if (!from || !to || !["image","video","audio","music"].includes(to.kind)) return false;
  if ((to.kind === "audio" || to.kind === "music") && from.kind !== "prompt") return false;
  if (!(from.kind === "prompt" || from.kind === "image" || from.asset?.mime.startsWith("image/"))) return false;
  const stack = [target], seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (id === source) return false;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of b.edges) if (e.source === id) stack.push(e.target);
  }
  return true;
}
export function inputs(board: Board, target: Tile, jobs: Job[]) {
  const texts: string[] = [], refs = new Set<string>();
  let missing = false;
  for (const edge of board.edges) {
    if (edge.target !== target.id) continue;
    const data = board.nodes.find(n=>n.id === edge.source)?.data;
    if (data?.kind === "prompt") texts.push(data.text);
    else {
      const asset = data?.asset ?? jobs.find(j=>j.id===data?.run)?.asset;
      if (!asset?.mime.startsWith("image/")) missing = true;
      else refs.add(asset.id);
    }
  }
  texts.push(target.data.text);
  return { prompt: texts.map(t=>t.trim()).filter(Boolean).join("\n"), references:[...refs], missing };
}

export function duplicateSelection(b: Board, ids: string[], offset=48): Board {
  const chosen = b.nodes.filter(n=>ids.includes(n.id) || (n.parentId && ids.includes(n.parentId)));
  if (!chosen.length) return b;
  const map = new Map(chosen.map(n=>[n.id,uid()]));
  const copies = chosen.map(n=>{
    const parentId = n.parentId && map.get(n.parentId);
    const parent = n.parentId && !parentId ? b.nodes.find(p=>p.id===n.parentId) : undefined;
    return {...n, id:map.get(n.id)!, parentId, selected:true,
      position:parentId ? n.position : {x:n.position.x+(parent?.position.x??0)+offset,y:n.position.y+(parent?.position.y??0)+offset}};
  });
  const edges = b.edges.filter(e=>map.has(e.target)).map(e=>link(map.get(e.source)??e.source,map.get(e.target)!));
  return {...b,nodes:[...b.nodes.map(n=>({...n,selected:false})),...copies],edges:[...b.edges,...edges]};
}
export function toggleFrame(b: Board, ids: string[], name: string): Board {
  const group = b.nodes.find(n=>ids.includes(n.id)&&n.data.kind==="group");
  if(group) return {...b,nodes:b.nodes.filter(n=>n!==group).map(n=>n.parentId===group.id?
    {...n,parentId:undefined,position:{x:n.position.x+group.position.x,y:n.position.y+group.position.y}}:n)};
  const members=b.nodes.filter(n=>ids.includes(n.id)&&!n.parentId);
  if(!members.length)return b;
  const x=Math.min(...members.map(n=>n.position.x))-28,y=Math.min(...members.map(n=>n.position.y))-56;
  const frame=tile("group",{x,y},{text:name});
  frame.style={width:Math.max(...members.map(n=>n.position.x+(n.measured?.width??266)))-x+28,
    height:Math.max(...members.map(n=>n.position.y+(n.measured?.height??320)))-y+28};
  frame.selected=true;
  return {...b,nodes:[frame,...b.nodes.map(n=>members.includes(n)?
    {...n,parentId:frame.id,selected:false,position:{x:n.position.x-x,y:n.position.y-y}}:n)]};
}

function parseLibraryJson(raw: string): Library | null {
  try {
    const lib: Library = JSON.parse(raw);
    if (![lib.boards, lib.jobs, lib.imported, lib.prompts].every(Array.isArray) ||
        !lib.boards.some(b => b.id === lib.current) ||
        !lib.boards.every(b => typeof b.name === "string" && Array.isArray(b.edges) && b.nodes.every(n => n.data?.kind && n.position && typeof n.data.text === "string")) ||
        !lib.jobs.every(j => j.request?.model && Array.isArray(j.request.references) && j.status)) return null;
    for (const board of lib.boards) if (board.editList !== undefined &&
      (!Array.isArray(board.editList?.clips) || board.editList.clips.length > 48 ||
       board.editList.clips.some(c => !c || !["picture", "voice", "bed", "caption"].includes(c.lane) ||
         typeof c.id !== "string" || typeof c.text !== "string" || ![c.seconds, c.start, c.trim, c.gain].every(Number.isFinite)))) return null;
    // Crash before a server acknowledgement must never retry a paid POST.
    for (const j of lib.jobs) if (j.status === "sending") j.status = j.local ? "failed" : "uncertain";
    return lib;
  } catch {
    return null;
  }
}

function hasNativeCanvasDb() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function restore(key: string, title: string): State {
  const first = newBoard(title);
  const state: State = { lib: { current: first.id, boards: [first], jobs: [], prompts: [], imported: [] }, error: false, damaged: false, offline: [] };
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return state;
    const lib = parseLibraryJson(raw);
    if (!lib) return { ...state, error: true, damaged: true };
    return { ...state, lib };
  } catch { return { ...state, error: true, damaged: true }; }
}

export function createStudio(email: string, title: string) {
  const key = "vand.canvas.v1." + sha256Hex(email.trim().toLowerCase());
  const state = createStore<State>(() => restore(key, title));
  const lib = () => state.getState().lib;
  const busy = new Set<string>();
  const approving = new Set<string>();
  const retryAt = new Map<string, number>();
  const failures = new Map<string, number>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingPayload: string | null = null;
  let saveChain: Promise<void> = Promise.resolve();

  const serialize = (next: Library) =>
    JSON.stringify(next, (k, v) => ["selected", "dragging", "measured", "resizing"].includes(k) ? undefined : v);

  const flushNativeSave = () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    const payload = pendingPayload;
    if (payload === null) return saveChain;
    pendingPayload = null;
    saveChain = saveChain.then(async () => {
      try {
        await invoke("vand_canvas_save", { email, payload });
      } catch {
        state.setState({ error: true });
      }
    });
    return saveChain;
  };

  const save = (next: Library, immediate = false) => {
    if (state.getState().damaged) return false;
    try {
      const json = serialize(next);
      if (hasNativeCanvasDb()) {
        state.setState({ lib: next, error: false });
        pendingPayload = json;
        if (immediate) {
          void flushNativeSave();
        } else {
          if (saveTimer !== undefined) clearTimeout(saveTimer);
          saveTimer = setTimeout(() => { void flushNativeSave(); }, 200);
        }
        return true;
      }
      localStorage.setItem(key, json);
      state.setState({ lib: next, error: false });
      return true;
    } catch {
      state.setState({ lib: next, error: true });
      return false;
    }
  };

  async function hydrate() {
    if (!hasNativeCanvasDb()) return;
    try {
      const remote = await invoke<string | null>("vand_canvas_load", { email });
      if (typeof remote === "string" && remote.length > 0) {
        const parsed = parseLibraryJson(remote);
        if (parsed) {
          state.setState({ lib: parsed, error: false, damaged: false });
          try { localStorage.removeItem(key); } catch {}
        } else {
          state.setState({ error: true, damaged: true });
        }
        return;
      }
      let legacyRaw: string | null = null;
      try { legacyRaw = localStorage.getItem(key); } catch {}
      if (legacyRaw && !state.getState().damaged) {
        await invoke("vand_canvas_save", { email, payload: serialize(lib()) });
        try { localStorage.removeItem(key); } catch {}
      }
    } catch {
      // Keep the already-initialized in-memory / legacy snapshot usable.
    }
  }

  function update(id: string, patch: Partial<Job>) {
    const v = lib();
    save({ ...v, jobs: v.jobs.map(j => j.id === id ? { ...j, ...patch } : j) }, true);
  }
  function begin(boardId: string, nodeId: string, request: Request, cost: string, local?: LocalSettings) {
    const v = lib();
    if (state.getState().error || !v.boards.some(b => b.id === boardId && b.nodes.some(n => n.id === nodeId && n.data.kind === request.kind)) ||
       v.jobs.some(j => j.node === nodeId && pending(j))) return false;
    const job: Job = { id: uid(), node: nodeId, board: boardId, request, cost, local, status: "sending", created: Date.now() };
    if (!save({ ...v, jobs: [job, ...v.jobs], boards: v.boards.map(b => b.id !== boardId ? b : { ...b,
      nodes: b.nodes.map(n => n.id === nodeId ? { ...n, data: { ...n.data, run: job.id } } : n) }) }, true)) {
      state.setState({ lib: v }); return false;
    }
    return job;
  }
  async function renderLocal(boardId:string,nodeId:string,kind:"audio"|"music",prompt:string,
    model:string,local:LocalSettings,work:()=>Promise<Asset>){
    const job=begin(boardId,nodeId,{kind,prompt,model,group:0,references:[]},"",local);
    if(!job)return false;
    try {
      const asset=await work();
      if(!asset?.mime.startsWith("audio/")) throw Error("media_invalid_format");
      update(job.id,{asset,status:"completed"});
    }catch(err){
      update(job.id,{status:"failed",error:mediaError(err)});
    }
    return true;
  }
  async function approve(items:Request[],locale?:string):Promise<string|null>{
    if(!items.length||state.getState().error)return null;
    try{
      const token=await invoke<string|null>("vand_media_approve",{email,items,locale:locale??i18n.language});
      return typeof token==="string"&&token?token:null;
    }catch{return null}
  }
  async function submit(boardId:string,nodeId:string,request:Request,cost:string,approvalToken?:string){
    if((request.kind==="audio"||request.kind==="music")&&
      (request.group!==15||!request.audioOptions||request.references.length))return false;
    const v=lib();
    if(state.getState().error||approving.has(nodeId)||
      !v.boards.some(b=>b.id===boardId&&b.nodes.some(n=>n.id===nodeId&&n.data.kind===request.kind))||
      v.jobs.some(j=>j.node===nodeId&&pending(j)))return false;
    let token=approvalToken;
    if(!token){
      approving.add(nodeId);
      try{
        const granted=await approve([request]);
        if(!granted)return false;
        token=granted;
      }finally{approving.delete(nodeId)}
    }
    const job=begin(boardId,nodeId,request,cost);
    if(!job)return false;
    try {
      const {taskId}=await invoke<{taskId:string}>("vand_media_submit",{email,request,approvalToken:token});
      if(!taskId)throw new Error("uncertain");
      update(job.id,{taskId,status:"queued"});
    } catch(err) {
      const message=String(err);
      update(job.id,{status:/uncertain/i.test(message)?"uncertain":"failed",error:mediaError(message)});
    }
    return true;
  }
  async function poll(job:Job){
    if(job.local||!job.taskId||!pending(job)||busy.has(job.id))return;
    busy.add(job.id);
    try {
      const result=await invoke<Poll>("vand_media_poll",{email,kind:job.request.kind,taskId:job.taskId,...(job.request.videoOptions?{videoWorkflow:true}:{})});
      if(result.status==="completed"&&!result.asset)throw Error("missing");
      failures.delete(job.id);
      state.setState(s=>({offline:s.offline.filter(id=>id!==job.id)}));
      if(job.status!==result.status)update(job.id,{status:result.status,asset:result.asset,tracks:result.tracks,
        error:result.error?mediaError(result.error):undefined});
      if(result.status==="completed")void notifyTurnComplete("media-"+job.id).catch(()=>{});
      if(result.status==="failed")void notifyTurnError("media-"+job.id).catch(()=>{});
    } catch(err) {
      if (/media_(too_large|invalid_format|invalid_task_id|unsafe_download|protocol|task_expired)/i.test(String(err))) {
        update(job.id,{status:/expired/.test(String(err))?"expired":"failed",error:mediaError(err)});
        state.setState(s=>({offline:s.offline.filter(id=>id!==job.id)}));
        return;
      }
      failures.set(job.id,(failures.get(job.id)??0)+1);
      state.setState(s=>({offline:[...s.offline.filter(id=>id!==job.id),job.id]}));
    } finally {
      retryAt.set(job.id,Date.now()+Math.min(60000,3500*Math.pow(2,failures.get(job.id)??0)));
      busy.delete(job.id);
    }
  }
  function tick(){
    for (const job of lib().jobs) {
      if (busy.size>=2)break;
      if (job.taskId&&pending(job)&&(retryAt.get(job.id)??0)<=Date.now())void poll(job);
    }
  }
  return {email,state,lib,save,hydrate,flushSave:flushNativeSave,approve,submit,renderLocal,poll,tick};
}

export function mediaError(err: unknown){
  const s=String(err);
  if(/401|403|unauthorized|unapproved|forbidden|auth|group/i.test(s))return "access";
  if(/402|balance|credit|payment_required/i.test(s))return "funds";
  if(/media_busy/i.test(s))return "mediaBusy";
  if(/speech|voice|tts/i.test(s))return "speechError";
  if(/unsafe_download|protocol|download/i.test(s))return "readError";
  if(/429|rate.limit/i.test(s))return "limit";
  if(/413|too.large|oversize/i.test(s))return "large";
  if(/400|invalid|unsupported/i.test(s))return "invalid";
  return "failed";
}
export type Studio = ReturnType<typeof createStudio>;
