import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import i18n from "@/lib/i18n";
import { Context } from "./Nodes";
import { Batch } from "./Batch";
import { createStudio, tile, type Board, type Studio } from "./studio";
import type { MediaGroup } from "./catalog";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(async () => {}), notifyTurnError: vi.fn(async () => {}) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const native = vi.mocked(invoke);
let root: Root;
let host: HTMLDivElement;
let studio: Studio;
let board: Board;
let groups: MediaGroup[];
let close: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  localStorage.clear();
  native.mockReset();
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
  });
  await i18n.changeLanguage("en");
  studio = createStudio("batch-ui@example.test", "Batch");
  const node = tile("image", { x: 0, y: 0 }, { text: "ocean" });
  board = { id: "batch-board", name: "Board", nodes: [node], edges: [] };
  studio.save({ ...studio.lib(), current: board.id, boards: [board] });
  groups = [{ id: 15, name: "Media group", models: [{
    id: "gpt-image-2-1k", kind: "image", sizes: ["1K"], resolutions: [], durations: [], aspectRatios: [], minRefs: 0, maxRefs: 4,
    canGenerate: true, pricing: { billingMode: "image", currency: "CNY", unitPrice: 0.1, rate: 1, tiers: [] },
  }] }];
  close = vi.fn();
  host = document.createElement("div");
  host.className = "va-root";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function render(nodeId = board.nodes[0].id, strict = false) {
  await act(async () => {
    const content = <Context.Provider value={{ studio, edit: vi.fn(), inspect: vi.fn(), show: vi.fn(), attach: vi.fn(), save: vi.fn() }}>
      <Batch board={board} node={board.nodes.find(node => node.id === nodeId)!} groups={groups} groupId={15} assets={[]} close={close} />
    </Context.Provider>;
    root.render(strict ? <StrictMode>{content}</StrictMode> : content);
  });
}

function button(label: string): HTMLButtonElement {
  const result = [...host.querySelectorAll("button")].find(element => element.textContent?.trim() === label || element.getAttribute("aria-label") === label);
  if (!result) throw Error(`Missing button ${label}`);
  return result;
}

function inputFor(label: string): HTMLInputElement {
  const wrapper = [...host.querySelectorAll("label")].find(element => element.textContent?.trim() === label);
  if (!wrapper?.querySelector("input")) throw Error(`Missing input ${label}`);
  return wrapper.querySelector("input")!;
}

async function click(label: string) { await act(async () => { button(label).click(); }); }

