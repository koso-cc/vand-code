// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";

const vandProfile = vi.hoisted(() => ({
  email: "dev@vand.app",
  group_id: 15,
  group_name: "Grok",
  group_ids: [15],
  group_names: ["Grok"],
  expires_at: "2099-01-01T00:00:00Z",
}));

vi.mock("@/features/vand/VandAccount", () => ({
  useVandProfile: () => vandProfile,
}));

vi.mock("@/lib/ipc", () => ({
  ipc: new Proxy(
    {
      getCliConfig: async () => ({ codex: { enabled: true, current: "__local_settings_json__", providers: {} } }),
      setEngineEnabled: vi.fn(async () => {}),
    },
    {
      get: (target, prop) => (prop in target ? Reflect.get(target, prop) : async () => null),
    },
  ),
}));

import { useChatStore } from "@/features/chat/store";
import SettingsPage from "./SettingsPage";
import { CliConfigSection } from "./CliConfigSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useChatStore.setState({ engines: [] });
});

describe("V& Code Settings CLI rail and managed Codex card", () => {
  it("shows only Codex in the CLI rail when signed into V& Code", async () => {
    useChatStore.setState({
      engines: [
        { id: "codex", available: true, enabled: true, supportsImages: true, permissions: ["auto"] },
      ],
    });
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/settings?page=cli:codex"]}>
          <SettingsPage />
        </MemoryRouter>,
      );
    });
    const navText = container.querySelector("nav")?.textContent ?? "";
    expect(navText).toContain("Codex");
    expect(navText).not.toContain("Claude Code");
    expect(navText).not.toContain("Kimi");
  });

  it("renders the V& Code Managed Codex card instead of third-party provider controls", async () => {
    await act(async () => {
      root.render(<CliConfigSection engine="codex" />);
    });
    expect(container.textContent).toContain("V& Code Managed Codex Engine");
    expect(container.textContent).toContain("https://text-api.vand.app/v1");
    expect(container.textContent).toContain("dev@vand.app");
  });
});
