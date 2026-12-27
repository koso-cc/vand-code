import { estimateAmount, type MediaGroup, type MediaModel } from "./catalog";
import { inputs, link, tile, type Asset, type Board, type Job, type Params, type Request, type Studio, type Tile } from "./studio";

export const MAX_BATCH_JOBS = 12;
export const MAX_BATCH_PROMPT_LENGTH = 4000;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;

export function isBatchKind(kind: Tile["data"]["kind"]): kind is "image" | "video" {
  return kind === "image" || kind === "video";
}

type BatchRequest = Request & { kind: "image" | "video" };
export type BatchDraft = { group: number; models: string[]; prompts: string[]; budget: string };
type BatchInput = {
  board: Board; node: Tile; groups: MediaGroup[]; groupId: number; assets: Asset[]; jobs: Job[]; draft: BatchDraft;
};
type BatchItem = { request: BatchRequest; amount?: number };

export type BatchPlan = {
  boardId: string;
  nodeId: string;
  groupName: string;
  referenceSources: string[];
  references: Asset[];
  items: BatchItem[];
  budget?: number;
  total?: number;
  signature: string;
};

type BatchIssue =
  | { key: "sourceChanged" | "invalidGroup" | "chooseModels" | "missingReference" | "largeReferences" | "invalidBudget" | "unknownBudget" | "overBudget" }
  | { key: "invalidModel" | "invalidParams"; values: { model: string } }
  | { key: "referenceLimit"; values: { model: string; min: number; max: number; count: number } }
  | { key: "invalidPrompt"; values: { number: number } }
  | { key: "tooMany"; values: { max: number } };

type Preflight = { plan: BatchPlan; issue?: BatchIssue } | { plan?: undefined; issue: BatchIssue };

export function batchModels(group: MediaGroup | undefined, kind: Tile["data"]["kind"]): MediaModel[] {
  if (!group || !isBatchKind(kind)) return [];
  return group.models.filter(model => model.kind === kind && model.canGenerate !== false &&
    /^[a-z\d_.:/-]{1,200}$/i.test(model.id) && group.models.filter(candidate => candidate.id === model.id).length === 1);
}

function requestParams(model: MediaModel, data: Params): Params | undefined {
  const pick = <T,>(options: T[], value: T | undefined) => value !== undefined && options.includes(value) ? value : options[0];
  const size = pick(model.sizes, data.size);
  const resolution = pick(model.resolutions, data.resolution);
  const aspectRatio = pick(model.aspectRatios, data.aspectRatio);
  const duration = pick(model.durations, data.duration);
  if ([size, resolution, aspectRatio].some(value => value !== undefined && !/^[a-z\d_:.-]{1,32}$/i.test(value))) return;
  if (duration !== undefined && (model.kind !== "video" || !Number.isInteger(duration) || duration < 1 || duration > 60)) return;
  return { size, resolution, aspectRatio, duration };
}

function parseBudget(input: string): number | null | undefined {
  const value = input.trim();
  if (!value) return undefined;
  if (!/^(?:\d+(?:\.\d{1,4})?|\.\d{1,4})$/.test(value)) return null;
  const budget = Number(value);
  return Number.isFinite(budget) ? budget : null;
}

function budgetIssue(input: string, budget: number | undefined, total: number | undefined, count: number): BatchIssue | undefined {
  if (!input.trim()) return undefined;
  if (budget === undefined) return { key: "invalidBudget" };
  if (total === undefined) return { key: "unknownBudget" };
  // Allow the rounding error from the price multiplications and the sum.
  // Zero stays exact, including for estimates below the display precision.
  const rounding = Math.min(0.00005, budget * Number.EPSILON * (count + 2));
  if (total - budget > rounding) return { key: "overBudget" };
}

