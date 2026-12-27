import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import type { Profile } from "../billing";
import { StudioHost } from "./StudioHost";
import { newBoard } from "./studio";

let profile: Profile;
vi.mock("../VandAccount", () => ({ useVandProfile: () => profile }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(), notifyTurnError: vi.fn() }));
vi.mock("@/features/chat/store", () => ({ useChatStore: () => undefined, sessionKey: vi.fn() }));
vi.mock("@xyflow/react", async importOriginal => ({
  ...await importOriginal<typeof import("@xyflow/react")>(),
  ReactFlow: ({ nodes }: { nodes: unknown[] }) => <div data-editor="true">{nodes.length}</div>,
}));

const native = vi.mocked(invoke);
let root: Root;
let container: HTMLDivElement;
const account = (email: string): Profile => ({
  email, group_id: 15, group_name: "Media", group_ids: [15], group_names: ["Media"], expires_at: "2099-01-01T00:00:00Z",
});
const snapshot = (name: string) => {
  const board = newBoard(name);
  return JSON.stringify({ boards: [board], current: board.id, jobs: [], imported: [], prompts: [] });
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  localStorage.clear();
  native.mockReset();
  profile = account("a@example.test");
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: { invoke: native } });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
  });
  await i18n.changeLanguage("en");
  await import("./Canvas");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function render() {
  await act(async () => {
    root.render(<StrictMode><MemoryRouter initialEntries={["/canvas"]}><StudioHost/></MemoryRouter></StrictMode>);
  });
}

it("shows retry on load failure and never mounts the editor or saves a placeholder", async () => {
  native.mockRejectedValueOnce("media_storage").mockResolvedValueOnce(snapshot("Restored")).mockResolvedValue([]);
  await render();
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent ?? "").toContain("Could not load"));
  expect(container.querySelector("[data-editor]")).toBeNull();
  expect(native.mock.calls.map(([command]) => command)).toEqual(["vand_canvas_load"]);
  const retry = [...container.querySelectorAll("button")].find(button => button.textContent === "Retry loading");
  await act(async () => retry!.click());
  await vi.waitFor(() => expect(container.querySelector("[data-editor]")).not.toBeNull());
  expect(container.querySelector("select")?.selectedOptions[0].textContent).toBe("Restored");
  expect(native.mock.calls.some(([command]) => command === "vand_canvas_save")).toBe(false);
});

it("ignores an old account's delayed load while retaining one load per mounted account", async () => {
  let resolveA!: (value: string) => void;
  native.mockImplementation(async (command, args) => {
    if (command === "vand_canvas_load") return (args as { email: string }).email === "a@example.test"
      ? await new Promise<string>(resolve => { resolveA = resolve; }) as never : snapshot("Account B") as never;
    return [] as never;
  });
  await render();
  profile = account("b@example.test");
  await render();
  await vi.waitFor(() => expect(container.querySelector("select")?.selectedOptions[0].textContent).toBe("Account B"));
  await act(async () => resolveA(snapshot("Account A")));
  expect(container.querySelector("select")?.selectedOptions[0].textContent).toBe("Account B");
  profile = account("a@example.test");
  await render();
  expect(container.querySelector("select")?.selectedOptions[0].textContent).toBe("Account A");
  expect(native.mock.calls.filter(([command]) => command === "vand_canvas_load")).toHaveLength(2);
  expect(native.mock.calls.some(([command]) => command === "vand_canvas_save")).toBe(false);
});

it("evicts the oldest inactive account when the cache reaches capacity", async () => {
  native.mockImplementation(async command => command === "vand_canvas_load" ? null as never : [] as never);
  for (const email of ["a@example.test", "b@example.test", "c@example.test", "d@example.test", "e@example.test", "a@example.test"]) {
    profile = account(email);
    await render();
  }
  const loads = native.mock.calls.filter(([command]) => command === "vand_canvas_load").map(([, args]) => args);
  expect(loads.filter(args => (args as { email: string }).email === "a@example.test")).toHaveLength(2);
});

it("drops expired authorizations and idle accounts from the cache", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  native.mockImplementation(async command => command === "vand_canvas_load" ? null as never : [] as never);
  profile = { ...account("a@example.test"), expires_at: new Date(Date.now() + 1000).toISOString() };
  await render();
  profile = account("b@example.test");
  await render();
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  profile = account("a@example.test");
  await render();
  await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
  profile = account("b@example.test");
  await render();
  const loads = native.mock.calls.filter(([command]) => command === "vand_canvas_load").map(([, args]) => args);
  expect(loads).toEqual(["a", "b", "a", "b"].map(name => ({ email: `${name}@example.test` })));
});
