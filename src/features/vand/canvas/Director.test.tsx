import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import type { Profile } from "../billing";
import { Blueprints } from "./Blueprints";
import { blueprintCopy } from "./blueprints.copy";
import { directorCopy } from "./director-copy";
import { createStudio, type Board, type Studio } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const profile: Profile = {
  email: "director@example.test", group_id: 7, group_name: "Text", group_ids: [7],
  group_names: ["Text"], expires_at: "2099-01-01T00:00:00Z",
};
const draft = { title: "Café", shots: [{ title: "Door", imagePrompt: "Amber light", videoPrompt: "Push in" }] };
const copy = directorCopy.en;
const mockedInvoke = vi.mocked(invoke);
const onCreate = vi.fn<(board: Board) => void>();
const close = vi.fn();
let container: HTMLDivElement;
let root: Root;
let studio: Studio;

function bridge(plan: () => unknown = () => draft) {
  mockedInvoke.mockImplementation(async command => {
    switch (command) {
      case "vand_models": return { models: [{ slug: "gpt-test", input_modalities: ["text"] }] } as never;
      case "vand_plaza": return { groups: [{ id: 7, name: "Text", models: [{ name: "gpt-test" }] }] } as never;
      case "vand_director_plan": return await plan() as never;
      default: throw new Error(`Unexpected command ${command}`);
    }
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  bridge();
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
  });
  await i18n.changeLanguage("en");
  localStorage.clear();
  studio = createStudio(profile.email, "Default");
  container = document.createElement("div");
  container.className = "va-root";
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<Blueprints profile={profile} studio={studio} onCreate={onCreate} close={close}/>); });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function button(text: string) {
  const result = [...container.querySelectorAll("button")].find(element => element.textContent?.trim() === text);
  if (!result) throw new Error(`Missing button ${text}`);
  return result;
}

async function click(text: string) {
  await act(async () => { button(text).click(); });
}

async function change(label: string, value: string) {
  const element = [...container.querySelectorAll<HTMLLabelElement>("label")]
    .find(item => item.firstChild?.textContent === label)?.control;
  if (!element) throw new Error(`Missing field ${label}`);
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}

async function ready() {
  await click(copy.title);
  await change(copy.brief, "A café opens in the morning");
  await change(copy.shots, "1");
  await change(copy.group, "7");
  await change(copy.model, "gpt-test");
}

describe("AI Storyboard Director", () => {
  it("runs one explicitly requested IPC and applies only the reviewed edits", async () => {
    expect(mockedInvoke).not.toHaveBeenCalled();
    await ready();
    expect(mockedInvoke.mock.calls.map(([name]) => name)).toEqual(["vand_models", "vand_plaza"]);
    expect(button(copy.apply).disabled).toBe(true);
    await act(async () => { button(copy.request).click(); button(copy.request).click(); });
    expect(mockedInvoke.mock.calls.filter(([name]) => name === "vand_director_plan")).toEqual([
      ["vand_director_plan", { email: profile.email, request: {
        brief: "A café opens in the morning", group: 7, model: "gpt-test", shotCount: 1, locale: "en",
      } }],
    ]);
    expect(onCreate).not.toHaveBeenCalled();
    await change(copy.boardTitle, "Morning at the café");
    await change(copy.imagePrompt, "");
    expect(button(copy.apply).disabled).toBe(true);
    await change(copy.imagePrompt, "Light falls across the door");
    await change(copy.videoPrompt, "");
    await act(async () => { button(copy.apply).click(); button(copy.apply).click(); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0]).toMatchObject({ name: "Morning at the café", nodes: [
      { data: { kind: "prompt", text: "Door\nLight falls across the door" } }, { data: { kind: "image" } },
    ] });
    expect(close).toHaveBeenCalledTimes(1);
    expect(mockedInvoke).toHaveBeenCalledTimes(3);
  });

  it("blocks a paid draft after a journal failure and retries storage without sending", async () => {
    await ready();
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("disk full"); });
    await click(copy.request);
    expect(mockedInvoke.mock.calls.map(([name]) => name)).toEqual(["vand_models", "vand_plaza"]);
    expect(button(copy.request).disabled).toBe(true);
    write.mockRestore();
    await click("Retry save");
    expect(button(copy.request).disabled).toBe(false);
    expect(mockedInvoke).toHaveBeenCalledTimes(2);
    await click(copy.request);
    expect(mockedInvoke).toHaveBeenCalledTimes(3);
    expect(studio.lib().directorRuns?.[0].status).toBe("completed");
  });

  it("leaves the reviewed draft intact when a later request is declined or returns malformed data", async () => {
    await ready();
    await click(copy.request);
    await change(copy.boardTitle, "My edit");
    bridge(() => null);
    await click(copy.requestAgain);
    expect(container.textContent).toContain(copy.cancelled);
    bridge(() => ({ ...draft, shots: [{ ...draft.shots[0], run: "untrusted" }] }));
    await click(copy.requestAgain);
    expect(container.textContent).toContain(copy.invalidDraft);
    await click(copy.apply);
    expect(onCreate.mock.calls[0][0].name).toBe("My edit");
  });

  it("shares the creative brief with local setup without requesting a paid draft", async () => {
    const local = blueprintCopy.en.ui;
    await click(local.example);
    await click(copy.title);
    expect(container.querySelector("textarea")?.value).toBe(local.smartExample);
    await change(copy.brief, "A lighthouse as the fog clears");
    await click(local.smart);
    expect(container.querySelector<HTMLTextAreaElement>(".vb-brief textarea")?.value).toBe("A lighthouse as the fog clears");
    expect(mockedInvoke.mock.calls.map(([name]) => name)).toEqual(["vand_models", "vand_plaza"]);
  });

  it("discards an in-flight draft when the device profile changes", async () => {
    let finish!: (draft: unknown) => void;
    bridge(() => new Promise(resolve => { finish = resolve; }));
    await ready();
    await click(copy.request);
    expect(container.textContent).toContain(copy.pending);
    await act(async () => { root.render(<Blueprints profile={{ ...profile, email: "new@example.test" }} studio={createStudio("new@example.test", "Default")}
      onCreate={onCreate} close={close}/>); });
    await act(async () => { finish(draft); });
    expect(button(copy.apply).disabled).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each(["zh", "en", "ko"] as const)("renders the director controls in %s", async language => {
    await act(async () => { await i18n.changeLanguage(language); });
    const local = directorCopy[language];
    await click(local.title);
    expect(container.textContent).toContain(local.fee);
    expect(container.textContent).toContain(local.review);
    expect(button(local.request).disabled).toBe(true);
    expect(button(local.apply).disabled).toBe(true);
  });
});