export function preflightBatch({ board, node, groups, groupId, assets, jobs, draft }: BatchInput): Preflight {
  const { kind } = node.data;
  if (!isBatchKind(kind) || !board.nodes.some(candidate => candidate.id === node.id && candidate.data.kind === kind)) {
    return { issue: { key: "sourceChanged" } };
  }
  const group = groups.find(candidate => candidate.id === draft.group);
  if (!group || !Number.isSafeInteger(group.id) || group.id <= 0 || groups.filter(candidate => candidate.id === group.id).length !== 1) {
    return { issue: { key: "invalidGroup" } };
  }
  if (!draft.models.length) return { issue: { key: "chooseModels" } };
  if (draft.prompts.length * draft.models.length > MAX_BATCH_JOBS) return { issue: { key: "tooMany", values: { max: MAX_BATCH_JOBS } } };
  const prompts = draft.prompts.map(prompt => prompt.trim());
  const invalid = prompts.findIndex(prompt => !prompt || prompt.length > MAX_BATCH_PROMPT_LENGTH || prompt.includes("\0"));
  if (invalid !== -1 || !prompts.length) return { issue: { key: "invalidPrompt", values: { number: Math.max(0, invalid) + 1 } } };

  const linked = inputs(board, node, jobs);
  if (linked.missing) return { issue: { key: "missingReference" } };
  const references: Asset[] = [];
  for (const id of linked.references) {
    const asset = assets.find(candidate => candidate.id === id);
    if (!asset || !/^[a-f\d]{64}$/.test(id) || !asset.mime.startsWith("image/") ||
        !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0) return { issue: { key: "missingReference" } };
    references.push({ id: asset.id, mime: asset.mime, bytes: asset.bytes });
  }
  if (references.reduce((bytes, asset) => bytes + asset.bytes, 0) > MAX_REFERENCE_BYTES) {
    return { issue: { key: "largeReferences" } };
  }
  const referenceSources = board.edges.filter(edge => edge.target === node.id &&
    board.nodes.find(candidate => candidate.id === edge.source)?.data.kind !== "prompt").map(edge => edge.source);

  const available = batchModels(group, kind);
  const models: MediaModel[] = [];
  const variants: (Params & { model: string; amount?: number })[] = [];
  for (const id of draft.models) {
    const model = available.find(candidate => candidate.id === id);
    if (!model || models.includes(model)) return { issue: { key: "invalidModel", values: { model: id } } };
    const max = Math.min(model.maxRefs, 4);
    const min = model.minRefs;
    const count = references.length;
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || min > max) {
      return { issue: { key: "invalidParams", values: { model: id } } };
    }
    if (count < min || count > max) return { issue: { key: "referenceLimit", values: { model: id, min, max, count } } };
    const params = requestParams(model, node.data);
    if (!params) return { issue: { key: "invalidParams", values: { model: id } } };
    models.push(model);
    variants.push({ model: id, ...params, amount: estimateAmount(model, { ...params, references: linked.references }) });
  }

  const items = prompts.flatMap(prompt => variants.map(({ amount, ...variant }) => ({
    request: { kind, group: group.id, prompt, references: [...linked.references], ...variant }, amount,
  })));
  const sum = items.reduce((total, item) => total + (item.amount ?? NaN), 0);
  const total = Number.isFinite(sum) ? sum : undefined;
  const budget = parseBudget(draft.budget) ?? undefined;
  const signature = JSON.stringify([
    board.id, node.id, groupId, group.name, node.data.group, node.data.model, node.data.text,
    node.data.size, node.data.resolution, node.data.aspectRatio, node.data.duration,
    linked.prompt, board.edges.filter(edge => edge.target === node.id).map(edge => {
      const source = board.nodes.find(candidate => candidate.id === edge.source);
      return [edge.source, source?.data.kind, source?.data.text];
    }), referenceSources, references, models, items, draft.budget,
  ]);
  const plan = { boardId: board.id, nodeId: node.id, groupName: group.name, referenceSources, references, items, total, budget, signature };
  return { plan, issue: budgetIssue(draft.budget, budget, total, items.length) };
}

type StopReason = "stopped" | "runChanged" | "storage" | "failed" | "uncertain" | "busy";
export type BatchResult = { status: "finished" | StopReason; completed: number };

const activeBatches = new WeakSet<Studio>();
const abortReason = (signal: AbortSignal) => signal.reason === "runChanged" ? "runChanged" : "stopped";

function resultNode(board: Board, source: Tile, request: BatchRequest): Tile {
  const parent = board.nodes.find(node => node.id === source.parentId);
  const position = {
    x: source.position.x + (parent?.position.x ?? 0) + 320,
    y: source.position.y + (parent?.position.y ?? 0),
  };
  while (board.nodes.some(node => !node.parentId && Math.abs(node.position.x - position.x) < 280 &&
    Math.abs(node.position.y - position.y) < 250)) position.y += 260;
  const { kind, prompt, group, model, size, resolution, duration, aspectRatio } = request;
  return tile(kind, position, { text: prompt, group, model, size, resolution, duration, aspectRatio });
}

