import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { supportsWindowsVandOperations } from "../platform";
import { TeamPanel } from "./TeamPanel";
import { teamKey, useTeams, type Source } from "./team";

// Desktop component tests must not open the browser bridge or schedule reconnects in jsdom.
vi.mock("@/lib/transport", () => ({
  isWeb: false, webToken: null,
  invoke: vi.fn(async () => null),
  listen: vi.fn(async () => () => {}),
  serverVersion: vi.fn(async () => null),
}));

vi.mock("../platform", () => ({ supportsWindowsVandOperations: vi.fn() }));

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
      rows: [{ role: "frontend", status: "completed" }, { role: "backend", status: "completed" }],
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
