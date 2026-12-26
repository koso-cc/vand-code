// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";

const ipcMocks = vi.hoisted(() => ({
  memoryAdd: vi.fn(),
  memoryUpdate: vi.fn(),
  memoryRemove: vi.fn(),
}));
vi.mock("@/lib/ipc", () => ({ ipc: ipcMocks }));

import { MemoryPanel } from "./MemoryPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  localStorage.clear();
  ipcMocks.memoryAdd.mockReset();
  ipcMocks.memoryUpdate.mockReset();
  ipcMocks.memoryRemove.mockReset();
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function button(label: string) {
  const el = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!el) throw new Error(`Missing button ${label}`);
  return el;
}

describe("MemoryPanel native project memory sync", () => {
  it("creates and updates a linked native memory entry and blocks credentials", async () => {
    ipcMocks.memoryAdd.mockResolvedValueOnce({ id: "mem-1" });
    ipcMocks.memoryUpdate.mockResolvedValueOnce({ id: "mem-1" });

    await act(async () => {
      root.render(
        <MemoryPanel
          workspace="D:\\Projects\\DemoApp"
          sessionId="s1"
          profile={{ email: "dev@example.test", group_id: 1, group_name: "Default", expires_at: "2099-01-01T00:00:00Z" }}
          supportsImages={false}
          onInsert={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    const stack = container.querySelector<HTMLTextAreaElement>("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(stack, "React, Rust");
      stack.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => { button("Sync to native memory").click(); });
    expect(ipcMocks.memoryAdd).toHaveBeenCalledWith({
      botId: null,
      target: "memory",
      content: expect.stringContaining("[DemoApp]\n## Project memory"),
    });

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(stack, "React, Rust, Tauri");
      stack.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { button("Sync to native memory").click(); });
    expect(ipcMocks.memoryUpdate).toHaveBeenCalledWith("mem-1", expect.stringContaining("Tauri"));

    // Credential-like content disables sync
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(stack, "api_key: supersecretvalue123");
      stack.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Sync to native memory").disabled).toBe(true);
  });
});
