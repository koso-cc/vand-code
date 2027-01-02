import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { ipc, type FileContent, type GitStatus } from "@/lib/ipc";
import { useChatStore } from "@/features/chat/store";
import { sessionKey } from "@/features/chat/store/persistence";
import { EMPTY_SESSION } from "@/features/chat/store/stream";
import { useFilesStore, type OpenFileState } from "@/features/files/store";
import { useGitStore } from "@/features/git/store";
import { checkpointReview, decideReview, listReviews, reviewDiff, type ReviewFile, type ReviewTask } from "./api";
import { TaskReview } from "./TaskReview";
import { supportsWindowsVandOperations } from "../platform";

vi.mock("../platform", () => ({ supportsWindowsVandOperations: vi.fn(() => true) }));
import { refreshAfterUndo } from "./review-safety";

const events = vi.hoisted(() => new EventTarget());
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, callback: EventListener) => {
    events.addEventListener(name, callback);
    return () => events.removeEventListener(name, callback);
  },
}));
vi.mock("./api", () => ({
  listReviews: vi.fn(),
  reviewDiff: vi.fn(),
  decideReview: vi.fn(),
  checkpointReview: vi.fn(),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace = "D:\\Private\\project";
const newFile: ReviewFile = { path: "src/new.ts", kind: "added", added: 4, removed: 0, decision: "pending", reason: null };
const editedFile: ReviewFile = { path: "docs/readme.md", kind: "modified", added: 1, removed: 1, decision: "pending", reason: null };
const originalContent: FileContent = { kind: "text", text: "restored", dataUrl: null, truncated: false };
const myTask: ReviewTask = {
  id: "task-current", sessionId: "current", startedAt: 1_790_000_000_000, endedAt: 1_790_000_001_000,
  status: "completed", model: "gpt-model", partial: false, files: [newFile, editedFile],
};
const otherTask: ReviewTask = {
  ...myTask, id: "task-other", sessionId: "other", endedAt: myTask.endedAt - 100, status: "interrupted", partial: true,
  files: [{ ...newFile, path: "partial.log", kind: "unknown", reason: "unverified" }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function openEntry(path: string): OpenFileState {
  return { path, content: { ...originalContent, text: "after task", encoding: "utf-8" }, loading: false, error: null, loadNonce: 1 };
}

const openPath = "D:/private/project/docs/readme.md";
const newPath = "D:/Private/project/src/new.ts";
const initialChat = useChatStore.getState();
const initialFiles = useFilesStore.getState();

let root: Root;
let host: HTMLDivElement;

async function render(sessionId: string | null = "current", project = workspace) {
  await act(async () => {
    root.render(<TaskReview key={project} workspace={project} sessionId={sessionId} />);
  });
}

function button(label: string, region: ParentNode = document.body): HTMLButtonElement {
  const match = Array.from(region.querySelectorAll("button")).find((item) =>
    item.getAttribute("aria-label") === label || item.textContent?.trim() === label,
  );
  if (!match) throw new Error("Button not found: " + label);
  return match;
}

async function click(label: string, region?: ParentNode) {
  await act(async () => button(label, region).click());
}

function historyDialog() {
  return document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="任务审查"]')!;
}

function readBody() {
  return document.body.textContent ?? "";
}

async function openReview() {
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  trigger.focus();
  await act(async () => trigger.click());
  return historyDialog();
}

async function search(value: string) {
  const field = historyDialog().querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function emit(name: string) {
  await act(async () => { events.dispatchEvent(new Event(name)); });
}

async function chooseFile(path: string) {
  const row = [...historyDialog().querySelectorAll<HTMLButtonElement>(".vr-file-button")].find((item) =>
    item.querySelector("bdi")?.textContent === path,
  );
  expect(row).toBeDefined();
  await act(async () => row!.click());
}

function decisionSnapshot(task: ReviewTask, path: string, decision: ReviewFile["decision"]) {
  return { ...task, files: task.files.map((file) => file.path === path ? { ...file, decision } : file) };
}

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh");
  useChatStore.setState({ openTabs: [], sessions: [], bySession: {}, streamingByKey: {} });
  useFilesStore.setState({ root: "", dirtyPaths: {}, fileStates: {}, openFiles: [], refreshing: false });
  vi.mocked(listReviews).mockResolvedValue([myTask, otherTask]);
  vi.mocked(reviewDiff).mockResolvedValue("--- /private/workspace/secret.ts\n+++ D:/private/secret.ts\n@@ -1 +1 @@\n-old\n+<em>new</em>\n");
  vi.mocked(decideReview).mockResolvedValue(undefined);
  vi.mocked(checkpointReview).mockResolvedValue([]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useChatStore.setState(initialChat);
  useFilesStore.setState(initialFiles);
  vi.restoreAllMocks();
});

describe("TaskReview", () => {
  it("keeps sibling conversation tools usable on macOS without reading review records", async () => {
    vi.mocked(supportsWindowsVandOperations).mockReturnValueOnce(false);
    const openPanel = { current: null };
    await act(async () => root.render(
      <TaskReview workspace="/Users/dev/project" sessionId="current" openPanel={openPanel}>
        <button type="button">Conversation tools</button>
      </TaskReview>,
    ));
    expect(host.textContent).toBe("Conversation tools");
    expect(openPanel.current).toBeNull();
    expect(listReviews).not.toHaveBeenCalled();
  });
  it("requests post-undo Git state even when an earlier status request is still running", async () => {
    const pending = deferred<GitStatus>();
    const fresh: GitStatus = { branch: "main", staged: [], unstaged: [], untracked: [] };
    const probe = vi.spyOn(ipc, "gitStatus").mockReturnValueOnce(pending.promise).mockResolvedValueOnce(fresh);
    const previous = useGitStore.getState().refresh(workspace, true);
    const after = refreshAfterUndo(workspace, editedFile);
    pending.resolve({ ...fresh, behind: 1 });
    await Promise.all([previous, after]);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(useGitStore.getState().statusByWorkspace[workspace]).toEqual(fresh);
  });

  it("scopes history, searches relative paths, and renders diff lines as text", async () => {
    const invalid = { ...newFile, path: "D:/private/hidden.ts" };
    vi.mocked(listReviews).mockResolvedValue([{ ...myTask, files: [...myTask.files, invalid] }, otherTask]);
    await render();
    expect(button("任务审查 · 3 个文件待审")).toBeDefined();
    const dialog = await openReview();
    expect(dialog.textContent).toContain("gpt-model");
    expect(dialog.textContent).toContain("开始时间");
    expect(dialog.textContent).toContain("结束时间");
    expect(dialog.textContent).not.toContain("partial.log");
    expect(dialog.textContent).not.toContain("private");
    expect(dialog.querySelector(".vr-line-add")?.textContent).toContain("+<em>new</em>");
    expect(dialog.querySelector(".vr-line-add em")).toBeNull();
    expect(dialog.querySelector(".vr-line-remove")?.textContent).toContain("-old");
    await click("项目全部", dialog);
    await search("PARTIAL.LOG");
    expect(dialog.textContent).toContain("其他会话");
    expect(dialog.textContent).toContain("已中断");
    expect(dialog.textContent).toContain("部分改动无法审查");
    expect(dialog.textContent).not.toContain(newFile.path);
    await search("missing/");
    expect(dialog.textContent).toContain("没有匹配的文件路径");
    await render("other");
    expect(historyDialog().textContent).toContain("partial.log");
    expect(historyDialog().textContent).not.toContain(newFile.path);
  });

  it("reloads a closed and open history on native events and rejects old snapshots", async () => {
    await render();
    const old = deferred<ReviewTask[]>();
    vi.mocked(listReviews).mockReturnValueOnce(old.promise).mockResolvedValueOnce([otherTask]);
    await emit("vand-reviews-changed");
    await emit("vand-reviews-changed");
    expect(button("任务审查 · 1 个文件待审")).toBeDefined();
    await act(async () => old.resolve([myTask]));
    expect(button("任务审查 · 1 个文件待审")).toBeDefined();
    vi.mocked(listReviews).mockResolvedValue([otherTask]);
    await openReview();
    expect(readBody()).toContain("当前会话暂无任务审查记录");
    vi.mocked(listReviews).mockResolvedValue([myTask, otherTask]);
    await emit("vand-reviews-changed");
    expect(historyDialog().textContent).toContain(newFile.path);
    await emit("vand-reviews-error");
    expect(historyDialog().textContent).toContain("有一项任务审查记录未能保存");
  });

  it("suppresses previous file and project responses after switching", async () => {
    const previousFile = deferred<string>();
    const previousProject = deferred<ReviewTask[]>();
    vi.mocked(reviewDiff).mockReturnValueOnce(previousFile.promise);
    await render();
    await openReview();
    await chooseFile(editedFile.path);
    await act(async () => previousFile.resolve("@@ -1 +1 @@\n+OLD PREVIEW\n"));
    expect(readBody()).not.toContain("OLD PREVIEW");
    vi.mocked(listReviews).mockReturnValueOnce(previousProject.promise).mockResolvedValueOnce([]);
    await emit("vand-reviews-changed");
    await render("current", "D:/Other");
    await act(async () => previousProject.resolve([myTask]));
    expect(button("任务审查")).toBeDefined();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each(["unsupported", "concurrent", "unverified"])("allows keeping a %s file without a diff and blocks undo", async (reason) => {
    const blocked = { ...newFile, reason };
    const record = { ...myTask, partial: true, files: [blocked] };
    vi.mocked(listReviews).mockResolvedValue([record]);
    vi.mocked(reviewDiff).mockRejectedValue("unavailable");
    vi.mocked(decideReview).mockImplementation(async () => {
      vi.mocked(listReviews).mockResolvedValue([decisionSnapshot(record, newFile.path, "kept")]);
    });
    await render();
    const dialog = await openReview();
    expect(dialog.textContent).toContain("没有可显示的文本差异");
    expect(button("撤销…").getAttribute("aria-disabled")).toBe("true");
    await click("撤销…");
    expect(decideReview).not.toHaveBeenCalled();
    await click("保留");
    expect(decideReview).toHaveBeenCalledOnce();
    expect(decideReview).toHaveBeenCalledWith(workspace, myTask.id, newFile.path, "kept");
    expect(dialog.textContent).toContain("已保留");
    expect(document.activeElement).toBe(dialog.querySelector(".vr-file-button[aria-pressed=true]"));
    expect(button("任务审查")).toBeDefined();
  });

  it("requires a separate confirmation and rechecks other sessions and editor drafts", async () => {
    await render();
    await openReview();
    await chooseFile(editedFile.path);
    await click("撤销…");
    expect(readBody()).toContain("首次文件补丁前的内容");
    expect(readBody()).toContain("Git 暂存区");
    expect(decideReview).not.toHaveBeenCalled();
    const confirm = button("确认撤销");
    await act(async () => {
      useFilesStore.setState({ dirtyPaths: { [openPath]: true } });
      confirm.click();
    });
    expect(decideReview).not.toHaveBeenCalled();
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(readBody()).toContain("未保存的编辑");
    await act(async () => {
      useFilesStore.setState({ dirtyPaths: {} });
      useChatStore.setState({
        openTabs: [{ engine: "codex", sessionId: "elsewhere", workspacePath: "D:/PRIVATE/project/nested" }],
        bySession: { "codex/elsewhere": { ...EMPTY_SESSION, queue: [{ id: "q", text: "next", images: [], queuedAt: 1 }] } },
      });
    });
    expect(readBody()).toContain("运行中或排队的任务");
    await click("确认撤销");
    expect(decideReview).not.toHaveBeenCalled();
    await click("取消");
    expect(button("保留").getAttribute("aria-disabled")).toBe("true");
  });

  it("deletes only after explicit confirmation and refreshes the file tree and Git", async () => {
    const refreshGit = vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue(undefined);
    const refreshTree = vi.spyOn(useFilesStore.getState(), "refreshTree").mockResolvedValue(undefined);
    useFilesStore.setState({ root: workspace, fileStates: { [newPath]: openEntry(newPath) }, openFiles: [newPath] });
    const pending = deferred<void>();
    vi.mocked(decideReview).mockImplementation(async () => {
      await pending.promise;
      vi.mocked(listReviews).mockResolvedValue([decisionSnapshot(myTask, newFile.path, "undone")]);
    });
    await render();
    await openReview();
    await click("撤销…");
    expect(readBody()).toContain("将从项目中删除此任务新建的文件");
    expect(document.activeElement?.textContent).toBe("取消");
    const confirm = button("撤销并删除");
    await act(async () => { confirm.click(); confirm.click(); });
    expect(decideReview).toHaveBeenCalledOnce();
    expect(decideReview).toHaveBeenCalledWith(workspace, myTask.id, newFile.path, "undone");
    expect(useFilesStore.getState().openFiles).toEqual([newPath]);
    await act(async () => pending.resolve());
    expect(useFilesStore.getState().openFiles).toEqual([]);
    expect(refreshTree).toHaveBeenCalled();
    expect(refreshGit).toHaveBeenCalledWith(workspace, true);
    expect(readBody()).toContain("已撤销");
  });

  it.each([false, true])("refreshes a clean editor and preserves a late draft (%s)", async (lateDraft) => {
    const pending = deferred<FileContent>();
    const readFile = vi.spyOn(ipc, "readFile").mockReturnValue(pending.promise);
    vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue(undefined);
    useFilesStore.setState({ fileStates: { [openPath]: openEntry(openPath) }, openFiles: [openPath] });
    vi.mocked(decideReview).mockImplementation(async () => {
      vi.mocked(listReviews).mockResolvedValue([decisionSnapshot(myTask, editedFile.path, "undone")]);
    });
    await render();
    await openReview();
    await chooseFile(editedFile.path);
    await click("撤销…");
    await click("确认撤销");
    expect(readFile).toHaveBeenCalledWith(openPath, "utf-8");
    await act(async () => {
      if (lateDraft) useFilesStore.setState({ dirtyPaths: { [openPath]: true } });
      pending.resolve(originalContent);
    });
    expect(useFilesStore.getState().fileStates[openPath].content?.text).toBe(lateDraft ? "after task" : "restored");
    expect(useFilesStore.getState().fileStates[openPath].loadNonce).toBe(lateDraft ? 1 : 2);
  });

  it("localizes native and unexpected failures without showing raw details", async () => {
    vi.mocked(listReviews).mockRejectedValueOnce("D:/private/database");
    await render();
    expect(readBody()).toContain("无法读取项目审查记录");
    expect(readBody()).not.toContain("D:/private");
    await openReview();
    vi.mocked(decideReview).mockRejectedValueOnce("changed").mockRejectedValueOnce(new Error("D:/private/io"));
    await click("撤销…");
    await click("撤销并删除");
    expect(readBody()).toContain("文件已变化");
    await click("保留");
    expect(readBody()).toContain("无法完成此次审查操作");
    expect(readBody()).not.toContain("D:/private");
    await act(async () => { await i18n.changeLanguage("en"); });
    expect(readBody()).toContain("Task review");
    await act(async () => { await i18n.changeLanguage("ko"); });
    expect(readBody()).toContain("작업 검토");
    expect(readBody()).toContain("프로젝트 전체");
  });
});

describe("Task checkpoints", () => {
  async function selectAll() {
    await render();
    await openReview();
    await click("恢复检查点…");
    expect(button("预览恢复").disabled).toBe(true);
    await click("全选");
  }

  it("separates preview from confirmation and updates clean editors and history once", async () => {
    const read = vi.spyOn(ipc, "readFile").mockResolvedValue(originalContent);
    const git = vi.spyOn(useGitStore.getState(), "refresh").mockResolvedValue(undefined);
    useFilesStore.setState({ fileStates: { [openPath]: openEntry(openPath) }, openFiles: [openPath] });
    await selectAll();
    await click("预览恢复");
    const paths = [newFile.path, editedFile.path];
    expect(checkpointReview).toHaveBeenCalledExactlyOnceWith(workspace, myTask.id, paths, false);
    expect(readBody()).toContain("删除新建文件");
    expect(readBody()).toContain("恢复原内容");
    await click("返回选择");
    await click("预览恢复");
    vi.mocked(listReviews).mockResolvedValue([decisionSnapshot(decisionSnapshot(myTask, paths[0], "undone"), paths[1], "undone")]);
    await act(async () => {
      const confirm = button("确认恢复 2 个文件");
      confirm.click();
      confirm.click();
    });
    expect(checkpointReview).toHaveBeenCalledTimes(3);
    expect(checkpointReview).toHaveBeenLastCalledWith(workspace, myTask.id, paths, true);
    expect(decideReview).not.toHaveBeenCalled();
    expect(readBody()).toContain("已从检查点恢复 2 个文件");
    expect(read).toHaveBeenCalledTimes(1);
    expect(git).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.classList.contains("vr-file-button")).toBe(true);
  });

  it("only selects visible eligible files and handles a conflict on confirmation", async () => {
    await render();
    await openReview();
    await search("docs");
    await click("恢复检查点…");
    await click("全选");
    await click("预览恢复");
    vi.mocked(checkpointReview).mockResolvedValueOnce([editedFile.path]);
    await click("确认恢复 1 个文件");
    expect(checkpointReview).toHaveBeenLastCalledWith(workspace, myTask.id, [editedFile.path], true);
    const warning = document.querySelector(".vr-checkpoint [role=alert]")?.textContent;
    expect(warning).toContain(editedFile.path);
    expect(warning).toContain("未写入任何文件");
    expect(readBody()).not.toContain("已从检查点恢复");
    expect(button("预览恢复")).toBeDefined();
  });

  it("blocks queued work and drafts even after preview", async () => {
    await selectAll();
    await click("预览恢复");
    await act(async () => useFilesStore.setState({ dirtyPaths: { [openPath]: true } }));
    expect(button("确认恢复 2 个文件").disabled).toBe(true);
    await act(async () => {
      useFilesStore.setState({ dirtyPaths: {} });
      useChatStore.setState({
        openTabs: [{ engine: "codex", sessionId: "current", workspacePath: workspace } as typeof initialChat.openTabs[number]],
        bySession: { [sessionKey("codex", "current", workspace)]: { ...EMPTY_SESSION, queue: [{ id: "queued", text: "next", images: [], queuedAt: 1 }] } },
      });
    });
    expect(button("确认恢复 2 个文件").disabled).toBe(true);
    expect(checkpointReview).toHaveBeenCalledTimes(1);
  });

  it("never reports a failed compensation as success or offers a blind retry", async () => {
    await selectAll();
    await click("预览恢复");
    vi.mocked(checkpointReview).mockRejectedValueOnce("incomplete");
    await click("确认恢复 2 个文件");
    expect(readBody()).toContain("部分文件可能已改变");
    expect(button("预览恢复").disabled).toBe(true);
    expect(readBody()).not.toContain("已从检查点恢复");
  });

  it("hides the idle trigger button under quietWhenIdle and shows it once pending files arrive", async () => {
    vi.mocked(listReviews).mockResolvedValueOnce([]);
    await act(async () => {
      root.render(<TaskReview quietWhenIdle workspace={workspace} sessionId="current" />);
    });
    expect(host.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
    vi.mocked(listReviews).mockResolvedValueOnce([myTask]);
    await emit("vand-reviews-changed");
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain("2");
  });
});
