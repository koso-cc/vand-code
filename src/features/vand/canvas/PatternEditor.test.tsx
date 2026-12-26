import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { PatternEditor } from "./PatternEditor";
import { createPattern, type Pattern } from "./pattern";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const renderAudio = vi.hoisted(() => vi.fn(() => new Uint8Array(46)));
vi.mock("./pattern", async original => ({ ...await original<typeof import("./pattern")>(), renderPattern: renderAudio }));

let host: HTMLDivElement;
let root: Root;
let changed = vi.fn<(pattern: Pattern) => void>();
let audios: MockAudio[];
let createURL: ReturnType<typeof vi.fn>;
let revokeURL: ReturnType<typeof vi.fn>;

class MockAudio {
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeupdate: (() => void) | null = null;
  currentTime = 0;
  src = "";
  loop = true;
  play = vi.fn(() => Promise.resolve());
  pause = vi.fn();
  load = vi.fn();
  removeAttribute = vi.fn((name: string) => { if (name === "src") this.src = ""; });
  constructor() { audios.push(this); }
}

function Harness({ initial, prompt = "" }: { initial?: Pattern; prompt?: string }) {
  const [pattern, setPattern] = useState(initial);
  return <div onKeyDown={event => { if (event.key === "Delete") throw new Error("Canvas shortcut escaped"); }}>
    <PatternEditor pattern={pattern} prompt={prompt} change={value => { changed(value); setPattern(value); }} />
  </div>;
}
async function render(initial?: Pattern, prompt = "") {
  await act(async () => root.render(<Harness initial={initial} prompt={prompt} />));
}
function button(label: string) {
  const match = Array.from(host.querySelectorAll("button")).find(element =>
    (element.getAttribute("aria-label") ?? element.textContent?.trim()) === label);
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
function isolatedNote() {
  const pattern = createPattern();
  pattern.tracks[5].steps[0] = 0.6;
  return pattern;
}

describe("PatternEditor", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    changed = vi.fn();
    audios = [];
    renderAudio.mockClear();
    createURL = vi.fn(() => `blob:pattern-${audios.length}`);
    revokeURL = vi.fn();
    vi.stubGlobal("Audio", MockAudio);
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeURL });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } });
    host = document.createElement("div");
    host.style.width = "272px";
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("mounts blank and never composes, renders, or starts audio automatically", async () => {
    await render(undefined, "warm slow 80 bpm");
    expect(changed).not.toHaveBeenCalled();
    expect(renderAudio).not.toHaveBeenCalled();
    expect(audios).toHaveLength(0);
    expect(button("Preview").disabled).toBe(true);
    expect(button("Random variation").disabled).toBe(true);
    expect(host.querySelectorAll(".pattern-cell[aria-pressed=true]")).toHaveLength(0);
    expect(host.querySelectorAll(".pattern-grid:not([hidden])")).toHaveLength(1);
  });

  it("applies prompt parameters on explicit request while the grid stays blank", async () => {
    await render(undefined, "warm 86 bpm 2 bars");
    await click(button("Match prompt"));
    expect(changed).toHaveBeenCalledTimes(1);
    const value = changed.mock.calls[0][0];
    expect(value).toMatchObject({ style: "warm", bpm: 86, bars: 2 });
    expect(value.tracks.every(track => track.steps.every(velocity => velocity === 0))).toBe(true);
    expect(renderAudio).not.toHaveBeenCalled();
  });

  it("edits one step, supports select-only, and isolates canvas shortcuts", async () => {
    await render();
    const target = host.querySelector<HTMLButtonElement>('[data-pattern-step="tone:0"]')!;
    await click(target);
    expect(changed.mock.calls[0][0].tracks[5].steps[0]).toBe(0.75);
    const before = changed.mock.calls.length;
    await act(async () => target.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    expect(changed).toHaveBeenCalledTimes(before);
    const key = new KeyboardEvent("keydown", { bubbles: true, key: "Delete" });
    await act(async () => target.dispatchEvent(key));
    expect(renderAudio).not.toHaveBeenCalled();
    await click(button("Clear notes"));
    expect(changed.mock.calls.at(-1)![0].tracks.every(track => track.steps.every(velocity => velocity === 0))).toBe(true);
  });

  it("expands without composing and Escape closes only its own dialog", async () => {
    await render();
    await click(button("Expand editor"));
    const dialog = host.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(host.querySelectorAll(".pattern-grid:not([hidden])")).toHaveLength(2);
    const cancel = new Event("cancel", { bubbles: true, cancelable: true });
    await act(async () => dialog.dispatchEvent(cancel));
    expect(cancel.defaultPrevented).toBe(true);
    expect(host.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(button("Expand editor"));
    expect(changed).not.toHaveBeenCalled();
    expect(renderAudio).not.toHaveBeenCalled();
  });

  it.each([["zh", "节拍编辑器", "创建节拍"], ["ko", "패턴 편집기", "리듬 만들기"], ["en", "Pattern editor", "Create rhythm"]])(
    "uses complete %s copy", async (language, title, create) => {
      await i18n.changeLanguage(language);
      await render();
      expect(host.textContent).toContain(title);
      expect(button(create)).toBeTruthy();
      expect(changed).not.toHaveBeenCalled();
    },
  );

  it.each(["blur", "pagehide", "hidden", "focusout", "ended", "error", "stop", "unmount"])(
    "releases its object URL and audio on %s", async reason => {
      await render(isolatedNote());
      await click(button("Preview"));
      const audio = audios[0];
      expect(renderAudio).toHaveBeenCalledTimes(1);
      expect(audio.play).toHaveBeenCalledOnce();
      expect(audio.loop).toBe(false);
      await act(async () => {
        if (reason === "hidden") {
          vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
          document.dispatchEvent(new Event("visibilitychange"));
        } else if (reason === "focusout") {
          host.querySelector("button")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
        } else if (reason === "ended") audio.onended?.();
        else if (reason === "error") audio.onerror?.();
        else if (reason === "stop") button("Stop preview").click();
        else if (reason === "unmount") root.render(null);
        else window.dispatchEvent(new Event(reason));
      });
      expect(audio.pause).toHaveBeenCalled();
      expect(audio.load).toHaveBeenCalledOnce();
      expect(audio.removeAttribute).toHaveBeenCalledWith("src");
      expect(revokeURL).toHaveBeenCalledExactlyOnceWith("blob:pattern-0");
      expect(audio.onended).toBeNull();
      expect(audio.onerror).toBeNull();
      expect(audio.ontimeupdate).toBeNull();
      expect(audio.src).toBe("");
    },
  );

  it("releases a rejected preview and exposes an actionable error", async () => {
    await render(isolatedNote());
    vi.stubGlobal("Audio", class extends MockAudio { play = vi.fn(() => Promise.reject(new Error("blocked"))); });
    await click(button("Preview"));
    expect(revokeURL).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not play");
    expect(button("Preview").disabled).toBe(false);
  });

  it("ignores a stale play promise after blur and after a newer preview starts", async () => {
    let finish!: () => void;
    vi.stubGlobal("Audio", class extends MockAudio {
      play = vi.fn(() => audios.length === 1 ? new Promise<void>(resolve => { finish = resolve; }) : Promise.resolve());
    });
    await render(isolatedNote());
    await click(button("Preview"));
    await act(async () => window.dispatchEvent(new Event("blur")));
    await click(button("Preview"));
    await act(async () => finish());
    expect(audios).toHaveLength(2);
    expect(audios[0].pause).toHaveBeenCalled();
    expect(audios[1].pause).not.toHaveBeenCalled();
    expect(revokeURL).toHaveBeenCalledTimes(1);
    expect(button("Stop preview")).toBeTruthy();
  });

  it("stops the old preview before manual edits and cannot preview muted audio", async () => {
    const pattern = isolatedNote();
    pattern.tracks.slice(0, 5).forEach(track => { track.enabled = false; });
    await render(pattern);
    await click(host.querySelector<HTMLButtonElement>('.pattern-track[title="Synth"]')!);
    await click(button("Preview"));
    await click(button("Mute track"));
    expect(revokeURL).toHaveBeenCalledOnce();
    expect(button("Preview").disabled).toBe(true);
    expect(changed.mock.calls.at(-1)![0].tracks[5].enabled).toBe(false);
  });

  it("keeps tempo typing local and commits a bounded value on Enter or blur", async () => {
    await render();
    const input = host.querySelector<HTMLInputElement>('input[type="number"]')!;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    async function type(value: string) {
      await act(async () => { set.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    }
    await type("7");
    expect(input.value).toBe("7");
    expect(changed).not.toHaveBeenCalled();
    await type("72");
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })));
    expect(changed.mock.calls.at(-1)![0].bpm).toBe(72);
    await type("500");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(changed.mock.calls.at(-1)![0].bpm).toBe(240);
    const count = changed.mock.calls.length;
    await type("");
    await act(async () => input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(input.value).toBe("240");
    expect(changed).toHaveBeenCalledTimes(count);
  });

  it("can retry when Audio is unavailable without allocating a preview URL", async () => {
    vi.stubGlobal("Audio", undefined);
    await render(isolatedNote());
    await click(button("Preview"));
    expect(renderAudio).not.toHaveBeenCalled();
    expect(createURL).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("unavailable");
    vi.stubGlobal("Audio", MockAudio);
    await click(button("Preview"));
    expect(audios).toHaveLength(1);
  });

  it("ignores a stale rejected play promise after a newer preview starts", async () => {
    let reject!: (error: Error) => void;
    vi.stubGlobal("Audio", class extends MockAudio {
      play = vi.fn(() => audios.length === 1 ? new Promise<void>((_, fail) => { reject = fail; }) : Promise.resolve());
    });
    await render(isolatedNote());
    await click(button("Preview"));
    await act(async () => window.dispatchEvent(new Event("blur")));
    await click(button("Preview"));
    await act(async () => reject(new Error("stale")));
    expect(audios[1].pause).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Stop preview")).toBeTruthy();
  });

  it("releases audio if a pending play resolves after unmount", async () => {
    let finish!: () => void;
    vi.stubGlobal("Audio", class extends MockAudio {
      play = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    });
    await render(isolatedNote());
    await click(button("Preview"));
    await act(async () => root.render(null));
    await act(async () => finish());
    expect(audios[0].pause).toHaveBeenCalled();
    expect(audios[0].src).toBe("");
    expect(revokeURL).toHaveBeenCalledOnce();
  });

  it("releases a URL even when constructing the audio element fails", async () => {
    vi.stubGlobal("Audio", class { constructor() { throw new Error("unavailable"); } });
    await render(isolatedNote());
    await click(button("Preview"));
    expect(createURL).toHaveBeenCalledOnce();
    expect(revokeURL).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not play");
  });

  it("invalidates an active preview when restored pattern props change", async () => {
    const pattern = isolatedNote();
    const change = vi.fn();
    await act(async () => root.render(<PatternEditor pattern={pattern} prompt="" change={change} />));
    await click(button("Preview"));
    await act(async () => root.render(<PatternEditor pattern={{ ...pattern, bpm: 88 }} prompt="" change={change} />));
    expect(audios[0].pause).toHaveBeenCalled();
    expect(revokeURL).toHaveBeenCalledOnce();
    expect(change).not.toHaveBeenCalled();
  });
});
