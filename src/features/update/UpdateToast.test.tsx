import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "@/App";
import i18n from "@/lib/i18n";
import { APP_VERSION } from "@/version/app-version";
import "@/features/vand/copy";
import { useUpdateStore } from "./store";

// Mount the production router and release notice together. Mock only the
// signed-in shell's other surfaces and native host integrations.
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke,
}));
vi.mock("@/features/vand/VandAccount", () => ({ useVandProfile: () => ({email: "test@example.invalid"}), VandGate: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/features/chat/ChatPage", () => ({ default: () => <main>Workspace</main> }));
vi.mock("@/features/settings/SettingsPage", () => ({ default: () => <section>Settings</section> }));
vi.mock("@/features/settings/theme", () => ({ bindSystemThemeSync: vi.fn(), bindThemeChangePersistence: vi.fn() }));
vi.mock("@/features/commands/CommandPalette", () => ({ CommandPalette: () => null }));
vi.mock("@/features/plugins", () => ({ startPluginSystem: vi.fn() }));
vi.mock("@/features/plugins/manager/PluginPageHost", () => ({ default: () => null }));
vi.mock("@/features/plugins/runtime/overlay-host", () => ({ PluginOverlayHost: () => null }));
vi.mock("@/components/dialogs", () => ({
  CloseConfirmDialogHost: () => null, GrantAccessDialogHost: () => null, CredentialConsentDialogHost: () => null,
}));
vi.mock("@/features/mcp/McpProbeConfirmHost", () => ({ McpProbeConfirmHost: () => null }));
vi.mock("@/features/mcp-server/desktop-requests", () => ({ startMcpServerRequests: vi.fn() }));
vi.mock("@/lib/close-confirm", () => ({ installCloseConfirm: vi.fn() }));
vi.mock("@/features/shortcuts/runtime", () => ({ startShortcutRuntime: vi.fn() }));
vi.mock("@/features/shortcuts/ShortcutsGuideModal", () => ({ ShortcutsGuideModal: () => null }));
vi.mock("@/features/pet/PetOverlayApp", () => ({ default: () => null }));
vi.mock("@/features/pet/PetRuntime", () => ({ PetRuntime: () => null }));
vi.mock("@/lib/ipc", () => ({ ipc: { getAppSettings: async () => ({ webAccessAutoStart: false }) } }));
vi.mock("@/lib/platform", () => ({ isWeb: false }));
vi.mock("@/components/base/tooltip/native-title-tooltip", () => ({ NativeTitleTooltip: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe("V& Code release notice in the signed-in app", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    invoke.mockReset();
    history.replaceState(null, "", "#/");
    await i18n.changeLanguage("zh");
    useUpdateStore.setState(useUpdateStore.getInitialState(), true);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    history.replaceState(null, "", "#/");
    localStorage.removeItem("vand-code:update-preferences:v1");
  });

  it.each([["0.9.0", false], ["0.10.0", true]] as const)(
    "renders the workspace without a startup request and keeps private v%s hidden",
    async (version, newer) => {
      await act(async () => root.render(<App />));
      expect(host.querySelector("main")?.textContent).toBe("Workspace");
      expect(document.title).toBe(`V& Code v${APP_VERSION}`);
      expect(invoke).not.toHaveBeenCalled();
      invoke.mockResolvedValue({ version, newer, signed: false, published: false, notes: [], size: 0, sha256: "" });
      await act(async () => useUpdateStore.getState().checkForUpdates());
      expect(host.querySelector("aside")).toBeNull();
    },
  );

  it("opens the settings overlay from a public release without opening an external page", async () => {
    invoke.mockResolvedValue({ version: "1.0.0", newer: true, signed: true, published: true, notes: [], size: 123, sha256: "f".repeat(64) });
    localStorage.setItem("vand-code:update-preferences:v1", JSON.stringify({ checkOnStartup: true }));
    useUpdateStore.setState(Object.assign({}, useUpdateStore.getInitialState(), { checkOnStartup: true }));
    await act(async () => root.render(<App />));
    expect(invoke).not.toHaveBeenCalled();
    await act(async () => useUpdateStore.getState().checkForUpdates());
    const notice = host.querySelector("aside");
    expect(notice?.textContent).toContain("1.0.0");
    await act(async () => { notice!.querySelector("button")!.click(); });
    expect(location.hash).toBe("#/settings?page=update");
    expect(host.querySelector("main")?.textContent).toBe("Workspace");
    expect(host.querySelector("section")?.textContent).toBe("Settings");
    expect(host.querySelector("aside")).toBeNull();
    expect(invoke.mock.calls).toEqual([["vand_check_update"]]);
  });
});
