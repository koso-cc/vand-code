import { EditorView } from "@codemirror/view";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pruneMentionIndex } from "@/components/application/ai-chat/mention-files";
import { useBrowserStore } from "@/features/browser/store";
import { ChatCenterPane } from "@/features/chat/ChatCenterPane";
import "@/features/files/EditorPane";
import { useFilesStore } from "@/features/files/store";
import { useGitStore } from "@/features/git/store";
import i18n from "@/lib/i18n";
import type { DirEntry, FileContent, FileIndexEntry, GitStatus, RepositorySummary, SearchHit } from "@/lib/ipc";
import type { Profile } from "../billing";
import { NavigatePanel } from "./NavigatePanel";

const ipc = vi.hoisted(() => ({
  grantScope: vi.fn<(path: string) => Promise<string>>(),
  listDir: vi.fn<(path: string) => Promise<DirEntry[]>>(),
  listFileIndex: vi.fn<(path: string) => Promise<FileIndexEntry[]>>(),
  searchText: vi.fn<(path: string, query: string) => Promise<SearchHit[]>>(),
  readFile: vi.fn<(path: string) => Promise<FileContent>>(),
  gitRepositorySummaries: vi.fn<(paths: string[]) => Promise<RepositorySummary[]>>(),
  gitStatus: vi.fn<(path: string) => Promise<GitStatus>>(),
}));
vi.mock("@/lib/ipc", async (original) => ({ ...await original<typeof import("@/lib/ipc")>(), ipc }));
vi.mock("@/features/chat/split/SplitLayout", () => ({ SplitLayout: () => <div>Chat</div> }));
vi.mock("@/features/browser/BrowserPane", () => ({ BrowserPane: () => null, useBrowserNavSync: () => {} }));
vi.mock("@/features/git/DiffView", () => ({ DiffView: () => <div>Git Diff</div> }));

const workspace = "D:\\Projects\\Vand";
const otherWorkspace = "D:\\Projects\\Other";
const absolute = workspace + "/src/有 空格.md";
const profile: Profile = { email: "test@example.invalid", group_id: 1, group_name: "Test", expires_at: "" };
const initialFiles = useFilesStore.getState();
const initialBrowser = useBrowserStore.getState();
const initialGit = useGitStore.getState();
const onInsert = vi.fn<(text: string) => void>();
const onClose = vi.fn<() => void>();

function fileEntry(name: string, isDir = false): DirEntry {
  return { name, isDir, size: 0, mtimeMs: 0 };
}

function Fixture({ project = workspace }: { project?: string }) {
  const [open, setOpen] = useState(true);
  const openFiles = useFilesStore((state) => state.openFiles);
  const activeFilePath = useFilesStore((state) => state.activeFilePath);
  const activeBrowserId = useBrowserStore((state) => state.activeId);
  const diffView = useGitStore((state) => state.diffView);
  const close = () => { onClose(); setOpen(false); };
  return <>
    <ChatCenterPane
      active={null} engines={[]} workspaces={[]} startNewChat={() => {}}
      composerInputRef={useRef(null)} openFiles={openFiles} activeFilePath={activeFilePath}
      browserTabs={[]} activeBrowserId={activeBrowserId} pluginTabs={[]} activePluginTabId={null}
      pluginHubOpen={false} pluginHubActive={false} missionOpen={false} missionActive={false}
      notesOpen={false} notesActive={false} diffView={diffView} diffStatus={undefined}
      closeDiff={useGitStore.getState().closeDiff}
    />
    {open && <div role="dialog">
      <NavigatePanel workspace={project} sessionId={null} supportsImages={false} profile={profile}
        onClose={close} onInsert={(text) => { onInsert(text); setOpen(false); }} />
    </div>}
  </>;
}

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let host: HTMLDivElement;
let root: Root;

function input() {
  return host.querySelector<HTMLInputElement>(".vand-navigate input")!;
}

