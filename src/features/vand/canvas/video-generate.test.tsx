import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import i18n from "@/lib/i18n";
import type { Profile } from "../billing";
import { mediaGroups } from "./catalog";
import { Generate } from "./Generate";
import { Context } from "./Nodes";
import { createStudio, link, tile, type Asset, type Board, type Studio, type TileData } from "./studio";
import type { VideoRequestFields } from "./video-options";
import "./copy";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(async () => {}), notifyTurnError: vi.fn(async () => {}) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const native = vi.mocked(invoke);
const profile: Profile = {
  email: "video@example.test", group_id: 15, group_name: "Media group", expires_at: "2099-01-01T00:00:00Z",
};
const frameModel = "sd14-seedance-2.0-fast";
const extendModel = "muse-video-2.0";
const firstFrame = "https://media.example.com/start.jpg";
const lastFrame = "https://media.example.com/end.jpg?signature=a%2Bb";
const sourceVideo = "https://media.example.com/source.mp4";
const frameAsset: Asset = { id: "a".repeat(64), mime: "image/png", bytes: 42 };

function model(name: string, billing_mode: string, video_workflows?: unknown, platform = "openai") {
  return { name, platform, pricing: { billing_mode }, video_workflows };
}
function offer(models: unknown[], more = {}) {
  return { id: 15, name: "Media group", rate_multiplier: 1, models, ...more };
}
const frameOffer = model(frameModel, "per_request", ["first_last_frame"]);
const extendOffer = model(extendModel, "video", ["extend"]);
const groups = mediaGroups({ groups: [offer([frameOffer, extendOffer])] }, profile);

describe("video workflow offers", () => {
  it("requires an authorized group, compatible billing and an explicit route capability", () => {
    const entries = [frameOffer, extendOffer];
    expect(groups[0].models[1].durations).toEqual(Array.from({length:12},(_,i)=>i+4));
    expect(groups[0].models.map(item => item.videoWorkflow)).toEqual(["first_last_frame", "extend"]);
    expect(mediaGroups({ groups: [offer(entries)] }, { ...profile, group_id: 35 })).toEqual([]);
    for (const item of [
      model(frameModel, "per_request"),
      model(frameModel, "per_request", "first_last_frame"),
      model(frameModel, "video", ["first_last_frame"]),
      model(frameModel, "per_request", ["first_last_frame"], "grok"),
      model("sd23-seedance-2.0", "per_request", ["first_last_frame"]),
      model(extendModel, "video", ["first_last_frame"]),
    ]) expect(mediaGroups({ groups: [offer([item])] }, profile)[0].models[0].videoWorkflow).toBeUndefined();
    expect(mediaGroups({ groups: [offer(entries, { seedance_pricing: {} })] }, profile)[0].models.every(item => !item.videoWorkflow)).toBe(true);
    const duplicate = mediaGroups({ groups: [offer([frameOffer, { ...frameOffer, platform: "grok" }])] }, profile)[0].models[0];
    expect(duplicate).toMatchObject({ canGenerate: false, videoWorkflow: undefined });
  });
});

