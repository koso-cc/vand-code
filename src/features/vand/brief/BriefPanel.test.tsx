import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "@/features/chat/store";
import { dropComposerState, NO_ATTACHMENT_MOVES } from "@/features/chat/store/attachments";
import { sessionKey } from "@/features/chat/store/persistence";
import { SessionScope } from "@/features/chat/split/session-scope";
import i18n from "@/lib/i18n";
import { ipc } from "@/lib/ipc";
import type { Profile } from "../billing";
import { BriefPanel } from "./BriefPanel";
import * as briefData from "./brief-data";

// Desktop component tests must not open the browser bridge or schedule reconnects in jsdom.
vi.mock("@/lib/transport", () => ({
  isWeb: false, webToken: null,
  invoke: vi.fn(async () => null),
  listen: vi.fn(async () => () => {}),
  serverVersion: vi.fn(async () => null),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace = "D:/Project";
const pending = { engine: "codex", workspacePath: workspace, sessionId: null };
const other = { ...pending, sessionId: "other", workspacePath: "D:/Other" };
const key = sessionKey(pending.engine, pending.sessionId, workspace);
const otherKey = sessionKey(other.engine, other.sessionId, other.workspacePath);
const profile: Profile = { email: "tester@example.org", group_id: 1, group_name: "Test", expires_at: "2099-01-01" };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const imageFile = (name = "design.png") => new File([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], name);
const priorPath = "C:/private/cache/prior.png";
const newPath = "C:/private/cache/new.png";
const prior = { images: [priorPath], previews: { [priorPath]: { url: "data:image/png;base64," + png, name: "prior.png" } }, error: null };
const initial = useChatStore.getState();
const onClose = vi.fn();
const onInsert = vi.fn<(text: string) => void>();
let host: HTMLDivElement;
let root: Root;
let saveImage: ReturnType<typeof saveSpy>;
let readFile: ReturnType<typeof readSpy>;

const saveSpy = () => vi.spyOn(ipc, "savePastedImage").mockResolvedValue(newPath);
const readSpy = () => vi.spyOn(briefData, "readBriefFile");

beforeEach(async () => {
  await i18n.changeLanguage("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  saveImage = saveSpy();
  readFile = readSpy();
  useChatStore.setState({ active: pending, openTabs: [pending, other], archivedSessionKeys: {},
    composerAttachments: {}, composerAttachmentMoves: NO_ATTACHMENT_MOVES, drafts: { [key]: "Earlier draft" } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useChatStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function render({ supportsImages = true, tab = pending as typeof pending | typeof other, scoped = false } = {}) {
  const panel = <BriefPanel workspace={tab.workspacePath} sessionId={tab.sessionId} profile={profile}
    supportsImages={supportsImages} onInsert={onInsert} onClose={onClose} />;
  await act(async () => root.render(scoped ? <SessionScope session={tab}>{panel}</SessionScope> : panel));
}

function button(label: string) {
  const element = [...host.querySelectorAll("button")].find((button) => button.textContent === label);
  if (!element) throw new Error("Missing button " + label);
  return element;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

function editor() {
  return host.querySelector("textarea")!;
}

async function enter(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor(), value);
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(files: File[], expectedReads = files.length) {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const start = readFile.mock.calls.length;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    for (let index = 0; index < expectedReads; index++) await readFile.mock.results[start + index].value;
  });
}

function pauseSave() {
  let finish!: (path: string) => void;
  saveImage.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  return () => finish(newPath);
}

async function prepareImage() {
  await choose([imageFile()]);
  await enter("Add a dashboard.");
  await click("Generate draft");
}

describe("BriefPanel", () => {
  it("previews a picked image and text excerpt, then merges an actual pending-session image on insertion", async () => {
    useChatStore.setState({ composerAttachments: { [key]: prior, [otherKey]: prior } });
    await render();
    await choose([imageFile(), new File(["Buttons must be reachable by keyboard."], "notes.md")]);
    expect(host.querySelector('img[alt="design.png"]')?.getAttribute("src")).toBe("data:image/png;base64," + png);
    expect(host.querySelector("pre")?.textContent).toBe("Buttons must be reachable by keyboard.");
    expect(host.textContent).toContain("Images already in the composer (1)");
    expect(host.textContent).not.toContain("C:/private");
    expect(saveImage).not.toHaveBeenCalled();

    await enter("Build a keyboard-friendly dashboard.");
    await click("Generate draft");
    expect(editor().value).toContain("## Goal and requirements\nBuild a keyboard-friendly dashboard.");
    expect(editor().value).toContain("## Acceptance criteria");
    expect(editor().value).toContain("Text excerpt · notes.md\n> Buttons must be reachable by keyboard.");
    expect(editor().value).not.toContain("C:/private");
    const edited = editor().value + "\n\nUse compact spacing.";
    await enter(edited);
    onInsert.mockImplementationOnce(() => {
      expect(useChatStore.getState().composerAttachments[key].images).toEqual([priorPath, newPath]);
    });
    await click("Insert draft");
    expect(saveImage).toHaveBeenCalledExactlyOnceWith(png, "png");
    expect(onInsert).toHaveBeenCalledExactlyOnceWith(edited);
    expect(useChatStore.getState().composerAttachments[key].previews[newPath].name).toBe("design.png");
    expect(useChatStore.getState().composerAttachments[otherKey]).toBe(prior);
    expect(useChatStore.getState().drafts[key]).toBe("Earlier draft");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("lets a text-only session use an excerpt after removing a selected image", async () => {
    await render({ supportsImages: false });
    await choose([imageFile(), new File(["Spacing reference."], "notes.txt")]);
    await enter("Make the layout compact.");
    expect(button("Generate draft").disabled).toBe(true);
    expect(host.textContent).toContain("This session cannot attach images.");
    await click("Remove design.png");
    await click("Generate draft");
    await click("Insert draft");
    expect(onInsert).toHaveBeenCalledWith(expect.stringContaining("> Spacing reference."));
    expect(saveImage).not.toHaveBeenCalled();
  });

  it("caps the number of files read from a selection", async () => {
    await render();
    const files = Array.from({ length: 5 }, (_, i) => new File(["Reference"], `note-${i}.txt`));
    await choose(files, 4);
    expect(readFile).toHaveBeenCalledTimes(4);
    expect(host.querySelectorAll(".brief-file")).toHaveLength(4);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Some files were skipped.");
  });

  it("targets the scoped split pane while another session is focused", async () => {
    useChatStore.setState({ active: other });
    await render({ scoped: true });
    await prepareImage();
    await click("Insert draft");
    expect(onInsert).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().composerAttachments[key].images).toEqual([newPath]);
    expect(useChatStore.getState().composerAttachments[otherKey]).toBeUndefined();
  });

  it("rejects late saves after the pending key has been retired and reused", async () => {
    await render();
    await prepareImage();
    const finish = pauseSave();
    await click("Insert draft");
    await act(async () => {
      useChatStore.setState((state) => dropComposerState(state, [key]));
      finish();
    });
    expect(onInsert).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerAttachments).toEqual({});
    expect(host.textContent).toContain("The session changed or closed.");
  });

  it("discards a late image result when the parent remounts for another session", async () => {
    await render();
    await prepareImage();
    const finish = pauseSave();
    await click("Insert draft");
    await act(async () => {
      useChatStore.setState({ active: other });
      root.render(<BriefPanel key="other" workspace={other.workspacePath} sessionId={other.sessionId}
        profile={profile} supportsImages onClose={onClose} onInsert={onInsert} />);
    });
    await act(async () => finish());
    expect(editor().value).toBe("");
    expect(onInsert).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerAttachments).toEqual({});
  });

  it("keeps the composer intact on a failed save and allows a retry", async () => {
    await render();
    await prepareImage();
    saveImage.mockRejectedValueOnce(new Error("C:/private/cache access denied"));
    await click("Insert draft");
    expect(onInsert).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerAttachments).toEqual({});
    expect(host.textContent).toContain("Could not insert the draft.");
    expect(host.textContent).not.toContain("C:/private");
    await click("Insert draft");
    expect(onInsert).toHaveBeenCalledTimes(1);
  });

  it("cancels local work without touching existing composer attachments", async () => {
    useChatStore.setState({ composerAttachments: { [key]: prior } });
    await render();
    await prepareImage();
    const finish = pauseSave();
    await click("Insert draft");
    await click("Cancel");
    await act(async () => finish());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onInsert).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerAttachments[key]).toBe(prior);
  });
});

