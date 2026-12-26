import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import i18n from "@/lib/i18n";
import { Blueprints } from "./Blueprints.tsx";
import { blueprintCopy } from "./blueprints.copy";
import type { Board } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(), notifyTurnError: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
const onCreate = vi.fn<(board: Board) => void>();
const close = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn());
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
  });
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  container.className = "va-root";
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<Blueprints onCreate={onCreate} close={close}/>); });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(label: string) {
  const result = [...container.querySelectorAll("button")].find(node =>
    node.textContent?.trim() === label || node.getAttribute("aria-label") === label);
  if (!result) throw new Error("Button not found: " + label);
  return result;
}

async function click(label: string) {
  await act(async () => { button(label).click(); });
}

async function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")!.set!;
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Blueprints dialog", () => {
  it("opens a labelled dialog and creates exactly the previewed graph once", async () => {
    expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
    expect(button("Create canvas").disabled).toBe(true);
    await click("Use example");
    expect(container.querySelectorAll(".vb-preview-row")).toHaveLength(5);
    expect(container.querySelectorAll(".vb-mini-node")).toHaveLength(13);
    await act(async () => { button("Create canvas").click(); button("Create canvas").click(); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0][0].nodes).toHaveLength(13);
    expect(close).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("combines category and search, shows an empty state and recovers the selected template", async () => {
    await click("Template library");
    expect(container.querySelectorAll(".vb-template")).toHaveLength(6);
    await click("Audio");
    expect(container.querySelectorAll(".vb-template")).toHaveLength(1);
    expect(container.querySelector(".vb-template[aria-pressed=true] strong")?.textContent).toBe("Voiceover");
    await fill(container.querySelector<HTMLInputElement>('input[type="search"]')!, "poster");
    expect(container.querySelectorAll(".vb-template")).toHaveLength(0);
    expect(container.textContent).toContain("No templates match your filters.");
    expect(button("Create canvas").disabled).toBe(true);
    await click("Clear filters");
    expect(container.querySelectorAll(".vb-template")).toHaveLength(6);
    await click("Music");
    await click("Create canvas");
    const board = onCreate.mock.calls[0][0];
    expect(board.nodes.map(node => node.data.kind)).toEqual(["prompt", "music"]);
    expect(board.nodes.some(node => node.data.group || node.data.model)).toBe(false);
  });

  it("preserves the entered brief across mode changes and exposes long-input and row limits", async () => {
    const brief = "A 99-shot video about a greenhouse with music";
    const textarea = container.querySelector("textarea")!;
    expect(textarea.maxLength).toBe(1800);
    await fill(textarea, brief);
    expect(container.textContent).toContain("Up to 6 shots");
    expect(container.querySelectorAll(".vb-preview-row")).toHaveLength(7);
    await click("Template library");
    expect(container.querySelector("textarea")?.value).toBe(brief);
    await click("Smart setup");
    expect(container.querySelector("textarea")?.value).toBe(brief);
    await click("Create canvas");
    expect(onCreate.mock.calls[0][0].nodes).toHaveLength(20);
  });

  it.each(["zh", "en", "ko"] as const)("updates all UI, examples and node prompts for %s", async language => {
    await act(async () => { await i18n.changeLanguage(language); });
    const copy = blueprintCopy[language];
    expect(container.querySelector("header b")?.textContent).toBe(copy.ui.title);
    expect(container.querySelector("button[aria-label]")?.getAttribute("aria-label")).toBe(copy.ui.dismiss);
    await click(copy.ui.example);
    expect(container.querySelector("textarea")?.value).toBe(copy.ui.smartExample);
    await click(copy.ui.create);
    const board = onCreate.mock.calls[0][0];
    expect(board.nodes.filter(node => node.data.kind === "prompt")[0].data.text).toContain(copy.brief);
    expect(board.nodes.some(node => node.data.kind === "audio")).toBe(true);
    expect(board.nodes.some(node => node.data.kind === "music")).toBe(true);
  });

  it("supports cancellation and native Escape without creating a board", async () => {
    const dialog = container.querySelector("dialog")!;
    const cancel = new Event("cancel", { cancelable: true });
    await act(async () => { dialog.dispatchEvent(cancel); });
    expect(cancel.defaultPrevented).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    await click("Close");
    expect(close).toHaveBeenCalledTimes(2);
    expect(onCreate).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