describe("video generation", () => {
  let root: Root;
  let host: HTMLDivElement;
  let studio: Studio;

  beforeEach(async () => {
    localStorage.clear();
    native.mockReset();
    native.mockImplementation(async (command: string) =>
      command === "vand_media_approve" ? "video-permit" : { taskId: "video-fixture" });
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
      close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
    });
    await i18n.changeLanguage("en");
    studio = createStudio(profile.email, "Video");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function render(modelId: string, withReference = false, options?: VideoRequestFields["videoOptions"]) {
    const node = tile("video", { x: 0, y: 0 }, { text: "Continue the shot", model: modelId });
    const asset = tile("asset", { x: 0, y: 0 }, { asset: frameAsset });
    const board: Board = { id: "video", name: "Video", nodes: [node, asset], edges: withReference ? [link(asset.id, node.id)] : [] };
    studio.save({ ...studio.lib(), current: board.id, boards: [board] });
    function Harness() {
      const [data, setData] = useState<TileData & VideoRequestFields>({ ...node.data, videoOptions: options });
      const [edges, setEdges] = useState(board.edges);
      const change = (patch: Partial<TileData> & VideoRequestFields) => setData(current => ({ ...current, ...patch }));
      return <Context.Provider value={{ studio, edit: vi.fn(), inspect: vi.fn(), show: vi.fn(), attach: vi.fn(), save: vi.fn() }}>
        <Generate node={{ ...node, data }} board={{ ...board, edges }} groups={groups} assets={[]} jobs={[]} groupId={15} setGroup={vi.fn()}
          change={change} disconnect={id => setEdges(current => current.filter(edge => edge.id !== id))} bookmark={vi.fn()} importReference={vi.fn()} />
      </Context.Provider>;
    }
    await act(async () => root.render(<Harness />));
  }

  function button(label: string) {
    const element = [...host.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === label);
    if (!element) throw Error(`Missing button ${label}`);
    return element;
  }

  async function fill(index: number, value: string) {
    const element = host.querySelectorAll<HTMLInputElement>('input[type="url"]')[index];
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("requires a source video and sends it once after confirmation through Studio IPC", async () => {
    await render(extendModel);
    expect(button("Generate").disabled).toBe(true);
    await fill(0, "file:///source.mp4");
    expect(button("Generate").disabled).toBe(true);
    await fill(0, sourceVideo);
    await act(async () => button("Generate").click());
    expect(host.querySelector("dialog")?.textContent).toContain(sourceVideo);
    expect(native).not.toHaveBeenCalled();
    await act(async () => {
      const confirm = button("Confirm and generate");
      confirm.click();
      confirm.click();
    });
    const submits = native.mock.calls.filter(([command]) => command === "vand_media_submit");
    expect(submits).toEqual([["vand_media_submit", { email: studio.email, request: expect.objectContaining({
      model: extendModel, references: [], videoOptions: { mode: "extend", previousVideoUrl: sourceVideo },
    }), approvalToken: "video-permit" }]]);
    expect(studio.lib().jobs[0].status).toBe("queued");
    expect(createStudio(profile.email, "Video").lib().jobs[0].request).toMatchObject({
      videoOptions: { mode: "extend", previousVideoUrl: sourceVideo },
    });
  });

  it("requires a start frame, blocks conflicting references and invalidates stale confirmation", async () => {
    await render(frameModel, true);
    await act(async () => button("Use start and end frames").click());
    await fill(1, lastFrame);
    expect(button("Generate").disabled).toBe(true);
    await fill(0, firstFrame);
    expect(host.textContent).toContain("Disconnect the reference images");
    await act(async () => host.querySelector<HTMLButtonElement>(".va-source button")!.click());
    await fill(1, "https://127.0.0.1/end.jpg");
    expect(button("Generate").disabled).toBe(true);
    await fill(1, lastFrame);
    await act(async () => button("Generate").click());
    expect(host.querySelector("dialog")?.textContent).toContain(lastFrame);
    await fill(1, "");
    expect(button("Confirm and generate").disabled).toBe(true);
    const submissions = () => native.mock.calls.filter(([command]) => command === "vand_media_submit");
    expect(submissions()).toEqual([]);
    await act(async () => button("Cancel").click());
    await act(async () => button("Generate").click());
    await act(async () => button("Confirm and generate").click());
    expect(submissions()).toEqual([["vand_media_submit", { email: studio.email, request: expect.objectContaining({
      model: frameModel, references: [], videoOptions: { mode: "first_last_frame", firstFrameUrl: firstFrame },
    }), approvalToken: "video-permit" }]]);
  });

  it("clears frame options when switching models and keeps plain video generation available", async () => {
    await render(frameModel, false, { mode: "first_last_frame", firstFrameUrl: firstFrame, lastFrameUrl: lastFrame });
    const modelPicker = [...host.querySelectorAll("select")].find(select => [...select.options].some(option => option.value === extendModel))!;
    await act(async () => {
      modelPicker.value = extendModel;
      modelPicker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe("");
    expect(button("Generate").disabled).toBe(true);
    await act(async () => {
      modelPicker.value = frameModel;
      modelPicker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector('input[type="url"]')).toBeNull();
    await act(async () => button("Generate").click());
    await act(async () => button("Confirm and generate").click());
    const submitCall = native.mock.calls.find(([command]) => command === "vand_media_submit")!;
    expect(submitCall[1]).toMatchObject({ request: { model: frameModel, references: [] }, approvalToken: "video-permit" });
    expect(submitCall[1]).not.toHaveProperty("request.videoOptions");
  });

  it("sends both native frame roles with their original signed URLs", async () => {
    await render(frameModel, false, { mode: "first_last_frame", firstFrameUrl: firstFrame, lastFrameUrl: lastFrame });
    await act(async () => button("Generate").click());
    await act(async () => button("Confirm and generate").click());
    const submits = native.mock.calls.filter(([command]) => command === "vand_media_submit");
    expect(submits).toEqual([["vand_media_submit", { email: studio.email, request: expect.objectContaining({
      model: frameModel, references: [], videoOptions: { mode: "first_last_frame", firstFrameUrl: firstFrame, lastFrameUrl: lastFrame },
    }), approvalToken: "video-permit" }]]);
  });
});