async function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = element.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Batch component", () => {
  it("requires a separate explicit confirmation and suppresses double-click submission", async () => {
    await render();
    expect(native).not.toHaveBeenCalled();
    await click("Review batch");
    expect(host.textContent).toContain("Review batch");
    expect(host.textContent).toContain("ocean");
    expect(native).not.toHaveBeenCalled();
    let accept!: (value: { taskId: string }) => void;
    native.mockImplementation((command: string) => {
      if (command === "vand_media_approve") return Promise.resolve("batch-permit");
      return new Promise(resolve => { accept = resolve; });
    });
    await act(async () => {
      const confirm = button("Confirm and generate 1 job");
      confirm.click(); confirm.click();
    });
    const submits = native.mock.calls.filter(([cmd]) => cmd === "vand_media_submit");
    expect(submits).toHaveLength(1);
    expect(submits[0]).toEqual(["vand_media_submit", { email: studio.email, request: expect.objectContaining({ prompt: "ocean", kind: "image", model: "gpt-image-2-1k" }), approvalToken: "batch-permit" }]);
    await act(async () => { accept({ taskId: "accepted" }); });
    await click("Stop remaining jobs");
  });

  it("prevents confirmation for unknown costs when a budget is entered", async () => {
    groups[0].models[0].pricing = undefined;
    await render();
    await fill(inputFor("Estimated budget (CNY, optional)"), "10");
    expect(host.textContent).toContain("Some prices are unavailable");
    expect(button("Review batch").disabled).toBe(true);
    expect(native).not.toHaveBeenCalled();
    await fill(inputFor("Estimated budget (CNY, optional)"), "");
    await click("Review batch");
    expect(host.textContent).toContain("Price unavailable");
    expect(button("Confirm and generate 1 job").disabled).toBe(false);
  });

  it("makes a changed confirmation stale even if the input is later restored", async () => {
    await render();
    await click("Review batch");
    const previous = board;
    board = { ...board, nodes: board.nodes.map(node => ({ ...node, data: { ...node.data, text: "changed" } })) };
    await act(async () => { studio.save({ ...studio.lib(), boards: [board] }); });
    await render();
    expect(button("Confirm and generate 1 job").disabled).toBe(true);
    board = previous;
    await act(async () => { studio.save({ ...studio.lib(), boards: [board] }); });
    await render();
    expect(button("Confirm and generate 1 job").disabled).toBe(true);
    await click("Back to settings");
    await click("Review batch");
    expect(button("Confirm and generate 1 job").disabled).toBe(false);
    expect(native).not.toHaveBeenCalled();
  });

  it("rechecks the live store before sending even without a parent rerender", async () => {
    await render();
    await click("Review batch");
    const changed = { ...board, nodes: board.nodes.map(node => ({ ...node, data: { ...node.data, size: "2K" } })) };
    await act(async () => { studio.save({ ...studio.lib(), boards: [changed] }); });
    await click("Confirm and generate 1 job");
    expect(host.textContent).toContain("The inputs or model catalog changed");
    expect(native).not.toHaveBeenCalled();
  });

  it("invalidates confirmation when model pricing changes", async () => {
    await render();
    await click("Review batch");
    groups = groups.map(group => ({ ...group, models: group.models.map(model => ({ ...model, pricing: { ...model.pricing!, unitPrice: 2 } })) }));
    await render();
    expect(button("Confirm and generate 1 job").disabled).toBe(true);
    expect(native).not.toHaveBeenCalled();
  });

  it("lets a removed model be deselected before reviewing a replacement", async () => {
    await render();
    const replacement = { ...groups[0].models[0], id: "replacement-image" };
    groups = [{ ...groups[0], models: [replacement] }];
    await render();
    expect(button("Review batch").disabled).toBe(true);
    await act(async () => {
      inputFor("Model unavailable (gpt-image-2-1k).").click();
      inputFor("replacement-image").click();
    });
    await click("Review batch");
    expect(button("Confirm and generate 1 job").disabled).toBe(false);
    expect(native).not.toHaveBeenCalled();
  });

  it("prevents an old node confirmation after selecting another node", async () => {
    await render();
    await click("Review batch");
    const next = tile("image", { x: 300, y: 0 }, { text: "night" });
    board = { ...board, nodes: [...board.nodes, next] };
    await act(async () => { studio.save({ ...studio.lib(), boards: [board] }); });
    await render(next.id);
    expect(button("Confirm and generate 1 job").disabled).toBe(true);
    expect(native).not.toHaveBeenCalled();
  });

  it("stops unsent items on close while keeping the accepted task", async () => {
    await render();
    await click("Add prompt");
    await fill(host.querySelectorAll("textarea")[1], "night");
    await click("Review batch");
    native.mockImplementation(async (cmd: string) => cmd === "vand_media_approve" ? "batch-permit" : { taskId: "accepted" });
    await click("Confirm and generate 2 jobs");
    await click("Close");
    expect(close).toHaveBeenCalledTimes(1);
    await act(async () => {
      const lib = studio.lib();
      studio.save({ ...lib, jobs: lib.jobs.map(job => ({ ...job, status: "completed", asset: { id: "a".repeat(64), bytes: 120, mime: "image/png" } })) });
    });
    expect(native.mock.calls.filter(([cmd]) => cmd === "vand_media_submit")).toHaveLength(1);
    expect(studio.lib().jobs[0].taskId).toBe("accepted");
  });

  it("stops the queue on unmount while preserving the submitted job", async () => {
    await render();
    await click("Add prompt");
    await fill(host.querySelectorAll("textarea")[1], "night");
    await click("Review batch");
    native.mockImplementation(async (cmd: string) => cmd === "vand_media_approve" ? "batch-permit" : { taskId: "accepted" });
    await click("Confirm and generate 2 jobs");
    await act(async () => { root.render(null); });
    const lib = studio.lib();
    studio.save({ ...lib, jobs: lib.jobs.map(job => ({ ...job, status: "completed", asset: { id: "a".repeat(64), bytes: 120, mime: "image/png" } })) });
    await act(async () => {});
    expect(native.mock.calls.filter(([cmd]) => cmd === "vand_media_submit")).toHaveLength(1);
  });

  it("invalidates a confirmation after a store change and restoration without rerendering the parent", async () => {
    await render();
    await click("Review batch");
    await act(async () => {
      const lib = studio.lib();
      const changed = { ...board, nodes: board.nodes.map(node => ({ ...node, data: { ...node.data, text: "different" } })) };
      studio.save({ ...lib, boards: [changed] });
      studio.save(lib);
    });
    expect(button("Confirm and generate 1 job").disabled).toBe(true);
    expect(native).not.toHaveBeenCalled();
  });

  it("stops unsent work immediately on source mutation while waiting for a result", async () => {
    await render();
    await click("Add prompt");
    await fill(host.querySelectorAll("textarea")[1], "night");
    await click("Review batch");
    native.mockImplementation(async (cmd: string) => cmd === "vand_media_approve" ? "batch-permit" : { taskId: "accepted" });
    await click("Confirm and generate 2 jobs");
    await act(async () => {
      const lib = studio.lib();
      studio.save({ ...lib, boards: lib.boards.map(current => ({ ...current, nodes: current.nodes.map(node => node.id !== board.nodes[0].id ? node :
        { ...node, data: { ...node.data, text: "different" } }) })) });
    });
    expect(host.textContent).toContain("The canvas inputs or model catalog changed. Remaining jobs were stopped.");
    expect(native.mock.calls.filter(([cmd]) => cmd === "vand_media_submit")).toHaveLength(1);
    expect(studio.lib().jobs[0].status).toBe("queued");
  });

  it("closes on Escape without propagating cancellation to the canvas dialog", async () => {
    await render();
    const parentCancel = vi.fn();
    host.addEventListener("cancel", parentCancel);
    const event = new Event("cancel", { bubbles: true, cancelable: true });
    await act(async () => { host.querySelector("dialog")!.dispatchEvent(event); });
    expect(close).toHaveBeenCalledTimes(1);
    expect(parentCancel).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([false, true])("survives StrictMode and inherits the %s dark theme", async dark => {
    document.documentElement.classList.toggle("dark", dark);
    await render(board.nodes[0].id, true);
    expect(host.querySelector("dialog[open]")).not.toBeNull();
    await click("Review batch");
    expect(document.activeElement).toBe(host.querySelector("h2"));
    expect(document.documentElement.classList.contains("dark")).toBe(dark);
    document.documentElement.classList.remove("dark");
  });

  it.each([
    ["zh", "批量生成", "检查并预览", "确认并生成 1 项"],
    ["en", "Batch generation", "Review batch", "Confirm and generate 1 job"],
    ["ko", "일괄 생성", "검토하기", "확인 후 작업 1개 생성"],
  ])("provides the full paid confirmation in %s", async (language, title, review, confirm) => {
    await i18n.changeLanguage(language);
    await render();
    expect(host.textContent).toContain(title);
    await click(review);
    expect(button(confirm).disabled).toBe(false);
    const en = i18n.getResourceBundle("en", "vandCanvasBatch") as Record<string, string>;
    const copy = i18n.getResourceBundle(language, "vandCanvasBatch") as Record<string, string>;
    expect(Object.keys(copy).sort()).toEqual(Object.keys(en).sort());
    expect(native).not.toHaveBeenCalled();
  });
});
