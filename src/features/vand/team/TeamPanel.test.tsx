import { act } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { useFilesStore } from "@/features/files/store";
import { supportsWindowsVandOperations } from "../platform";
import { TeamPanel } from "./TeamPanel";
import { restoreTeam, teamKey, useTeams, type Source } from "./team";

// Desktop component tests must not open the browser bridge or schedule reconnects in jsdom.
vi.mock("@/lib/transport", () => ({
  isWeb: false, webToken: null,
  invoke: vi.fn(async () => null),
  listen: vi.fn(async () => () => {}),
  serverVersion: vi.fn(async () => null),
}));

vi.mock("../platform", () => ({ supportsWindowsVandOperations: vi.fn() }));
vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([["/Users/dev/Repo", false], ["D:/Repo", true]] as const)(
  "shows team integration for %s only when supported (%s)", async (workspace, supported) => {
    vi.mocked(supportsWindowsVandOperations).mockReturnValue(supported);
    const source: Source = {
      workspace, sessionId: "chat",
      profile: { email: "team@example.test", group_id: 1, group_name: "Team", expires_at: "2030-01-01" },
    };
    useTeams.setState({ [teamKey(source)]: {
      created: 1, parent: "chat", commit: "a".repeat(40), model: "test", provider: "vand-auto", permission: "auto",
      rows: [{ role: "frontend", status: "completed", tree: { branch: "vand-0000000000000001", path: `${workspace}/tree`, issue: null } },
        { role: "backend", status: "completed" }],
    } });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () => root.render(<TeamPanel {...source} />));
      await act(async () => container.querySelector("button")!.click());
      const modal = document.querySelector('[role="dialog"]')!;
      const hasButton = (key: string) => [...modal.querySelectorAll("button")].some(
        (button) => button.textContent === i18n.t(key, { ns: "vandTeam" }),
      );
      expect(hasButton("start")).toBe(true);
      expect(hasButton("integrate")).toBe(supported);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      useTeams.setState({}, true);
    }
  },
);

const runId = "00000000-0000-4000-8000-000000000001";
const trees = [1, 2].map(n => ({ branch: "vand-" + String(n).padStart(16, "0"), path: `D:/team/worktrees/${n}`, issue: null }));
const source: Source = { workspace: "D:/project", sessionId: "chat",
  profile: { email: "cleanup@example.test", group_id: 1, group_name: "Team", expires_at: "2030-01-01" } };
const translate = (key: string, options = {}) => i18n.t(key, { ns: "vandTeam", ...options });

async function withCleanupBoard(check: (modal: Element, button: (key: string) => HTMLButtonElement | undefined) => Promise<void>, legacy = false) {
  const key = teamKey(source);
  vi.mocked(invoke).mockReset();
  useTeams.setState({ [key]: {
    created: 1, runId: legacy ? undefined : runId, parent: "chat", commit: "a".repeat(40), model: "test",
    provider: "vand-auto", permission: "auto", rows: [
      { role: "frontend", status: "completed", tree: trees[0] }, { role: "backend", status: "completed", tree: trees[1] },
    ],
  } });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<TeamPanel {...source} />));
    await act(async () => container.querySelector("button")!.click());
    const modal = document.querySelector('[role="dialog"]')!;
    await check(modal, key => [...modal.querySelectorAll("button")].find(button => button.textContent === translate(key)));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    useTeams.setState({}, true);
    localStorage.removeItem(key);
  }
}

it("shows branch-specific preflight failures and keeps the batch", async () => {
  await withCleanupBoard(async (modal, button) => {
    vi.mocked(invoke).mockResolvedValueOnce({ removed: [], issues: [{ branch: trees[1].branch, reason: "cleanupIgnored", stage: "preflight" }] });
    await act(async () => button("cleanup")!.click());
    await act(async () => button("cleanup")!.click());
    expect(invoke).toHaveBeenCalledWith("vand_team_cleanup", { workspace: source.workspace, email: source.profile.email,
      commit: "a".repeat(40), runId, branches: trees.map(tree => tree.branch) });
    const alert = modal.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain(translate("cleanupBlocked"));
    expect(alert).toContain(trees[1].branch);
    expect(alert).toContain(translate("cleanupIgnored"));
    for (const tree of trees) expect(modal.textContent).toContain(tree.path);
  });
});

it("persists only confirmed deletions and retries the remaining worktree", async () => {
  await withCleanupBoard(async (modal, button) => {
    vi.mocked(invoke).mockResolvedValueOnce({ removed: [trees[0].branch], issues: [{ branch: trees[1].branch, reason: "cleanupIo", stage: "git" }] })
      .mockResolvedValueOnce({ removed: [trees[1].branch], issues: [] });
    await act(async () => button("cleanup")!.click());
    await act(async () => button("cleanup")!.click());
    expect(modal.querySelector('[role="alert"]')?.textContent).toContain(translate("cleanupPartial", { n: 1 }));
    expect(restoreTeam(teamKey(source))?.rows.map(row => row.tree?.branch)).toEqual([undefined, trees[1].branch]);
    expect(modal.textContent).toContain(trees[1].path);
    await act(async () => button("cleanup")!.click());
    await act(async () => button("cleanup")!.click());
    expect(invoke).toHaveBeenLastCalledWith("vand_team_cleanup", expect.objectContaining({ branches: [trees[1].branch] }));
    expect(modal.textContent).toContain(translate("cleanupDone", { n: 1 }));
    expect(button("cleanup")).toBeUndefined();
  });
});

it("blocks cleanup for an open editor with unsaved changes and retains manual handling", async () => {
  const dirtyPaths = useFilesStore.getState().dirtyPaths;
  try {
    useFilesStore.getState().setFileDirty("d:\\TEAM\\worktrees\\2\\draft.md", true);
    await withCleanupBoard(async (modal, button) => {
      await act(async () => button("cleanup")!.click());
      await act(async () => button("cleanup")!.click());
      expect(invoke).not.toHaveBeenCalled();
      expect(modal.querySelector('[role="alert"]')?.textContent).toContain(translate("cleanupBusy"));
    });
  } finally {
    useFilesStore.setState({ dirtyPaths });
  }
});

it("keeps legacy folders visible for manual handling", async () => {
  await withCleanupBoard(async (modal, button) => {
    expect(button("cleanup")).toBeUndefined();
    expect(modal.textContent).toContain(translate("cleanupUnverified"));
    expect(modal.textContent).toContain(trees[0].path);
    expect(invoke).not.toHaveBeenCalled();
  }, true);
});
