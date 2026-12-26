import type { Edge, XYPosition } from "@xyflow/react";
import { sha256Hex } from "@/lib/sha256";
import { link, mayConnect, tile, type Asset, type Board, type Job, type Kind, type Tile } from "./studio";

export const collectionCategories = ["character", "scene", "reference"] as const;
export type CollectionCategory = typeof collectionCategories[number];
export type CollectionPayload = { text: string; asset?: Asset };
export type CollectionEntry = CollectionPayload & { id: string; category: CollectionCategory; name: string };
export type CollectionWork = CollectionPayload & {
  id: string;
  asset: Asset;
  name: string;
  model?: string;
  created?: number;
  boards: string[];
};
type ItemFlags = { favorite?: boolean; archived?: boolean };
export type CollectionData = { entries: CollectionEntry[]; flags: Record<string, ItemFlags>; savedWorks?: CollectionWork[] };
export type CollectionScope = "active" | "favorites" | "archived";

export const emptyCollection = (): CollectionData => ({ entries: [], flags: {} });
export const collectionKey = (email: string) => "vand.canvas.collection.v1." + sha256Hex(email.trim().toLowerCase());

function isAsset(asset: Asset | undefined) {
  return !!asset && typeof asset.id === "string" && !!asset.id && typeof asset.mime === "string" &&
    /^(image|audio|video)\//.test(asset.mime) && Number.isFinite(asset.bytes) && asset.bytes >= 0;
}

function isStoredWork(work: CollectionWork) {
  return !!work && isAsset(work.asset) && work.id === "asset:" + work.asset.id &&
    typeof work.name === "string" && typeof work.text === "string" &&
    Array.isArray(work.boards) && work.boards.every(name => typeof name === "string") &&
    (work.model === undefined || typeof work.model === "string") &&
    (work.created === undefined || Number.isFinite(work.created));
}

export function readCollection(key: string): CollectionData {
  const raw = localStorage.getItem(key);
  if (raw === null) return emptyCollection();
  const data: CollectionData = JSON.parse(raw);
  if (!data || !Array.isArray(data.entries) || !data.flags || typeof data.flags !== "object" || Array.isArray(data.flags) ||
    !data.entries.every(entry => entry && typeof entry.id === "string" && entry.id.startsWith("entry:") &&
      typeof entry.name === "string" && !!entry.name.trim() && typeof entry.text === "string" &&
      collectionCategories.includes(entry.category) && (entry.asset === undefined ? !!entry.text.trim() : isAsset(entry.asset))) ||
    new Set(data.entries.map(entry => entry.id)).size !== data.entries.length ||
    !Object.entries(data.flags).every(([id, flags]) => /^(entry|asset):/.test(id) && flags && typeof flags === "object" &&
      !Array.isArray(flags) && [flags.favorite, flags.archived].every(value => value === undefined || typeof value === "boolean")) ||
    (data.savedWorks !== undefined && (!Array.isArray(data.savedWorks) || !data.savedWorks.every(isStoredWork)))) {
    throw new Error("Invalid canvas collection");
  }
  return data;
}

export function updateCollection(key: string, update: (data: CollectionData) => CollectionData) {
  const next = update(readCollection(key));
  localStorage.setItem(key, JSON.stringify(next));
  return next;
}

export function setCollectionFlag(data: CollectionData, id: string, flag: keyof ItemFlags, enabled: boolean, work?: CollectionWork): CollectionData {
  const flags = { ...data.flags };
  const next = { ...flags[id] };
  if (enabled) next[flag] = true;
  else delete next[flag];
  if (next.favorite || next.archived) flags[id] = next;
  else delete flags[id];
  if (work && (enabled || data.savedWorks?.some(item => item.id === id))) {
    return { ...data, flags, savedWorks: [work, ...(data.savedWorks ?? []).filter(item => item.id !== id)] };
  }
  return { ...data, flags };
}

export function matchesCollection(query: string, scope: CollectionScope, flags: ItemFlags | undefined, fields: string[]) {
  if (scope === "archived" ? !flags?.archived : flags?.archived) return false;
  if (scope === "favorites" && !flags?.favorite) return false;
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
  const index = normalize(fields.join("\n"));
  return normalize(query).trim().split(/\s+/).every(term => index.includes(term));
}

export const firstLine = (text: string) => text.trim().split(/\r?\n/, 1)[0];