async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function button(label: string) {
  const match = Array.from(host.querySelectorAll<HTMLButtonElement>("[role=dialog] button"))
    .find((element) => element.textContent === label);
  if (!match) throw new Error("Button not found: " + label);
  return match;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
const rangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");
beforeAll(() => {
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
});
afterAll(() => {
  if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects);
  else Reflect.deleteProperty(Range.prototype, "getClientRects");
  if (rangeBounds) Object.defineProperty(Range.prototype, "getBoundingClientRect", rangeBounds);
  else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  ipc.grantScope.mockImplementation(async (path) => path === workspace ? workspace : workspace + "\\src");
  ipc.listDir.mockResolvedValue([fileEntry("有 空格.md"), fileEntry("code.ts"), fileEntry("by@name.ts"), fileEntry("code-dir", true)]);
  ipc.listFileIndex.mockResolvedValue([
    { rel: "src/code-dir", isDir: true }, { rel: "src/code.ts", isDir: false }, { rel: "src/有 空格.md", isDir: false },
  ]);
  ipc.searchText.mockResolvedValue([]);
  ipc.readFile.mockResolvedValue({ kind: "text", text: "# Heading\nselected line\nlast line", dataUrl: null, truncated: false });
  useFilesStore.setState({ root: otherWorkspace });
  await i18n.changeLanguage("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Fixture />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  pruneMentionIndex(workspace);
  pruneMentionIndex(otherWorkspace);
  useFilesStore.setState(initialFiles, true);
  useBrowserStore.setState(initialBrowser, true);
  useGitStore.setState(initialGit, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("NavigatePanel", () => {
  it("closes the dialog, dismisses competing surfaces and shows the real Markdown editor at the requested line", async () => {
    await act(async () => {
      useBrowserStore.setState({ activeId: "browser-tab" });
      useGitStore.getState().openDiff(otherWorkspace, { file: "other.md", staged: true });
    });
    await type("d:\\projects\\vand\\src\\有 空格.md:2");
    await act(async () => host.querySelector("form")!.requestSubmit());
    await act(async () => vi.dynamicImportSettled());
    expect(onClose).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(useGitStore.getState().diffView).toBeNull();
    expect(useBrowserStore.getState().activeId).toBeNull();
    expect(useFilesStore.getState().activeFilePath).toBe(absolute);
    expect(ipc.readFile).toHaveBeenCalledExactlyOnceWith(absolute);
    const editor = host.querySelector<HTMLElement>(".cm-editor")!;
    expect(editor).not.toBeNull();
    expect(editor.closest(".invisible")).toBeNull();
    const view = EditorView.findFromDOM(editor)!;
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("selected line");
    expect(useFilesStore.getState().lineLocation).toBeNull();
    expect(onInsert).not.toHaveBeenCalled();
  });

  it("searches the supplied workspace even when the file tree is rooted elsewhere", async () => {
    await type("code");
    expect(ipc.listFileIndex).toHaveBeenCalledExactlyOnceWith(workspace);
    expect(host.querySelector("ul")?.textContent).toBe("src/code.ts");
    await click("src/code.ts");
    expect(input().value).toBe("src/code.ts");
    await click("Open editor");
    await act(async () => vi.dynamicImportSettled());
    expect(useFilesStore.getState().activeFilePath).toBe(workspace + "/src/code.ts");
    expect(useFilesStore.getState().root).toBe(otherWorkspace);
  });

  it("hands a valid mention and optional line to the draft callback before the first message", async () => {
    await type("src/by@name.ts:6");
    await click("Insert into draft");
    expect(onInsert).toHaveBeenCalledExactlyOnceWith('@"/D:/Projects/Vand/src/by@name.ts" (line 6)');
    expect(onClose).not.toHaveBeenCalled();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(ipc.readFile).not.toHaveBeenCalled();
    expect(useFilesStore.getState().openFiles).toEqual([]);
  });

  it("blocks a sibling-workspace path before any native call", async () => {
    await type("D:/Projects/Vand-other/file.ts:3");
    expect(button("Open editor").disabled).toBe(true);
    expect(button("Insert into draft").disabled).toBe(true);
    expect(button("View diff").disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("inside the current workspace");
    expect(ipc.grantScope).not.toHaveBeenCalled();
    expect(ipc.listFileIndex).not.toHaveBeenCalled();
  });

  it("rejects a resolved parent outside the current workspace even if named inside it", async () => {
    ipc.grantScope.mockImplementation(async (path) => path === workspace ? workspace : otherWorkspace + "\\src");
    await type("src/code.ts:2");
    await click("Open editor");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("inside the current workspace");
    expect(ipc.listDir).not.toHaveBeenCalled();
    expect(ipc.readFile).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(["src/missing.ts", "src/code-dir"])("keeps the panel open for %s", async (path) => {
    await type(path);
    await click("Open editor");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not find a file");
    expect(useFilesStore.getState().openFiles).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("opens the existing diff for working-tree changes and closes the dialog", async () => {
    const gitRoot = "D:/Projects/Vand";
    ipc.gitRepositorySummaries.mockResolvedValue([{ path: gitRoot, branch: "main", changed: 1, untracked: 0 }]);
    ipc.gitStatus.mockResolvedValue({ branch: "main", staged: [{ path: "src/code.ts", status: "M" }],
      unstaged: [{ path: "src/code.ts", status: "M" }], untracked: [] });
    await type("src/code.ts");
    await click("View diff");
    expect(ipc.gitStatus).toHaveBeenCalledExactlyOnceWith(gitRoot);
    expect(useGitStore.getState().diffView).toEqual({ workspacePath: gitRoot, target: { file: "src/code.ts", staged: false } });
    expect(host.textContent).toContain("Git Diff");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not read a diff from a repository above the workspace", async () => {
    ipc.gitRepositorySummaries.mockResolvedValue([]);
    await type("src/code.ts");
    await click("View diff");
    expect(ipc.gitStatus).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("workspace root");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores a pending action after the parent remounts for a different workspace", async () => {
    const pending = defer<string>();
    ipc.grantScope.mockImplementation(async (path) => path === workspace ? workspace : pending.promise);
    await type("src/code.ts:2");
    await click("Open editor");
    await act(async () => root.render(<Fixture key="other" project={otherWorkspace} />));
    await act(async () => pending.resolve(workspace + "\\src"));
    expect(onClose).not.toHaveBeenCalled();
    expect(ipc.readFile).not.toHaveBeenCalled();
    expect(input().value).toBe("");
  });

  it("only searches on explicit submission and inserts a selected result as a file-line reference", async () => {
    ipc.searchText.mockResolvedValue([{ path: absolute, line: 2, text: "Selected line" }]);
    await click("Content");
    await type(" selected line ");
    expect(ipc.searchText).not.toHaveBeenCalled();
    expect(ipc.listFileIndex).not.toHaveBeenCalled();
    await click("Search");
    expect(ipc.searchText).toHaveBeenCalledExactlyOnceWith(workspace, "selected line");
    expect(button("Insert into draft").disabled).toBe(true);
    expect(host.textContent).not.toContain("Selected line");
    await click("src/有 空格.md:2");
    expect(onInsert).not.toHaveBeenCalled();
    expect(ipc.readFile).not.toHaveBeenCalled();
    await click("Insert into draft");
    expect(onInsert).toHaveBeenCalledExactlyOnceWith('@"/D:/Projects/Vand/src/有 空格.md" (line 2)');
    expect(ipc.readFile).not.toHaveBeenCalled();
  });

  it("ranks symbol definitions first and opens a reference candidate at its editor line", async () => {
    ipc.searchText.mockResolvedValue([
      { path: absolute, line: 2, text: "resolveFile()" },
      { path: workspace + "/src/code.ts", line: 3, text: "export function resolveFile() {" },
      { path: workspace + "/src/code.ts", line: 4, text: "resolveFileLater()" },
    ]);
    await click("Symbols");
    await type("obj.resolveFile");
    expect(button("Search").disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("single identifier");
    await type("resolveFile");
    await click("Search");
    expect(Array.from(host.querySelectorAll(".vand-navigate-hits li"), (row) => row.textContent)).toEqual([
      "src/code.ts:3Possible definition", "src/有 空格.md:2Possible reference",
    ]);
    await click("src/有 空格.md:2Possible reference");
    await click("Open editor");
    await act(async () => vi.dynamicImportSettled());
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("selected line");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("refreshes file-only suggestions and reruns a search against a new index", async () => {
    await type("code");
    expect(host.querySelector("ul")?.textContent).toBe("src/code.ts");
    ipc.listFileIndex.mockResolvedValueOnce([{ rel: "src/new-code.ts", isDir: false }]);
    await click("Refresh file index");
    expect(host.querySelector("ul")?.textContent).toBe("src/new-code.ts");
    expect(host.textContent).toContain("File index refreshed.");
    expect(ipc.searchText).not.toHaveBeenCalled();
    await click("Content");
    await type("needle");
    ipc.searchText.mockResolvedValue([{ path: absolute, line: 3, text: "needle" }]);
    await click("Search");
    expect(host.textContent).toContain("No eligible matches found.");
    expect(ipc.listFileIndex).toHaveBeenCalledTimes(2);
    await click("Refresh search results");
    expect(ipc.listFileIndex).toHaveBeenCalledTimes(3);
    expect(ipc.searchText.mock.calls).toEqual([[workspace, "needle"], [workspace, "needle"]]);
    expect(button("src/有 空格.md:3")).toBeDefined();
  });

  it("clears older results on edit and ignores their arrival after a newer query", async () => {
    const older = defer<SearchHit[]>();
    ipc.searchText.mockReturnValueOnce(older.promise).mockResolvedValueOnce([
      { path: absolute, line: 2, text: "newer" },
    ]);
    await click("Content");
    await type("older");
    await click("Search");
    expect(button("Search").disabled).toBe(true);
    await type("newer");
    await click("Search");
    expect(button("src/有 空格.md:2")).toBeDefined();
    await act(async () => older.resolve([{ path: absolute, line: 1, text: "older" }]));
    expect(host.querySelector(".vand-navigate-hits")?.textContent).toBe("src/有 空格.md:2");
  });

  it("discards a late search when the workspace changes without remounting the parent", async () => {
    const pending = defer<SearchHit[]>();
    ipc.searchText.mockReturnValueOnce(pending.promise);
    await click("Content");
    await type("needle");
    await click("Search");
    expect(ipc.searchText).toHaveBeenCalledOnce();
    await act(async () => root.render(<Fixture project={otherWorkspace} />));
    await act(async () => pending.resolve([{ path: absolute, line: 2, text: "needle" }]));
    expect(button("Files").getAttribute("aria-pressed")).toBe("true");
    expect(input().value).toBe("");
    expect(host.querySelector(".vand-navigate-hits")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(onInsert).not.toHaveBeenCalled();
  });

  it("recovers from search failure through refresh and shows the display and native limits", async () => {
    ipc.searchText.mockRejectedValueOnce(new Error("native failure")).mockResolvedValueOnce(
      Array.from({ length: 200 }, (_, index) => ({ path: absolute, line: index + 1, text: "needle" })),
    );
    await click("Content");
    await type("needle");
    await click("Search");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not search");
    await click("Refresh search results");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelectorAll(".vand-navigate-hits li")).toHaveLength(30);
    expect(host.textContent).toContain("Showing 30 of 200 eligible matches");
    expect(host.textContent).toContain("The scan reached its match limit.");
  });

  it.each([["zh", "打开编辑器"], ["ko", "편집기 열기"]])("localizes its actions in %s", async (language, label) => {
    await act(async () => { await i18n.changeLanguage(language); });
    expect(button(label).disabled).toBe(true);
  });

  it.each([["zh", "内容", "搜索文件内容", "搜索"], ["ko", "내용", "파일 내용 검색", "검색"]])(
    "localizes workspace search in %s", async (language, mode, label, submit) => {
      await act(async () => { await i18n.changeLanguage(language); });
      await click(mode);
      expect(host.querySelector("label")?.textContent).toBe(label);
      expect(button(submit).disabled).toBe(true);
    },
  );
});
