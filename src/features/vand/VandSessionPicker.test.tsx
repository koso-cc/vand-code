import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "./billing";
import type { ActiveSession } from "@/features/chat/store/persistence";
import type { SessionState } from "@/features/chat/store/stream";

const mocks = vi.hoisted(() => ({
  profile: null as Profile | null,
  state: { active: null as ActiveSession | null, openTabs: [] as ActiveSession[], bySession: {} as Record<string, SessionState> },
  invoke: vi.fn(),
  remember: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/lib/transport", () => ({ invoke: mocks.invoke, isWeb: false }));
vi.mock("@/lib/ipc", () => ({ ipc: { rememberSessionProvider: mocks.remember } }));
vi.mock("./VandAccount", () => ({ useVandProfile: () => mocks.profile }));
vi.mock("@/features/chat/store", () => ({
  useChatStore: Object.assign((selector: (state: typeof mocks.state) => unknown) => selector(mocks.state), {
    getState: () => mocks.state,
    setState: (patch: Partial<typeof mocks.state>) => { mocks.state = { ...mocks.state, ...patch }; },
  }),
}));
vi.mock("@/components/dialogs", () => ({
  ModalShell: ({ children, label }: { children: ReactNode; label: string }) =>
    <section role="dialog" aria-label={label}>{children}</section>,
}));

import i18n from "@/lib/i18n";
import { VandSessionPicker } from "./VandSessionPicker";
import { projectRoute, setProjectRoute } from "./sessionRouting";
import { EMPTY_SESSION } from "@/features/chat/store/stream";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const profile: Profile = {
  email: "first@example.org", group_id: 35, group_name: "Group 35", group_ids: [35, 21],
  group_names: ["Group 35", "Group 21"], expires_at: "2099-01-01",
};

describe("VandSessionPicker project defaults", () => {
  let root: Root;
  let container: HTMLDivElement;
  let tab: ActiveSession;

  async function render() {
    await act(async () => root.render(<VandSessionPicker tab={tab} model="model-a" models={["model-a", "model-b"]}
      provider={tab.provider} disabled={false} refresh={async () => {}}/>));
  }

  async function click(label: string) {
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) =>
      item.getAttribute("aria-label") === label || item.textContent === label);
    if (!button) throw new Error(`Missing button ${label}`);
    await act(async () => button.click());
  }

  async function open() {
    await act(async () => container.querySelector<HTMLButtonElement>(".vmp-trigger")!.click());
  }

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
    mocks.profile = { ...profile };
    mocks.invoke.mockReset().mockImplementation(async (command: string) => command === "vand_plaza" ? {
      groups: [35, 21].map((id) => ({ id, name: `Group ${id}`, models: [{ name: "model-a", platform: "openai" }] })),
    } : { models: [{ slug: "model-a" }, { slug: "model-b" }] });
    mocks.remember.mockReset().mockResolvedValue(undefined);
    tab = { engine: "codex", sessionId: null, workspacePath: "D:/project", model: "model-a", provider: "vand-group-35" };
    mocks.state = { active: tab, openTabs: [tab], bySession: {} };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await render();
  });

  afterEach(() => { act(() => root.unmount()); container.remove(); });

  it("saves and clears the account-scoped model and group without editing the session", async () => {
    const state = mocks.state;
    await open();
    await click("Save current model and pending group as project default");
    expect(projectRoute(tab.workspacePath, profile.email)).toEqual({ model: "model-a", groupId: 35 });
    expect(container.textContent).toContain("Saved project default · model-a · Group 35");
    expect(container.textContent).toContain("Project default updated");
    expect(mocks.state).toBe(state);
    expect(mocks.remember).not.toHaveBeenCalled();
    await click("Clear project default");
    expect(projectRoute(tab.workspacePath, profile.email)).toBeNull();
    expect(mocks.state).toBe(state);
  });

  it("shows each account's saved default and preserves other accounts when clearing", async () => {
    await act(async () => setProjectRoute(tab.workspacePath, profile.email, { model: "model-a", groupId: 35 }));
    await open();
    mocks.profile = { ...profile, email: "second@example.org", group_ids: [21], group_names: ["Group 21"] };
    await render();
    expect(container.textContent).toContain("No project default model and group saved");
    expect(container.textContent).not.toContain("Saved project default · model-a · Group 35");
    expect(mocks.state.active?.provider).toBe("vand-group-35");
    await act(async () => setProjectRoute(tab.workspacePath, mocks.profile!.email, { model: "model-a", groupId: 21 }));
    expect(container.textContent).toContain("Saved project default · model-a · Group 21");
    await click("Clear project default");
    expect(projectRoute(tab.workspacePath, profile.email)).toEqual({ model: "model-a", groupId: 35 });
    expect(projectRoute(tab.workspacePath, mocks.profile.email)).toBeNull();
  });

  it("subscribes to project changes and storage events independently of the current session", async () => {
    await open();
    await act(async () => setProjectRoute(tab.workspacePath, profile.email, { model: "model-a", groupId: null }));
    expect(container.textContent).toContain("Saved project default · model-a · Automatic group");
    tab = { ...tab, workspacePath: "D:/other" };
    await render();
    expect(container.textContent).toContain("No project default model and group saved");
    const key = "vand.projectRoute.v2." + encodeURIComponent(tab.workspacePath) + ":" + encodeURIComponent(profile.email);
    await act(async () => {
      localStorage.setItem(key, JSON.stringify({ model: "model-b", groupId: null }));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    expect(container.textContent).toContain("Saved project default · model-b · Automatic group");
    expect(mocks.state.active?.workspacePath).toBe("D:/project");
  });

  it("keeps saved native session routing unchanged when editing the project default", async () => {
    tab = { ...tab, sessionId: "saved", provider: undefined };
    const session = { ...EMPTY_SESSION, activeProvider: "vand-group-21", requestedModel: "model-a" };
    mocks.state = { active: tab, openTabs: [tab], bySession: { "codex/saved": session } };
    await render();
    await open();
    await click("Set as project default model and group · model-b · Automatic group");
    expect(projectRoute(tab.workspacePath, profile.email)).toEqual({ model: "model-b", groupId: null });
    expect(mocks.state.bySession["codex/saved"]).toBe(session);
    expect(mocks.state.active).toBe(tab);
    expect(mocks.remember).not.toHaveBeenCalled();
  });
});