function removeUnsentNode(studio: Studio, boardId: string, nodeId: string) {
  const lib = studio.lib();
  if (lib.jobs.some(job => job.node === nodeId && job.board === boardId)) return;
  const boards = lib.boards.map(board => board.id !== boardId ? board : {
    ...board, nodes: board.nodes.filter(node => node.id !== nodeId), edges: board.edges.filter(edge => edge.target !== nodeId),
  });
  studio.save({ ...lib, boards });
}

function waitForJob(studio: Studio, boardId: string, nodeId: string, signal: AbortSignal): Promise<"finished" | StopReason> {
  return new Promise(resolve => {
    function finish(status: "finished" | StopReason) {
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      resolve(status);
    }
    const onAbort = () => finish(abortReason(signal));
    function check(state: ReturnType<Studio["state"]["getState"]>) {
      if (signal.aborted) return onAbort();
      if (state.lib.current !== boardId) return finish("runChanged");
      const job = state.lib.jobs.find(candidate => candidate.board === boardId && candidate.node === nodeId);
      if (job?.status === "failed" || job?.status === "expired") return finish("failed");
      if (state.error || !job?.taskId || state.offline.includes(job.id)) return finish("uncertain");
      if (job.status === "completed") {
        if (!state.saving) finish(job.asset?.mime.startsWith(`${job.request.kind}/`) ? "finished" : "uncertain");
        return;
      }
      if (job.status !== "queued" && job.status !== "running") finish("uncertain");
    }
    const unsubscribe = studio.state.subscribe(check);
    signal.addEventListener("abort", onAbort, { once: true });
    check(studio.state.getState());
  });
}

export async function runBatch(
  studio: Studio,
  plan: BatchPlan,
  currentPlan: () => BatchPlan | undefined,
  jobCosts: string[],
  signal: AbortSignal,
  onCompleted: (count: number) => void,
  approvalToken?: string,
): Promise<BatchResult> {
  let completed = 0;
  const stop = (status: StopReason): BatchResult => ({ status, completed });
  if (!plan.items.length || plan.items.length > MAX_BATCH_JOBS || jobCosts.length !== plan.items.length) return stop("runChanged");
  if (activeBatches.has(studio)) return stop("busy");
  activeBatches.add(studio);
  try {
    for (const [index, { request }] of plan.items.entries()) {
      if (signal.aborted) return stop(abortReason(signal));
      if (studio.state.getState().error) return stop("storage");
      const lib = studio.lib();
      const board = lib.boards.find(candidate => candidate.id === plan.boardId);
      const source = board?.nodes.find(candidate => candidate.id === plan.nodeId);
      if (!board || !source || lib.current !== board.id || currentPlan()?.signature !== plan.signature) return stop("runChanged");

      const result = resultNode(board, source, request);
      const next = { ...board, nodes: [...board.nodes, result],
        edges: [...board.edges, ...plan.referenceSources.map(id => link(id, result.id))] };
      if (!studio.save({ ...lib, boards: lib.boards.map(candidate => candidate.id === board.id ? next : candidate) })) {
        removeUnsentNode(studio, board.id, result.id);
        return stop("storage");
      }
      if (signal.aborted || currentPlan()?.signature !== plan.signature) {
        removeUnsentNode(studio, board.id, result.id);
        return stop(signal.aborted ? abortReason(signal) : "runChanged");
      }

      try {
        if (!await studio.submit(board.id, result.id, request, jobCosts[index], approvalToken, signal)) {
          removeUnsentNode(studio, board.id, result.id);
          return stop(signal.aborted ? abortReason(signal) : lib.current !== studio.lib().current ? "runChanged" : "storage");
        }
      } catch {
        return stop("uncertain");
      }

      const status = await waitForJob(studio, board.id, result.id, signal);
      if (status !== "finished") return stop(status);
      completed++;
      onCompleted(completed);
    }
    return { status: "finished", completed };
  } finally {
    activeBatches.delete(studio);
  }
}
