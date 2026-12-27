import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { estimate, estimateAmount, type MediaGroup, type MediaModel } from "./catalog";
import { batchModels, MAX_BATCH_JOBS, preflightBatch, runBatch, type BatchDraft, type BatchPlan } from "./batch-core";
import { createStudio, inputs, link, tile, type Asset, type Board, type Job, type Studio } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(async () => {}), notifyTurnError: vi.fn(async () => {}) }));

const native = vi.mocked(invoke);
const image = (id = "image-a", price = 0.1): MediaModel => ({
  id, kind: "image", sizes: ["1K", "2K"], resolutions: [], durations: [], aspectRatios: [], minRefs: 0, maxRefs: 4,
  canGenerate: true, pricing: { billingMode: "image", currency: "CNY", rate: 1, unitPrice: price, tiers: [] },
});
const video = (): MediaModel => ({
  ...image("video-a"), kind: "video", sizes: [], resolutions: ["480p", "720p"], durations: [4, 5, 6], aspectRatios: ["16:9", "9:16"],
  pricing: { billingMode: "video", currency: "CNY", rate: 2, tiers: [{ label: "480p", price: 0.1 }, { label: "720p", price: 0.2 }] },
});
const reference: Asset = { id: "a".repeat(64), mime: "image/png", bytes: 1024 };

function fixture(models = [image(), image("image-b", 0.2)]) {
  const node = tile("image", { x: 10, y: 20 }, { text: "original", size: "2K" });
  const board: Board = { id: "board-a", name: "A", nodes: [node], edges: [] };
  const groups: MediaGroup[] = [{ id: 15, name: "Media", models }];
  const draft: BatchDraft = { group: 15, models: models.map(model => model.id), prompts: ["  ocean  ", "night"], budget: "" };
  return { node, board, groups, draft, groupId: 15, assets: [] as Asset[], jobs: [] as Job[] };
}

function requiredPlan(value: ReturnType<typeof fixture>): BatchPlan {
  const checked = preflightBatch(value);
  expect(checked.issue).toBeUndefined();
  expect(checked.plan).toBeDefined();
  return checked.plan!;
}

