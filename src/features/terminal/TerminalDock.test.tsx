import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFilesStore } from "@/features/files/store";
import i18n from "@/lib/i18n";
import type { DirEntry } from "@/lib/ipc";
import { TerminalDock } from "./TerminalDock";
import { ensureTerminalOutputListener, terminalBacklog, terminalDiagnostics } from "./sessions";
import { useTerminalStore } from "./store";

const mocks = vi.hoisted(() => ({
  listen: vi.fn<(onOutput: (chunks: { id: string; data: string }[]) => void) => Promise<() => void>>(),
  grantScope: vi.fn<(path: string) => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<DirEntry[]>>(),
  terminalClose: vi.fn(async () => {}),
  terminalWrite: vi.fn(),
}));
vi.mock("@/lib/events", async (original) => ({
  ...await original<typeof import("@/lib/events")>(), listenTerminalOutput: mocks.listen,
}));
vi.mock("@/lib/ipc", async (original) => ({ ...await original<typeof import("@/lib/ipc")>(), ipc: mocks }));
vi.mock("./TerminalView", () => ({ TerminalView: () => <div data-testid="terminal-view" /> }));

const workspace = "/projects/current";
const otherWorkspace = "/projects/other";
const openFile = vi.fn(async () => {});
const initialOpenFile = useFilesStore.getState().openFile;
const activeId = (path = workspace) => useTerminalStore.getState().activeByWorkspace[path];

let root: Root;
let host: HTMLDivElement;
let output: Parameters<typeof mocks.listen>[0];

function button(label: string) {
  const match = Array.from(host.querySelectorAll("button")).find((element) =>
    element.getAttribute("aria-label") === label || element.textContent === label,
  );
  if (!match) throw new Error("Missing button " + label);
  return match;
}

function row(path: string) {
  const match = Array.from(host.querySelectorAll("li button")).find((element) => element.textContent?.includes(path));
  if (!(match instanceof HTMLButtonElement)) throw new Error("Missing diagnostic " + path);
  return match;
}

async function render(path = workspace) {
  await act(async () => root.render(<TerminalDock workspacePath={path} />));
}

async function emit(data: string, id = activeId()) {
  await act(async () => output([{ id, data }]));
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("zh");
  mocks.listen.mockImplementation(async (listener) => { output = listener; return () => {}; });
  ensureTerminalOutputListener();
  mocks.grantScope.mockImplementation(async (path) => path.endsWith(".ts") ? path.slice(0, path.lastIndexOf("/")) : path);
  mocks.listDir.mockResolvedValue([{ name: "main.ts", isDir: false, size: 10, mtimeMs: 0 }]);
  useFilesStore.setState({ openFile });
  useTerminalStore.getState().toggle(workspace);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await render();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useTerminalStore.getState().closePanel();
  useTerminalStore.getState().removeWorkspace(workspace);
  useTerminalStore.getState().removeWorkspace(otherWorkspace);
  useFilesStore.setState({ openFile: initialOpenFile });
  vi.unstubAllGlobals();
});

describe("terminal dock diagnostics", () => {
  it("collects once per PTY batch and opens the checked source line only on click", async () => {
    const id = activeId();
    const listener = vi.fn();
    const unsubscribe = terminalDiagnostics(id)!.subscribe(listener);
    await act(async () => output([
      { id, data: "src/main.ts:4:2 - error TS2322: " },
      { id, data: "Mismatch\r\nsrc/main.ts:5: warning: Check type\nordinary output\n" },
    ]));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(button("终端诊断").textContent).toBe("2");
    expect(button("终端诊断").getAttribute("aria-expanded")).toBe("false");
    await act(async () => button("终端诊断").click());
    expect(host.textContent).toContain("Check type");
    expect(host.textContent).not.toContain("ordinary output");
    expect(mocks.grantScope).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
    await act(async () => row("src/main.ts:4:2").click());
    expect(mocks.grantScope.mock.calls).toEqual([[workspace], [workspace + "/src/main.ts"]]);
    expect(mocks.listDir).toHaveBeenCalledWith(workspace + "/src");
    expect(openFile).toHaveBeenCalledExactlyOnceWith(workspace + "/src/main.ts", { from: 4, to: 4 });
    expect(mocks.terminalWrite).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("isolates tabs, preserves diagnostics with the dock closed, and clears only the selected feed", async () => {
    const first = activeId();
    await act(async () => useTerminalStore.getState().newTab(workspace));
    const second = activeId();
    await act(async () => useTerminalStore.getState().closePanel());
    await emit("src/main.ts:5: error: first tab\n", first);
    await emit("src/main.ts:10: error: second tab\n", second);
    await act(async () => useTerminalStore.getState().toggle(workspace));
    await act(async () => button("终端诊断").click());
    expect(host.textContent).toContain("second tab");
    expect(host.textContent).not.toContain("first tab");
    await act(async () => button("清除诊断").click());
    expect(host.textContent).toContain("尚未检测到可定位的编译错误或警告。");
    expect(terminalBacklog(second)).toContain("second tab");
    await act(async () => useTerminalStore.getState().selectTab(workspace, first));
    expect(host.textContent).toContain("first tab");
    await act(async () => useTerminalStore.getState().closeTab(workspace, first));
    await emit("src/main.ts:12: error: late output\n", first);
    expect(terminalDiagnostics(first)).toBeUndefined();
    expect(host.textContent).not.toContain("late output");
  });

  it("rejects a file that resolves outside the workspace and shows the error locally", async () => {
    mocks.grantScope.mockImplementation(async (path) => path.endsWith(".ts") ? otherWorkspace + "/src" : path);
    await emit(otherWorkspace + "/a.ts:1: error: external path\nsrc/main.ts:4: error: symlink\n");
    await act(async () => button("终端诊断").click());
    expect(host.querySelectorAll("li")).toHaveLength(1);
    await act(async () => row("src/main.ts:4").click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("文件必须位于当前工作区内。");
    expect(mocks.listDir).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it.each(["workspace switch", "clear", "collapse"])("drops late navigation after %s", async (change) => {
    const pending = Promise.withResolvers<string>();
    mocks.grantScope.mockImplementation(async (path) => path.endsWith(".ts") ? pending.promise : path);
    await emit("src/main.ts:4: error: queued\n");
    await act(async () => button("终端诊断").click());
    await act(async () => row("src/main.ts:4").click());
    expect(host.querySelector('[role="status"]')?.textContent).toBe("正在检查文件…");
    if (change === "workspace switch") await render(otherWorkspace);
    if (change === "clear") await act(async () => button("清除诊断").click());
    if (change === "collapse") await act(async () => button("终端诊断").click());
    await act(async () => pending.resolve(workspace + "/src"));
    expect(openFile).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("queued");
  });

  it.each([["en", "Terminal diagnostics", "Clear diagnostics"], ["ko", "터미널 진단", "진단 지우기"]])(
    "includes localized %s controls",
    async (language, title, clear) => {
      await act(async () => { await i18n.changeLanguage(language); });
      await act(async () => button(title).click());
      expect(button(clear).getAttribute("aria-disabled")).toBe("true");
      expect(button(title).getAttribute("aria-expanded")).toBe("true");
    },
  );
});
