import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import i18n from "@/lib/i18n";
import { Collection, type CollectionProps } from "./Collection";
import { collectionKey, readCollection } from "./collection-core";
import { createStudio, inputs, tile, type Asset, type Board } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(), notifyTurnError: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const asset: Asset = { id: "0145image", mime: "image/png", bytes: 42 };
const origin = { x: 50, y: 50 };
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  localStorage.clear();
  vi.clearAllMocks();
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
  });
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  container.className = "va-root";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function fixture(email = "alice@example.org") {
  const studio = createStudio(email, "Current canvas");
  const board = studio.lib().boards[0];
  const source: Board = { id: "source", name: "Storyboard", nodes: [
    tile("asset", origin, { asset, text: "Neon portrait" }),
    tile("prompt", origin, { text: "Wind lifts a blue scarf" }),
  ], edges: [] };
  studio.save({ ...studio.lib(), boards: [board, source] });
  const append = vi.fn<CollectionProps["append"]>((nodes, edges = []) => {
    const lib = studio.lib();
    studio.save({ ...lib, boards: lib.boards.map(item => item.id !== board.id ? item : {
      ...item, nodes: [...item.nodes, ...nodes], edges: [...item.edges, ...edges],
    }) });
  });
  return { studio, board, append, origin, assets: [], close: vi.fn(), source };
}

function render(props: CollectionProps | null) {
  act(() => root.render(props && <Collection {...props}/>));
}

function button(label: string) {
  const match = [...container.querySelectorAll("button")].find(node => node.textContent?.trim() === label || node.getAttribute("aria-label") === label);
  if (!match) throw new Error("Button not found: " + label);
  return match;
}

function click(label: string) { act(() => button(label).click()); }

function select(element: HTMLSelectElement, value: string) {
  act(() => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function fill(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Collection dialog", () => {
  it("finds works from another canvas, persists favorites and archive, and restores archived works", () => {
    const props = fixture();
    render(props);
    expect(container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    fill(search, "storyboard neon");
    expect(container.querySelector("h3")?.textContent).toBe("Neon portrait");
    click("Favorite");
    expect(button("Favorite").getAttribute("aria-pressed")).toBe("true");
    click("Archive item");
    expect(container.querySelector("h3")).toBeNull();
    select(container.querySelector("select")!, "archived");
    click("Restore item");
    render(null);
    props.studio.save({ ...props.studio.lib(), current: props.source.id });
    render({ ...props, board: props.source });
    select(container.querySelector("select")!, "favorites");
    expect(container.querySelector("h3")?.textContent).toBe("Neon portrait");
    click("Archive item");
    render(null);
    render({ ...props, board: props.source });
    expect(container.querySelector("h3")).toBeNull();
    select(container.querySelector("select")!, "archived");
    expect(container.querySelector("h3")?.textContent).toBe("Neon portrait");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("saves a work as a character and appends both the selected asset and text to an existing generator", () => {
    const props = fixture();
    render(props);
    click("Save to library");
    const [category, , prompt] = container.querySelectorAll<HTMLSelectElement>(".vc-form select");
    select(category, "character");
    select(prompt, "0");
    click("Save entry");
    expect(button("Characters").getAttribute("aria-pressed")).toBe("true");
    click("Favorite");
    click("Reuse");
    const target = props.board.nodes.find(node => node.data.kind === "image")!;
    select(container.querySelector(".vc-insert select")!, "node:" + target.id);
    click("Insert into canvas");
    expect(props.close).toHaveBeenCalledOnce();
    expect(props.append).toHaveBeenCalledOnce();
    const [nodes, edges, focusId] = props.append.mock.calls[0];
    expect(nodes.map(node => node.data.kind)).toEqual(["asset", "prompt"]);
    expect(edges?.map(edge => edge.target)).toEqual([target.id, target.id]);
    expect(focusId).toBe(target.id);
    expect(inputs(props.studio.lib().boards[0], target, [])).toEqual({
      prompt: "Wind lifts a blue scarf", references: [asset.id], missing: false,
    });
    expect(invoke).not.toHaveBeenCalled();

    render(fixture("bob@example.org"));
    click("Characters");
    expect(container.querySelector("h3")).toBeNull();
    expect(readCollection(collectionKey(props.studio.email)).entries).toHaveLength(1);
  });

  it("updates copy when the app language changes and closes only the collection on Escape", async () => {
    const props = fixture();
    render(props);
    await act(async () => { await i18n.changeLanguage("zh"); });
    expect(button("参考素材")).toBeDefined();
    await act(async () => { await i18n.changeLanguage("ko"); });
    expect(button("참고 소재")).toBeDefined();
    const enclosing = vi.fn();
    container.addEventListener("cancel", enclosing);
    const escape = new Event("cancel", { bubbles: true, cancelable: true });
    act(() => { container.querySelector("dialog")!.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(props.close).toHaveBeenCalledOnce();
    expect(enclosing).not.toHaveBeenCalled();
  });

  it("reads media only when its local preview is opened and releases it when hidden", async () => {
    const createUrl = vi.fn(() => "blob:local-preview");
    const revokeUrl = vi.fn();
    class PreviewURL extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    }
    vi.stubGlobal("URL", PreviewURL);
    try {
      vi.mocked(invoke).mockResolvedValueOnce(new ArrayBuffer(asset.bytes));
      const props = fixture();
      render(props);
      expect(invoke).not.toHaveBeenCalled();
      await act(async () => { button("Preview media").click(); });
      expect(invoke).toHaveBeenCalledExactlyOnceWith("vand_media_read", { email: props.studio.email, id: asset.id });
      expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:local-preview");
      click("Hide preview");
      expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:local-preview");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
