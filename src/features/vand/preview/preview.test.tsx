// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { PreviewPanel, pages, stamp } from "./PreviewPanel";

const mocks = vi.hoisted(() => ({
  index: vi.fn(), resolve: vi.fn(), url: vi.fn(), insert: vi.fn(), invoke: vi.fn(),
}));
vi.mock("@/lib/ipc", () => ({ ipc: { listFileIndex: mocks.index } }));
vi.mock("../navigate/navigation", () => ({
  parseLocation: (_: string, path: string) => path.includes("..") ? {} : { location: { relative: path } },
  resolveFile: mocks.resolve,
}));
vi.mock("@/lib/preview-url", () => ({ openFilePreview: mocks.url }));
vi.mock("@/lib/transport", () => ({ invoke: mocks.invoke }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.index.mockResolvedValue([{ rel: "index.html", isDir: false }, { rel: "other.html", isDir: false }]);
  mocks.resolve.mockResolvedValue({ path: "/demo/index.html", relative: "index.html" });
  mocks.url.mockResolvedValue("http://ccgui-preview.localhost/token/index.html");
  await act(async () => root.render(<PreviewPanel workspace="/demo" onInsert={mocks.insert} />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const btn = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.trim() === name)!;
const click = async (el: HTMLElement) => act(async () => el.click());
it("lists only local pages, prioritizing the root index", () => {
  expect(pages("/demo", ["x/index.htm", "../outside.html", "item.js", "index.html", "a.HTML"]
    .map(rel => ({ rel, isDir: false })))).toEqual(["index.html", "a.HTML", "x/index.htm"]);
});
it("requires a deliberate action and keeps the frame isolated", async () => {
  expect(mocks.url).not.toHaveBeenCalled();
  expect(host.querySelector("iframe")).toBeNull();
  await click(btn("Start preview"));
  expect(mocks.url).toHaveBeenCalledWith("/demo/index.html");
  expect(host.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
  await click(btn("Phone"));
  expect(host.querySelector("iframe")?.style.width).toBe("390px");
  await click(btn("Stop"));
  expect(host.querySelector("iframe")).toBeNull();
  expect(mocks.insert).not.toHaveBeenCalled();
});
it("refuses an escaped project path and leaves the draft alone", async () => {
  mocks.resolve.mockResolvedValue({ error: "outsideWorkspace" });
  await click(btn("Start preview"));
  expect(mocks.url).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
});
it("reloads on a saved resource edit and stops checking on close", async () => {
  vi.useFakeTimers();
  const css = {name:"app.css", size:10, mtimeMs:5, isDir:false};
  const page = {name:"index.html", size:10, mtimeMs:5, isDir:false};
  expect(stamp([css,page])).toBe(stamp([page,css]));
  mocks.invoke.mockResolvedValueOnce([page,css]).mockResolvedValue([page,{...css,mtimeMs:6}]);
  await click(btn("Start preview"));
  const frame=host.querySelector("iframe");
  await act(async () => { await vi.advanceTimersByTimeAsync(2200); });
  expect(mocks.invoke).toHaveBeenCalledWith("list_dir", { path: "/demo" });
  expect(host.querySelector("iframe")).not.toBe(frame);
  await click(btn("Stop"));
  const count = mocks.invoke.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(mocks.invoke).toHaveBeenCalledTimes(count);
});
it("inserts the selected path, viewport and comment only on request", async () => {
  await click(btn("Start preview"));
  await click(btn("Phone"));
  await click(btn("Mark a spot"));
  const mark = host.querySelector<HTMLButtonElement>(".vp-mark")!;
  await click(mark);
  const area=host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "Make the hero smaller");
    area.dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(mocks.insert).not.toHaveBeenCalled();
  await click(btn("Add to draft"));
  const msg=mocks.insert.mock.calls[0][0];
  expect(msg).toContain("index.html");
  expect(msg).toContain("390");
  expect(msg).toContain("Make the hero smaller");
  expect(msg).not.toContain("/demo/");
});