export function collectWorks(boards: Board[], jobs: Job[], assets: Asset[], savedWorks: CollectionWork[] = []): CollectionWork[] {
  const works = new Map<string, CollectionWork>();
  const boardNames = new Map(boards.map(board => [board.id, board.name]));
  const jobsById = new Map(jobs.map(job => [job.id, job]));
  function add(asset: Asset | undefined, boardName?: string, text = "", job?: Job) {
    if (!asset || !isAsset(asset)) return;
    const id = "asset:" + asset.id;
    let work = works.get(id);
    if (!work) {
      work = { id, asset, name: "", text: "", boards: [] };
      works.set(id, work);
    }
    if (boardName && !work.boards.includes(boardName)) work.boards.push(boardName);
    if (job && (work.created === undefined || job.created > work.created)) {
      work.text = job.request.prompt;
      work.name = firstLine(work.text).slice(0, 100);
      work.model = job.request.model;
      work.created = job.created;
    } else if (!work.text && text.trim()) {
      work.text = text;
      work.name = firstLine(text).slice(0, 100);
    }
  }

  for (const job of jobs) {
    if (job.status !== "completed") continue;
    for (const asset of [job.asset, ...(job.tracks ?? [])]) add(asset, boardNames.get(job.board), "", job);
  }
  for (const asset of assets) add(asset);
  for (const board of boards) {
    for (const node of board.nodes) {
      const job = jobsById.get(node.data.run ?? "");
      add(node.data.asset ?? job?.asset, board.name, node.data.text);
    }
  }
  for (const saved of savedWorks) {
    const live = works.get(saved.id);
    if (!live) works.set(saved.id, saved);
    else works.set(saved.id, {
      ...saved, ...live,
      text: live.text || saved.text,
      name: live.name || saved.name,
      model: live.model ?? saved.model,
      created: live.created ?? saved.created,
      boards: [...new Set([...live.boards, ...saved.boards])],
    });
  }
  return [...works.values()].sort((left, right) => (right.created ?? 0) - (left.created ?? 0));
}

export type CollectionDestination = { mode: "standalone" } | { mode: "new"; kind: Kind } | { mode: "existing"; id: string };
const generatorKinds: Kind[] = ["image", "video", "audio", "music"];

export function collectionTargetKinds({ asset, text }: CollectionPayload): Kind[] {
  if (asset) return asset.mime.startsWith("image/") ? ["image", "video"] : [];
  return text.trim() ? generatorKinds : [];
}

function absolutePosition(node: Tile, byId: Map<string, Tile>): XYPosition {
  const position = { ...node.position };
  const visited = new Set([node.id]);
  let parent = node.parentId;
  while (parent && !visited.has(parent)) {
    const frame = byId.get(parent);
    if (!frame) break;
    visited.add(parent);
    position.x += frame.position.x;
    position.y += frame.position.y;
    parent = frame.parentId;
  }
  return position;
}

export function buildCollectionInsertion(board: Board, origin: XYPosition, payload: CollectionPayload,
  destination: CollectionDestination): { nodes: Tile[]; edges: Edge[]; focusId: string } | undefined {
  if (!payload.asset && !payload.text.trim()) return;
  if (payload.asset && !isAsset(payload.asset)) return;
  const nodes: Tile[] = [], edges: Edge[] = [];
  const byId = new Map(board.nodes.map(node => [node.id, node]));
  const occupied = board.nodes.map(node => ({
    ...absolutePosition(node, byId),
    width: node.measured?.width ?? node.width ?? (typeof node.style?.width === "number" ? node.style.width : 264),
    height: node.measured?.height ?? node.height ?? (typeof node.style?.height === "number" ? node.style.height : 270),
  }));
  function position(start: XYPosition, axis: "x" | "y") {
    const next = { ...start };
    while (occupied.some(box => next.x < box.x + box.width + 24 && next.x + 288 > box.x &&
      next.y < box.y + box.height + 24 && next.y + 294 > box.y)) next[axis] += 320;
    occupied.push({ ...next, width: 264, height: 270 });
    return next;
  }

  const allowed = collectionTargetKinds(payload);
  let target: Tile | undefined;
  if (destination.mode === "existing") {
    target = byId.get(destination.id);
    if (!target || !allowed.some(kind => kind === target?.data.kind)) return;
  } else if (destination.mode === "new") {
    if (!allowed.includes(destination.kind)) return;
    target = tile(destination.kind, position(origin, "x"));
  }
  const anchor = target ? absolutePosition(target, byId) : origin;
  const start = { x: anchor.x - (target ? 330 : 0), y: anchor.y };
  if (payload.asset) nodes.push(tile("asset", position(start, "y"), { asset: payload.asset }));
  if (payload.text.trim()) nodes.push(tile("prompt", position(start, "y"), { text: payload.text }));
  if (!target) return { nodes, edges, focusId: nodes[nodes.length - 1].id };

  const graph = { ...board, nodes: [...board.nodes, ...nodes] };
  if (destination.mode === "new") graph.nodes.push(target);
  for (const node of nodes) {
    if (!mayConnect(graph, node.id, target.id)) return;
    edges.push(link(node.id, target.id));
  }
  if (destination.mode === "new") nodes.push(target);
  return { nodes, edges, focusId: target.id };
}
