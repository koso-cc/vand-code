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
type DirectorRequest = { brief: string; group: number; model: string; shotCount: number; locale: string };
type DirectorRun = {
  id: string; created: number; request: DirectorRequest;
  status: "sending" | "uncertain" | "completed" | "cancelled";
};
type Library = {
  boards: Board[]; current: string; jobs: Job[]; imported: Asset[]; prompts: string[]; directorRuns?: DirectorRun[];
};
type State = {
  lib: Library;
  loadStatus: "loading" | "ready" | "loadError" | "damaged";
  error: boolean;
  saving: boolean;
  recovered: boolean;
  offline: string[];
};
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
    for (const j of lib.jobs) if (j.status === "sending") j.status = j.local ? "failed" : j.taskId ? "queued" : "uncertain";
    if (lib.directorRuns !== undefined) {
      if (!Array.isArray(lib.directorRuns) || lib.directorRuns.some(run => !run?.id || !run.request ||
          !["sending", "uncertain", "completed", "cancelled"].includes(run.status))) return null;
      for (const run of lib.directorRuns) if (run.status === "sending") run.status = "uncertain";
    }
    return lib;
  } catch {
    return null;
  }
}

function hasNativeCanvasDb() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function restore(key: string, title: string, native: boolean): State {
  const first = newBoard(title);
  const state: State = {
    lib: { current: first.id, boards: [first], jobs: [], prompts: [], imported: [] },
    loadStatus: native ? "loading" : "ready", error: false, saving: false, recovered: false, offline: [],
  };
  if (native) return state;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return state;
    const lib = parseLibraryJson(raw);
    if (!lib) return { ...state, loadStatus: "damaged" };
    return { ...state, lib };
  } catch { return { ...state, loadStatus: "loadError" }; }
}

