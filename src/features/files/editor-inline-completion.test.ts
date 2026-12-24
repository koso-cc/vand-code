import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Compartment, EditorSelection, EditorState, Prec, StateEffect } from "@codemirror/state";
import { closeSearchPanel, openSearchPanel } from "@codemirror/search";
import { EditorView, keymap } from "@codemirror/view";
import { getDefaultExtensions } from "@uiw/react-codemirror";
import { findCompletionSuffix } from "./editor-completion";
import { createInlineCompletion } from "./editor-inline-completion";

const mounted: EditorView[] = [];
const ghost = (view: EditorView) => view.dom.querySelector(".cm-vand-inline-completion");

function setup(appShortcut = () => false) {
  const completion = new Compartment();
  const existingEscape = vi.fn(() => false);
  const resolve = vi.fn((view: EditorView) =>
    findCompletionSuffix(view.state.doc, view.state.selection.main.head, () => [], () => undefined),
  );
  const doc = "renderPage\nre";
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [
        ...getDefaultExtensions({ theme: "none" }),
        Prec.high(keymap.of([{ key: "Escape", run: existingEscape }])),
        completion.of(createInlineCompletion(resolve, appShortcut)),
      ],
    }),
  });
  mounted.push(view);
  view.focus();
  return { view, resolve, completion, existingEscape };
}

function type(view: EditorView, text = "n", userEvent = "input.type") {
  const pos = view.state.selection.main.head;
  view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent });
}

function key(view: EditorView, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  for (const view of mounted.splice(0)) view.destroy();
  vi.useRealTimers();
});

describe("CodeMirror inline completion", () => {
  it("debounces recent typing, renders a decoration, and inserts only on Alt+Enter", () => {
    const { view, resolve } = setup();
    type(view, "n");
    vi.advanceTimersByTime(90);
    type(view, "d");
    vi.advanceTimersByTime(90);
    expect(resolve).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(ghost(view)?.textContent).toBe("erPage");
    expect(ghost(view)?.getAttribute("aria-hidden")).toBe("true");
    expect(view.state.doc.toString()).toBe("renderPage\nrend");
    expect(key(view, "Enter", { altKey: true })).toBe(true);
    expect(view.state.doc.toString()).toBe("renderPage\nrenderPage");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(ghost(view)).toBeNull();
    vi.advanceTimersByTime(150);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(key(view, "Enter", { altKey: true })).toBe(false);
  });

  it("honors existing Escape handlers and lets Escape dismiss without an edit", () => {
    const { view, existingEscape } = setup();
    type(view);
    vi.advanceTimersByTime(150);
    existingEscape.mockReturnValueOnce(true);
    expect(key(view, "Escape")).toBe(true);
    expect(ghost(view)?.textContent).toBe("derPage");
    expect(key(view, "Escape")).toBe(true);
    expect(ghost(view)).toBeNull();
    expect(view.state.doc.toString()).toBe("renderPage\nren");
    expect(key(view, "Escape")).toBe(false);
  });

  it("keeps Tab indentation and yields to configured app shortcuts", () => {
    const configured = vi.fn(() => false);
    const { view } = setup(configured);
    type(view);
    vi.advanceTimersByTime(150);
    configured.mockReturnValueOnce(true);
    expect(key(view, "Enter", { altKey: true })).toBe(false);
    expect(ghost(view)).not.toBeNull();
    expect(key(view, "Tab")).toBe(true);
    expect(view.state.doc.toString()).toMatch(/^renderPage\n\s+ren$|^renderPage\nren\s+$/);
    expect(ghost(view)).toBeNull();
  });

  it("rejects composing keys and composing transactions, and clears on composition start", () => {
    const { view, resolve } = setup();
    type(view);
    vi.advanceTimersByTime(150);
    expect(key(view, "Enter", { altKey: true, isComposing: true })).toBe(false);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(ghost(view)).toBeNull();
    type(view, "d", "input.type.compose");
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    vi.advanceTimersByTime(150);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(view.state.doc.toString()).toBe("renderPage\nrend");
  });

  it("cancels pending work on cursor changes, non-typing edits, search, blur, or disable", () => {
    const { view, resolve, completion } = setup();
    type(view);
    view.dispatch({ selection: { anchor: 0 } });
    vi.advanceTimersByTime(150);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    type(view, "d", "input.paste");
    vi.advanceTimersByTime(150);
    type(view, "e");
    openSearchPanel(view);
    vi.advanceTimersByTime(150);
    closeSearchPanel(view);
    view.focus();
    type(view, "r");
    view.contentDOM.blur();
    vi.advanceTimersByTime(150);
    view.focus();
    type(view, "P");
    view.dispatch({ effects: completion.reconfigure([]) });
    vi.advanceTimersByTime(150);
    expect(resolve).not.toHaveBeenCalled();
    expect(ghost(view)).toBeNull();
  });

  it("does no work on an untargetable selection or a read-only document", () => {
    const { view, resolve } = setup();
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "n" },
      selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(14)]),
      userEvent: "input.type",
    });
    vi.advanceTimersByTime(150);
    expect(view.state.selection.ranges).toHaveLength(2);
    view.dispatch({ selection: { anchor: view.state.doc.length }, effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
    type(view, "d");
    vi.advanceTimersByTime(150);
    expect(resolve).not.toHaveBeenCalled();
    expect(ghost(view)).toBeNull();
  });
});
