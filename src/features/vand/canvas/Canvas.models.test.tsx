import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import i18n from "@/lib/i18n";
import type { Profile } from "../billing";
import Canvas from "./Canvas";
import { createStudio, newBoard, type Studio } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(async () => {}), notifyTurnError: vi.fn(async () => {}) }));
vi.mock("@/features/chat/store", () => ({ useChatStore: () => undefined, sessionKey: vi.fn() }));
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlow: ({ nodes, onNodeClick }: { nodes: Array<{ id: string; data: { kind: string } }>; onNodeClick?: (event: unknown, node: unknown) => void }) => (
      <div data-editor="true">
        {nodes.map((node) => (
          <button key={node.id} type="button" data-node-kind={node.data.kind} onClick={() => onNodeClick?.({}, node)}>
            {node.data.kind}
          </button>
        ))}
      </div>
    ),
  };
});

const native = vi.mocked(invoke);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const plazaPayload = {
  groups: [
    {
      id: 35,
      name: "国模系列",
      rate_multiplier: 1,
      models: [{ name: "qwen4-max", platform: "openai", pricing: { billing_mode: "token" } }],
    },
    {
      id: 60,
      name: "Seedance-生视频",
      rate_multiplier: 1,
      models: [
        {
          name: "seedance-2.6",
          platform: "openai",
          pricing: {
            billing_mode: "video",
            intervals: [{ tier_label: "720p", per_request_price: 0.49 }],
          },
        },
      ],
    },
    {
      id: 63,
      name: "Gemini-VT生图",
      rate_multiplier: 1,
      models: [
        {
          name: "gemini-3.1-flash-image",
          platform: "gemini",
          pricing: { billing_mode: "token" },
        },
      ],
    },
  ],
};

describe("Canvas model discovery and authorization UX", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    localStorage.clear();
    native.mockReset();
    native.mockImplementation(async (command: string) => {
      if (command === "vand_plaza") return plazaPayload as never;
      return [] as never;
    });
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
      close: { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } },
    });
    await i18n.changeLanguage("en");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function renderCanvas(profile: Profile): Promise<Studio> {
    const studio = createStudio(profile.email, "Test Board");
    const board = newBoard("Test Board");
    studio.save({ ...studio.lib(), current: board.id, boards: [board] });
    await act(async () => {
      root.render(<Canvas studio={studio} profile={profile} close={vi.fn()} />);
    });
    await vi.waitFor(() => {
      expect(native).toHaveBeenCalledWith("vand_plaza");
    });
    return studio;
  }

  it("auto-selects non-#15 authorized media groups per node kind and in the model catalog", async () => {
    const profile: Profile = {
      email: "non15@example.test",
      group_id: 60,
      group_name: "Multi-group (2)",
      group_ids: [60, 63],
      group_names: ["Seedance-生视频", "Gemini-VT生图"],
      expires_at: "2099-01-01T00:00:00Z",
    };
    await renderCanvas(profile);

    await vi.waitFor(() => {
      const selects = [...container.querySelectorAll("select")];
      const options = selects.flatMap((select) => [...select.options].map((option) => option.value));
      expect(options).toContain("gemini-3.1-flash-image");
    });
    expect(container.querySelector(".va-banner")).toBeNull();

    // Switch to the video node and verify it resolves group #60's video model automatically.
    const videoNode = container.querySelector<HTMLButtonElement>('button[data-node-kind="video"]')!;
    await act(async () => { videoNode.click(); });
    await vi.waitFor(() => {
      const selects = [...container.querySelectorAll("select")];
      const options = selects.flatMap((select) => [...select.options].map((option) => option.value));
      expect(options).toContain("seedance-2.6");
    });

    // Open Model catalog pane and verify non-#15 group models are displayed.
    const modelsTab = [...container.querySelectorAll<HTMLButtonElement>(".va-nav button")]
      .find((btn) => btn.textContent?.includes("Model catalog"))!;
    await act(async () => { modelsTab.click(); });
    expect(container.textContent).toContain("seedance-2.6");
  });

  it("shows diagnostic banner, read-only catalog preview, and Account Center trigger for coding-only profiles", async () => {
    const profile: Profile = {
      email: "coding@example.test",
      group_id: 35,
      group_name: "国模系列",
      group_ids: [35],
      group_names: ["国模系列"],
      expires_at: "2099-01-01T00:00:00Z",
    };
    const opened = vi.fn();
    window.addEventListener("vand:open-account-center", opened);
    try {
      await renderCanvas(profile);

      await vi.waitFor(() => {
        const banner = container.querySelector(".va-banner");
        expect(banner?.textContent).toContain("国模系列");
        expect(banner?.textContent).toContain("Seedance-生视频");
      });

      const adjustBtn = [...container.querySelectorAll<HTMLButtonElement>(".va-banner button")]
        .find((btn) => btn.textContent?.includes("Adjust authorized groups"))!;
      await act(async () => { adjustBtn.click(); });
      expect(opened).toHaveBeenCalledTimes(1);

      const browseBtn = [...container.querySelectorAll<HTMLButtonElement>(".va-banner button")]
        .find((btn) => btn.textContent?.includes("Browse model catalog"))!;
      await act(async () => { browseBtn.click(); });
      await vi.waitFor(() => {
        expect(container.textContent).toContain("seedance-2.6");
        expect(container.textContent).toContain("Group not authorized");
      });
    } finally {
      window.removeEventListener("vand:open-account-center", opened);
    }
  });

  it("explains legacy multi-group summary reauthorization in the top banner", async () => {
    const legacyProfile: Profile = {
      email: "legacy@example.test",
      group_id: 35,
      group_name: "多分组（7）",
      expires_at: "2099-01-01T00:00:00Z",
    };
    await renderCanvas(legacyProfile);

    await vi.waitFor(() => {
      const banner = container.querySelector(".va-banner");
      expect(banner?.textContent).toContain("legacy multi-group authorization");
    });
  });
});