beforeEach(() => { localStorage.clear(); native.mockReset(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("batch prices and preflight", () => {
  it.each(["audio", "music"] as const)("preserves the catalog's authorized %s per-request estimate", kind => {
    const model: MediaModel = {
      id: `${kind}-output`, kind, sizes: [], resolutions: [], durations: [], aspectRatios: [], minRefs: 0, maxRefs: 0,
      canGenerate: true, pricing: { billingMode: "per_request", currency: "CNY", rate: 1.5, unitPrice: 0.2, tiers: [] },
    };
    expect(estimateAmount(model, { references: [] })).toBeCloseTo(0.3, 12);
  });

  it("shares numeric prices with the existing single-output quote", () => {
    const model = image();
    expect(estimateAmount(model, { size: "2K", references: [] })).toBe(0.1);
    expect(estimate(model, { size: "2K", references: [] }, "zh")).toBe("预计 CNY 0.10，按实际结算");
    expect(estimate(model, { size: "2K", references: [] }, "en")).toBe("Estimated CNY 0.10. Subject to actual settlement");
    model.pricing!.timeDependent = true;
    expect(estimateAmount(model, { size: "2K", references: [] })).toBeUndefined();
    expect(estimate(model, { size: "2K", references: [] }, "zh")).toBe("按张及尺寸档位计费，分时或高峰倍率适用，按实际结算");
  });

  it("creates a deterministic prompt-major cross product and prices every item", () => {
    const plan = requiredPlan(fixture());
    expect(plan.items.map(({ request }) => [request.prompt, request.model])).toEqual([
      ["ocean", "image-a"], ["ocean", "image-b"], ["night", "image-a"], ["night", "image-b"],
    ]);
    expect(plan.items.every(item => item.request.group === 15 && item.request.size === "2K")).toBe(true);
    expect(plan.total).toBeCloseTo(0.6, 10);
  });

  it("adapts settings per model and explicitly prices video duration and resolution", () => {
    const context = fixture([video()]);
    context.node.data.kind = "video";
    context.node.data.duration = 6;
    context.node.data.resolution = "720p";
    const plan = requiredPlan(context);
    expect(plan.items[0].request).toMatchObject({ kind: "video", size: undefined, duration: 6, resolution: "720p", aspectRatio: "16:9" });
    expect(plan.items[0].amount).toBeCloseTo(2.4, 12);
    context.node.data.duration = 60;
    expect(requiredPlan(context).items[0].request.duration).toBe(4);
  });

  it("keeps request counts bounded including empty selections", () => {
    const context = fixture([image()]);
    context.draft.prompts = Array(MAX_BATCH_JOBS).fill("ocean");
    expect(requiredPlan(context).items).toHaveLength(MAX_BATCH_JOBS);
    context.draft.prompts.push("one more");
    expect(preflightBatch(context).issue?.key).toBe("tooMany");
    context.draft.models = [];
    expect(preflightBatch(context).issue?.key).toBe("chooseModels");
    context.draft.models = ["image-a"];
    context.draft.prompts = [];
    expect(preflightBatch(context).issue?.key).toBe("invalidPrompt");
  });

  it.each([["empty", ""], ["whitespace", " \n "], ["too long", "x".repeat(4001)], ["null character", "ab\0cd"]])("rejects invalid prompt %s", (_, prompt) => {
    const context = fixture();
    context.draft.prompts = ["valid", prompt];
    expect(preflightBatch(context).issue).toEqual({ key: "invalidPrompt", values: { number: 2 } });
  });

  it("accepts the exact prompt boundary and preserves multiline prompts", () => {
    const context = fixture();
    context.draft.prompts = ["x".repeat(4000), "first\nsecond 🌊"];
    expect(requiredPlan(context).items[2].request.prompt).toBe("first\nsecond 🌊");
  });

  it("rejects missing, duplicate, disabled and mismatched models and groups", () => {
    const context = fixture();
    context.draft.models = ["absent"];
    expect(preflightBatch(context).issue?.key).toBe("invalidModel");
    context.draft.models = ["image-a", "image-a"];
    expect(preflightBatch(context).issue?.key).toBe("invalidModel");
    context.draft.models = ["image-a"];
    context.groups[0].models[0].canGenerate = false;
    expect(preflightBatch(context).issue?.key).toBe("invalidModel");
    context.groups[0].models[0] = video();
    expect(preflightBatch(context).issue?.key).toBe("invalidModel");
    context.groups[0].models = [image(), image()];
    expect(batchModels(context.groups[0], "image")).toEqual([]);
    context.groups = [];
    expect(preflightBatch(context).issue?.key).toBe("invalidGroup");
  });

  it("supports only image and video source nodes even after Kind expands", () => {
    const context = fixture();
    context.node.data.kind = "asset";
    expect(preflightBatch(context).issue?.key).toBe("sourceChanged");
    expect(batchModels(context.groups[0], "prompt")).toEqual([]);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid group id %s", group => {
    const context = fixture();
    context.draft.group = group;
    context.groups[0].id = group;
    expect(preflightBatch(context).issue?.key).toBe("invalidGroup");
  });

  it("rejects duplicate authorized group ids", () => {
    const context = fixture();
    context.groups.push({ ...context.groups[0] });
    expect(preflightBatch(context).issue?.key).toBe("invalidGroup");
  });

  it.each(["-1", "NaN", "Infinity", "1e2", "1.00001", "￥1", "1,000", "1.2oops", "1e999"])("rejects malformed budget %j", budget => {
    const context = fixture();
    context.draft.budget = budget;
    expect(preflightBatch(context).issue?.key).toBe("invalidBudget");
  });

  it("accepts exact budgets despite floating-point accumulation and stops over-budget totals", () => {
    const context = fixture();
    context.draft.prompts = ["ocean"];
    context.draft.budget = " .3 ";
    expect(requiredPlan(context).budget).toBe(0.3);
    context.draft.budget = "0.2999";
    const rejected = preflightBatch(context);
    expect(rejected.issue?.key).toBe("overBudget");
    expect(rejected.plan?.total).toBeCloseTo(0.3, 14);
  });

  it("keeps tiny nonzero prices distinct from free prices when checking zero budget", () => {
    const context = fixture([image("image-a", 1e-12)]);
    context.draft.budget = "0";
    expect(preflightBatch(context).issue?.key).toBe("overBudget");
    context.groups[0].models[0].pricing!.unitPrice = 0;
    expect(requiredPlan(context).total).toBe(0);
  });

  it("permits unknown estimates only when no budget is set", () => {
    const context = fixture();
    context.groups[0].models[1].pricing = undefined;
    expect(requiredPlan(context).total).toBeUndefined();
    context.draft.budget = "1000";
    expect(preflightBatch(context).issue?.key).toBe("unknownBudget");
  });

  it("cannot treat overflow or time-dependent prices as a known budget total", () => {
    const context = fixture([image("image-a", 1e308)]);
    context.draft.budget = "100";
    expect(preflightBatch(context).issue?.key).toBe("unknownBudget");
    context.groups[0].models[0] = { ...image(), pricing: { ...image().pricing!, timeDependent: true } };
    expect(preflightBatch(context).issue?.key).toBe("unknownBudget");
  });

  it("validates reference images, native limits and per-model minimums", () => {
    const context = fixture([image()]);
    const ref = tile("asset", { x: -300, y: 0 }, { asset: reference });
    context.board.nodes.push(ref);
    context.board.edges.push(link(ref.id, context.node.id));
    expect(preflightBatch(context).issue?.key).toBe("missingReference");
    context.assets = [reference];
    expect(requiredPlan(context).items[0].request.references).toEqual([reference.id]);
    expect(requiredPlan(context).referenceSources).toEqual([ref.id]);
    context.groups[0].models[0].maxRefs = 0;
    expect(preflightBatch(context).issue?.key).toBe("referenceLimit");
    context.groups[0].models[0].maxRefs = 4;
    context.assets = [{ ...reference, bytes: 21 * 1024 * 1024 }];
    expect(preflightBatch(context).issue?.key).toBe("largeReferences");
    context.assets = [{ ...reference, bytes: 0 }];
    expect(preflightBatch(context).issue?.key).toBe("missingReference");
    context.board.edges = [];
    context.groups[0].models[0].minRefs = 1;
    expect(preflightBatch(context).issue?.key).toBe("referenceLimit");
  });

  it.each(["bad size", "".padEnd(33, "1")])("rejects malformed native settings %j", size => {
    const context = fixture([image()]);
    context.groups[0].models[0].sizes = [size];
    expect(preflightBatch(context).issue?.key).toBe("invalidParams");
  });

  it("tracks model prices, raw prompts and references in the confirmation signature", () => {
    const context = fixture();
    const first = requiredPlan(context).signature;
    context.groups[0].models[0].pricing!.unitPrice = 2;
    expect(requiredPlan(context).signature).not.toBe(first);
    const second = requiredPlan(context).signature;
    context.node.data.text += "changed";
    expect(requiredPlan(context).signature).not.toBe(second);
  });

  it.each(["short-id", "A".repeat(64)])("rejects reference identifiers outside the native contract %s", id => {
    const context = fixture([image()]);
    const asset = { ...reference, id };
    const ref = tile("asset", { x: 0, y: 0 }, { asset });
    context.board.nodes.push(ref);
    context.board.edges = [link(ref.id, context.node.id)];
    context.assets = [asset];
    expect(preflightBatch(context).issue?.key).toBe("missingReference");
  });

  it("rejects a fifth reference image despite a wider advertised model limit", () => {
    const context = fixture([image()]);
    context.groups[0].models[0].maxRefs = 20;
    for (let index = 0; index < 5; index++) {
      const asset = { ...reference, id: String(index).repeat(64) };
      const ref = tile("asset", { x: 0, y: 0 }, { asset });
      context.board.nodes.push(ref);
      context.board.edges.push(link(ref.id, context.node.id));
      context.assets.push(asset);
    }
    expect(preflightBatch(context).issue).toEqual({ key: "referenceLimit", values: { model: "image-a", min: 0, max: 4, count: 5 } });
  });

  it("requires a resolved connected image and rejects video references", () => {
    const context = fixture([image()]);
    const ref = tile("image", { x: 0, y: 0 });
    context.board.nodes.push(ref);
    context.board.edges = [link(ref.id, context.node.id)];
    expect(preflightBatch(context).issue?.key).toBe("missingReference");
    ref.data.asset = { ...reference, mime: "video/mp4" };
    context.assets = [ref.data.asset];
    expect(preflightBatch(context).issue?.key).toBe("missingReference");
  });

  it("rejects catalogue durations outside the native request contract", () => {
    const context = fixture([video()]);
    context.node.data.kind = "video";
    context.groups[0].models[0].durations = [61];
    expect(preflightBatch(context).issue?.key).toBe("invalidParams");
    context.node.data.kind = "image";
    context.groups[0].models[0] = { ...image(), durations: [4] };
    context.draft.models = ["image-a"];
    expect(preflightBatch(context).issue?.key).toBe("invalidParams");
  });
});

function execution() {
  const context = fixture([image()]);
  const studio = createStudio("batch@example.test", "Batch");
  studio.save({ ...studio.lib(), current: context.board.id, boards: [context.board] });
  const currentPlan = () => {
    const board = studio.lib().boards.find(candidate => candidate.id === context.board.id)!;
    const node = board?.nodes.find(candidate => candidate.id === context.node.id);
    if (!node) return;
    const checked = preflightBatch({ ...context, board, node, jobs: studio.lib().jobs });
    return checked.issue ? undefined : checked.plan;
  };
  return { ...context, studio, currentPlan, plan: requiredPlan(context), controller: new AbortController(), costs: ["CNY 0.10", "CNY 0.10"] };
}

function finishJob(studio: Studio, index = 0, patch: Partial<Job> = {}) {
  const lib = studio.lib();
  const job = lib.jobs[index];
  studio.save({ ...lib, jobs: lib.jobs.map(candidate => candidate.id === job.id ? { ...candidate, status: "completed", asset: reference, ...patch } : candidate) });
}

async function flush() { for (let at = 0; at < 8; at++) await Promise.resolve(); }

describe("sequential batch execution", () => {
  it("submits only after the previous job completes and creates independent result nodes", async () => {
    const context = execution();
    const { studio, plan, controller } = context;
    const completed = vi.fn();
    native.mockResolvedValueOnce({ taskId: "first" }).mockResolvedValueOnce({ taskId: "second" });
    const pending = runBatch(studio, plan, context.currentPlan, context.costs, controller.signal, completed, "test-batch-permit");
    await flush();
    expect(native).toHaveBeenCalledTimes(1);
    expect(studio.lib().boards[0].nodes).toHaveLength(2);
    expect(studio.lib().boards[0].nodes[0].data.run).toBeUndefined();
    finishJob(studio);
    await flush();
    expect(native).toHaveBeenCalledTimes(2);
    finishJob(studio);
    expect(await pending).toEqual({ status: "finished", completed: 2 });
    const generated = studio.lib().boards[0].nodes.slice(1);
    expect(new Set(generated.map(node => node.id)).size).toBe(2);
    expect(generated.map(node => node.data.text)).toEqual(["ocean", "night"]);
    expect(completed.mock.calls).toEqual([[1], [2]]);
  });

  it.each(["media_submit_uncertain", "media_invalid_request"])("stops after failed or unconfirmed POST %s with no retry", async error => {
    const context = execution();
    native.mockRejectedValueOnce(error);
    const result = await runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    expect(result).toEqual({ status: error.includes("uncertain") ? "uncertain" : "failed", completed: 0 });
    expect(native).toHaveBeenCalledTimes(1);
    expect(context.studio.lib().boards[0].nodes).toHaveLength(2);
  });

  it.each(["failed", "expired", "uncertain"] as const)("stops on later job status %s", async status => {
    const context = execution();
    native.mockResolvedValueOnce({ taskId: "first" });
    const result = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    await flush();
    finishJob(context.studio, 0, { status, asset: undefined });
    expect((await result).status).toBe(status === "uncertain" ? "uncertain" : "failed");
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("stops when polling becomes offline without triggering a poll or retry", async () => {
    const context = execution();
    native.mockResolvedValueOnce({ taskId: "first" });
    const result = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    await flush();
    context.studio.state.setState({ offline: [context.studio.lib().jobs[0].id] });
    expect((await result).status).toBe("uncertain");
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("blocks sending if the confirmed inputs changed", async () => {
    const context = execution();
    context.draft.prompts[0] = "changed";
    expect((await runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit")).status).toBe("runChanged");
    expect(native).not.toHaveBeenCalled();
    expect(context.studio.lib().boards[0].nodes).toHaveLength(1);
  });

  it("checks changed prices before sending the next item", async () => {
    const context = execution();
    native.mockResolvedValueOnce({ taskId: "first" });
    const result = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    await flush();
    context.groups[0].models[0].pricing!.rate = 2;
    finishJob(context.studio);
    expect(await result).toEqual({ status: "runChanged", completed: 1 });
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("blocks a pre-aborted batch before creating nodes", async () => {
    const context = execution();
    context.controller.abort();
    expect(await runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit"))
      .toEqual({ status: "stopped", completed: 0 });
    expect(context.studio.lib().boards[0].nodes).toHaveLength(1);
    expect(native).not.toHaveBeenCalled();
  });

  it("cancels during an in-flight POST and keeps the sent job without sending the next", async () => {
    const context = execution();
    let accepted!: (value: { taskId: string }) => void;
    native.mockImplementationOnce(() => new Promise(resolve => { accepted = resolve; }));
    const result = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    await vi.waitFor(() => expect(native).toHaveBeenCalledTimes(1));
    context.controller.abort();
    accepted({ taskId: "first" });
    expect((await result).status).toBe("stopped");
    expect(native).toHaveBeenCalledTimes(1);
    expect(context.studio.lib().jobs[0].taskId).toBe("first");
  });

  it("cancels while awaiting a generated result and removes its subscription", async () => {
    const context = execution();
    const subscribe = vi.spyOn(context.studio.state, "subscribe");
    native.mockResolvedValueOnce({ taskId: "first" });
    const result = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    await flush();
    context.controller.abort();
    expect((await result).status).toBe("stopped");
    expect(subscribe).toHaveBeenCalledTimes(1);
    finishJob(context.studio);
    await flush();
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("stops when the active board changes", async () => {
    const context = execution();
    native.mockResolvedValueOnce({ taskId: "first" });
    const result = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    await flush();
    const board: Board = { id: "other", name: "Other", nodes: [], edges: [] };
    context.studio.save({ ...context.studio.lib(), current: board.id, boards: [...context.studio.lib().boards, board] });
    expect((await result).status).toBe("runChanged");
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("refuses overlapping batches for the same studio", async () => {
    const context = execution();
    native.mockResolvedValueOnce({ taskId: "first" });
    const first = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    expect((await runBatch(context.studio, context.plan, context.currentPlan, context.costs, new AbortController().signal, vi.fn(), "test-batch-permit")).status).toBe("busy");
    context.controller.abort();
    await first;
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("never submits if saving the new result node fails", async () => {
    const context = execution();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("disk full"); });
    expect((await runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit")).status).toBe("storage");
    expect(native).not.toHaveBeenCalled();
    expect(context.studio.lib().boards[0].nodes).toHaveLength(1);
  });

  it("removes an unsent node when cancellation happens immediately after saving it", async () => {
    const context = execution();
    const unsubscribe = context.studio.state.subscribe(state => {
      if (state.lib.boards[0].nodes.length > 1) context.controller.abort();
    });
    const result = await runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    unsubscribe();
    expect(result.status).toBe("stopped");
    expect(context.studio.lib().boards[0].nodes).toHaveLength(1);
    expect(native).not.toHaveBeenCalled();
  });

  it("does not send and removes the unsent node if the submission journal fails", async () => {
    const context = execution();
    const original = Storage.prototype.setItem;
    let writes = 0;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (++writes === 2) throw Error("journal full");
      original.call(this, key, value);
    });
    const result = await runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    expect(result.status).toBe("storage");
    expect(context.studio.lib().boards[0].nodes).toHaveLength(1);
    expect(context.studio.lib().jobs).toHaveLength(0);
    expect(native).not.toHaveBeenCalled();
  });

  it("stops on an invalid completed response without creating a second task", async () => {
    const context = execution();
    native.mockResolvedValueOnce({ taskId: "first" });
    const result = runBatch(context.studio, context.plan, context.currentPlan, context.costs, context.controller.signal, vi.fn(), "test-batch-permit");
    await flush();
    finishJob(context.studio, 0, { asset: undefined });
    expect((await result).status).toBe("uncertain");
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("keeps references connected on the independent output node without doubling linked prompts", async () => {
    const context = execution();
    const source = tile("prompt", { x: 0, y: 0 }, { text: "linked text" });
    const ref = tile("asset", { x: -300, y: 0 }, { asset: reference });
    const board = { ...context.board, nodes: [...context.board.nodes, source, ref],
      edges: [link(source.id, context.node.id), link(ref.id, context.node.id)] };
    context.board = board;
    context.assets = [reference];
    context.draft.prompts = ["linked text\noriginal"];
    const plan = requiredPlan(context);
    context.studio.save({ ...context.studio.lib(), boards: [board] });
    native.mockResolvedValueOnce({ taskId: "first" });
    const result = runBatch(context.studio, plan, () => plan, ["fee"], context.controller.signal, vi.fn(), "test-batch-permit");
    await flush();
    const live = context.studio.lib().boards[0];
    const output = live.nodes[live.nodes.length - 1];
    expect(inputs(live, output, context.studio.lib().jobs)).toMatchObject({ prompt: "linked text\noriginal", references: [reference.id], missing: false });
    finishJob(context.studio);
    expect((await result).status).toBe("finished");
  });
});