export function createStudio(email: string, title: string) {
  const key = "vand.canvas.v1." + sha256Hex(email.trim().toLowerCase());
  const native = hasNativeCanvasDb();
  const state = createStore<State>(() => restore(key, title, native));
  const lib = () => state.getState().lib;
  const busy = new Set<string>();
  const approving = new Set<string>();
  const retryAt = new Map<string, number>();
  const failures = new Map<string, number>();
  let scope = 0;
  const invalidateScope = () => { scope++; };
  state.subscribe((next, previous) => {
    if (next.lib.current !== previous.lib.current) invalidateScope();
  });
  let loading: Promise<void> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSnapshot: Library | undefined;
  let writing: Promise<boolean> | undefined;
  let preservePrevious = false;
  let insertFirst = false;

  const serialize = (next: Library) =>
    JSON.stringify(next, (k, v) => ["selected", "dragging", "measured", "resizing"].includes(k) ? undefined : v);

  const ready = () => state.getState().loadStatus === "ready";
  function clearSaveTimer() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  function writeLocal() {
    try {
      if (pendingSnapshot) localStorage.setItem(key, serialize(pendingSnapshot));
      pendingSnapshot = undefined;
      state.setState({ error: false });
      return true;
    } catch {
      state.setState({ error: true });
      return false;
    }
  }
  function flushSave(retry = false): Promise<boolean> {
    clearSaveTimer();
    const { error } = state.getState();
    if (!ready() || (error && !retry)) return Promise.resolve(false);
    if (writing) return writing;
    if (!pendingSnapshot) return Promise.resolve(!error);
    if (!native) return Promise.resolve(writeLocal());
    writing = Promise.resolve().then(async () => {
      let failed = false;
      try {
        while (pendingSnapshot) {
          const snapshot = pendingSnapshot;
          await invoke("vand_canvas_save", { email, payload: serialize(snapshot),
            ...(preservePrevious ? { preservePrevious } : {}), ...(insertFirst ? { ifMissing: true } : {}),
          });
          insertFirst = false;
          preservePrevious = false;
          if (pendingSnapshot === snapshot) pendingSnapshot = undefined;
        }
      } catch {
        failed = true;
      }
      writing = undefined;
      state.setState({ error: failed, saving: false });
      return !failed;
    });
    state.setState({ saving: true });
    return writing;
  }
  const save = (next: Library, immediate = false) => {
    if (!ready()) return false;
    pendingSnapshot = next;
    const { error } = state.getState();
    state.setState({ lib: next, ...(native && !error ? { saving: true } : {}) });
    if (error) return false;
    if (!native) return writeLocal();
    if (immediate) void flushSave();
    else if (!writing) {
      clearSaveTimer();
      saveTimer = setTimeout(() => { void flushSave(); }, 200);
    }
    return true;
  };

  function removeLegacy(raw: string) {
    try { if (localStorage.getItem(key) === raw) localStorage.removeItem(key); } catch { /* Native data is already saved. */ }
  }
  async function loadPrevious() {
    let raw: string | null;
    try {
      raw = await invoke<string | null>("vand_canvas_load", { email, previous: true });
    } catch (error) {
      if (String(error) === "media_canvas_damaged") return { loadStatus: "damaged" } as const;
      throw error;
    }
    const previous = typeof raw === "string" && parseLibraryJson(raw);
    if (!previous) return { loadStatus: "damaged" } as const;
    preservePrevious = true;
    return { lib: previous, loadStatus: "ready", recovered: true } as const;
  }
  async function loadNative(): Promise<Partial<State>> {
    let remote: string | null;
    try {
      remote = await invoke<string | null>("vand_canvas_load", { email });
    } catch (error) {
      if (String(error) === "media_canvas_damaged") return loadPrevious();
      throw error;
    }
    if (typeof remote === "string") {
      const parsed = parseLibraryJson(remote);
      if (!parsed) return loadPrevious();
      removeLegacy(remote);
      return { lib: parsed, loadStatus: "ready" };
    }
    if (remote !== null) return { loadStatus: "loadError" };

    const legacy = localStorage.getItem(key);
    if (legacy === null) {
      insertFirst = true;
      return { loadStatus: "ready" };
    }
    const parsed = parseLibraryJson(legacy);
    if (!parsed) return { loadStatus: "damaged" };
    try {
      await invoke("vand_canvas_save", { email, payload: serialize(parsed), ifMissing: true });
    } catch (error) {
      if (String(error) !== "media_canvas_exists") throw error;
      // Another writer created the native row during migration. Keep the legacy copy.
      const current = await invoke<string | null>("vand_canvas_load", { email });
      const existing = typeof current === "string" && parseLibraryJson(current);
      return existing ? { lib: existing, loadStatus: "ready" } : { loadStatus: "loadError" };
    }
    removeLegacy(legacy);
    return { lib: parsed, loadStatus: "ready" };
  }
  function hydrate() {
    if (ready()) return Promise.resolve();
    if (loading) return loading;
    loading = Promise.resolve().then(async () => {
      try {
        state.setState(native ? await loadNative() : restore(key, title, false));
      } catch {
        state.setState({ loadStatus: "loadError" });
      } finally {
        loading = undefined;
      }
    });
    state.setState({ loadStatus: "loading" });
    return loading;
  }

  function update(id: string, patch: Partial<Job>) {
    const v = lib();
    save({ ...v, jobs: v.jobs.map(j => j.id === id ? { ...j, ...patch } : j) }, true);
    return flushSave();
  }
  function canBegin(boardId: string, nodeId: string, request: Request) {
    const v = lib();
    return ready() && !state.getState().error && v.current === boardId &&
      v.boards.some(b => b.id === boardId && b.nodes.some(n => n.id === nodeId && n.data.kind === request.kind)) &&
      !v.jobs.some(j => j.node === nodeId && pending(j));
  }
  async function begin(boardId: string, nodeId: string, request: Request, cost: string, stillCurrent: () => boolean,
    work: (job: Job) => Promise<void>, local?: LocalSettings) {
    if (!stillCurrent() || !canBegin(boardId, nodeId, request)) return false;
    const v = lib();
    const priorRun = v.boards.find(b => b.id === boardId)?.nodes.find(n => n.id === nodeId)?.data.run;
    const job: Job = { id: uid(), node: nodeId, board: boardId, request, cost, local, status: "sending", created: Date.now() };
    const withRun = (library: Library, run: string | undefined, expected?: string) => library.boards.map(b => b.id !== boardId ? b : {
      ...b, nodes: b.nodes.map(n => n.id === nodeId && (!expected || n.data.run === expected)
        ? { ...n, data: { ...n.data, run } } : n),
    });
    const written = save({ ...v, jobs: [job, ...v.jobs], boards: withRun(v, job.id) }, true) && await flushSave();
    const current = lib();
    if (written && stillCurrent() && current.boards.some(b => b.id === boardId &&
      b.nodes.some(n => n.id === nodeId && n.data.kind === request.kind && n.data.run === job.id)) &&
      current.jobs.some(j => j.id === job.id)) {
      await work(job);
      return true;
    }

    // No POST has happened. Remove just this draft from the latest snapshot.
    save({ ...current, jobs: current.jobs.filter(j => j.id !== job.id), boards: withRun(current, priorRun, job.id) }, true);
    if (written) await flushSave();
    return false;
  }
  async function renderLocal(boardId:string,nodeId:string,kind:"audio"|"music",prompt:string,
    model:string,local:LocalSettings,work:()=>Promise<Asset>){
    const startingScope = scope;
    return begin(boardId,nodeId,{kind,prompt,model,group:0,references:[]},"",() => scope === startingScope,async job=>{
      try {
        const asset=await work();
        if(!asset?.mime.startsWith("audio/")) throw Error("media_invalid_format");
        await update(job.id,{asset,status:"completed"});
      }catch(err){
        await update(job.id,{status:"failed",error:mediaError(err)});
      }
    },local);
  }
  async function approve(items:Request[],locale?:string):Promise<string|null>{
    if(!items.length||!ready()||state.getState().error)return null;
    try{
      const token=await invoke<string|null>("vand_media_approve",{email,items,locale:locale??i18n.language});
      return typeof token==="string"&&token?token:null;
    }catch{return null}
  }
  async function submit(boardId:string,nodeId:string,request:Request,cost:string,approvalToken?:string,signal?:AbortSignal){
    if((request.kind==="audio"||request.kind==="music")&&
      (request.group!==15||!request.audioOptions||request.references.length))return false;
    const startingScope = scope;
    const stillCurrent = () => scope === startingScope && !signal?.aborted;
    if(!stillCurrent()||approving.has(nodeId)||!canBegin(boardId,nodeId,request))return false;
    let token=approvalToken;
    if(!token){
      approving.add(nodeId);
      try{
        const granted=await approve([request]);
        if(!granted)return false;
        token=granted;
      }finally{approving.delete(nodeId)}
    }
    return begin(boardId,nodeId,request,cost,stillCurrent,async job=>{
      try {
        const result=await invoke<{taskId:string}>("vand_media_submit",{email,request,approvalToken:token});
        if(typeof result?.taskId!=="string"||!result.taskId)throw new Error("uncertain");
        await update(job.id,{taskId:result.taskId,status:"queued"});
      } catch(err) {
        const message=String(err);
        await update(job.id,{status:/uncertain/i.test(message)?"uncertain":"failed",error:mediaError(message)});
      }
    });
  }
  async function runDirector(request: DirectorRequest, active: () => boolean, send: () => Promise<unknown>) {
    if (!ready() || state.getState().error || !active()) return;
    const startingScope = scope;
    const run: DirectorRun = { id: uid(), request, created: Date.now(), status: "sending" };
    const initial = lib();
    save({ ...initial, directorRuns: [run, ...(initial.directorRuns ?? [])] }, true);
    const written = await flushSave();
    const replaceRun = (status?: DirectorRun["status"]) => {
      const current = lib();
      const runs = current.directorRuns ?? [];
      save({ ...current, directorRuns: status ? runs.map(item => item.id === run.id ? { ...item, status } : item) :
        runs.filter(item => item.id !== run.id) }, true);
      return flushSave();
    };
    if (!written || scope !== startingScope || !active()) {
      await replaceRun();
      return;
    }
    try {
      const result = await send();
      await replaceRun(result === null ? "cancelled" : "completed");
      return result;
    } catch (error) {
      await replaceRun("uncertain");
      throw error;
    }
  }
  async function poll(job:Job){
    const live = lib().jobs.find(j => j.id === job.id);
    if(!ready()||!live||live.local||!live.taskId||!pending(live)||busy.has(live.id))return;
    job = live;
    busy.add(job.id);
    try {
      const result=await invoke<Poll>("vand_media_poll",{email,kind:job.request.kind,taskId:job.taskId,...(job.request.videoOptions?{videoWorkflow:true}:{})});
      if(result.status==="completed"&&!result.asset)throw Error("missing");
      failures.delete(job.id);
      state.setState(s=>({offline:s.offline.filter(id=>id!==job.id)}));
      if(job.status!==result.status)await update(job.id,{status:result.status,asset:result.asset,tracks:result.tracks,
        error:result.error?mediaError(result.error):undefined});
      if(result.status==="completed")void notifyTurnComplete("media-"+job.id).catch(()=>{});
      if(result.status==="failed")void notifyTurnError("media-"+job.id).catch(()=>{});
    } catch(err) {
      if (/media_(too_large|invalid_format|invalid_task_id|unsafe_download|protocol|task_expired)/i.test(String(err))) {
        await update(job.id,{status:/expired/.test(String(err))?"expired":"failed",error:mediaError(err)});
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
    if (!ready()) return;
    for (const job of lib().jobs) {
      if (busy.size>=2)break;
      if (job.taskId&&pending(job)&&(retryAt.get(job.id)??0)<=Date.now())void poll(job);
    }
  }
  return {email,state,lib,save,hydrate,flushSave: () => flushSave(), retrySave: () => flushSave(true),
    invalidateScope,approve,submit,runDirector,renderLocal,poll,tick};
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
