import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "./billing";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), profile: null as Profile | null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/lib/transport", () => ({ invoke: mocks.invoke, isWeb: false }));
vi.mock("./VandAccount", () => ({ useVandProfile: () => mocks.profile }));
vi.mock("@/components/dialogs", () => ({
  ModalShell: ({ children, label }: { children: ReactNode; label: string }) =>
    <section role="dialog" aria-label={label}>{children}</section>,
}));

import i18n from "@/lib/i18n";
import { VandModelPicker, type VandModelPickerProps } from "./VandModelPicker";
import { modelPreferenceKey, readModelPreferences } from "./modelPicker";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const plaza = { groups: [
  { id: 35, name: "国模系列", rate_multiplier: 0.25, models: [
    { name: "qwen4-max", platform: "openai", pricing: { billing_mode: "token", input_price: 0.00001, output_price: 0.00003, cache_read_price: 0.0000005 } },
  ] },
  { id: 21, name: "ChatGPT企业", rate_multiplier: 2, models: [
    { name: "gpt-example", platform: "openai", pricing: { billing_mode: "token", input_price: 0.000001, output_price: 0.000004 } },
    { name: "claude-example", platform: "openai", pricing: { billing_mode: "per_request", per_request_price: 0.5 } },
  ] },
  { id: 99, name: "未授权特价组", rate_multiplier: 0.001, models: [
    { name: "qwen4-max", platform: "openai", pricing: { billing_mode: "token", input_price: 0.00001, output_price: 0.00003 } },
    { name: "plaza-only", platform: "openai", pricing: null },
  ] },
] };
const catalog = { models: [
  { slug: "qwen4-max", display_name: "Qwen 4 Max", input_modalities: ["text", "image"], context_window: 128000,
    supported_reasoning_levels: [{ effort: "high" }], supports_parallel_tool_calls: true },
  { slug: "gpt-example", input_modalities: ["text"], supports_search_tool: true },
  { slug: "metadata-only", input_modalities: ["text"] },
] };
const profile: Profile = { email: "test@example.org", group_id: 35, group_name: "多分组（2）", group_ids: [35, 21], group_names: ["国模系列", "ChatGPT企业"], expires_at: "2099-01-01" };

describe("VandModelPicker", () => {
  let container: HTMLDivElement;
  let root: Root;
  let props: VandModelPickerProps;

  async function render(patch: Partial<VandModelPickerProps> = {}) {
    props = { ...props, ...patch };
    await act(async () => { root.render(<VandModelPicker {...props}/>); });
  }

  function button(label: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) =>
      item.getAttribute("aria-label") === label || item.textContent === label);
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  }

  async function click(label: string) {
    await act(async () => button(label).click());
  }

  async function open() {
    await act(async () => container.querySelector<HTMLButtonElement>(".vmp-trigger")!.click());
  }

  async function group(value: number | null) {
    await act(async () => {
      const select = container.querySelector<HTMLSelectElement>("select")!;
      select.value = value === null ? "auto" : String(value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  async function search(value: string) {
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  const rows = () => Array.from(container.querySelectorAll<HTMLElement>("[data-model]")).map((item) => item.dataset.model);

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    localStorage.clear();
    mocks.profile = { ...profile };
    mocks.invoke.mockReset();
    mocks.invoke.mockImplementation(async (command: string) => command === "vand_plaza" ? plaza : catalog);
    props = {
      model: "qwen4-max", models: ["qwen4-max", "gpt-example", "claude-example", "discovered-only"],
      groupId: null, projectDefault: null, onSelect: vi.fn(), onProjectDefault: vi.fn(), disabled: false, onRefresh: vi.fn(),
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await render();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("loads on opening and preserves the prop's exact selectable IDs", async () => {
    expect(mocks.invoke).not.toHaveBeenCalled();
    await open();
    expect(mocks.invoke.mock.calls.map((call) => call[0])).toEqual(["vand_plaza", "vand_models"]);
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    expect(rows()).toEqual(props.models);
    expect(rows()).not.toContain("plaza-only");
    expect(rows()).not.toContain("metadata-only");
    const qwen = container.querySelector('[data-model="qwen4-max"]')!;
    expect(qwen.textContent).toContain("¥2.50");
    expect(qwen.textContent).toContain("识图");
    expect(qwen.textContent).toContain("推理");
    expect(qwen.textContent).toContain("工具调用");
    expect(qwen.textContent).toContain("128K 上下文");
    expect(container.querySelector('[data-model="claude-example"] .vmp-price-summary')?.textContent).toContain("¥1.00");
  });

  it("searches manufacturers and exact IDs and filters by manufacturer", async () => {
    await open();
    await search("阿里");
    expect(rows()).toEqual(["qwen4-max"]);
    await search("Anthropic");
    expect(rows()).toEqual(["claude-example"]);
    await search("");
    const vendor = Array.from(container.querySelectorAll<HTMLButtonElement>(".vmp-vendors button")).find((item) => item.textContent?.startsWith("OpenAI"))!;
    await act(async () => vendor.click());
    expect(rows()).toEqual(["gpt-example"]);
  });

  it("shows a fixed current group directly on the closed trigger", async () => {
    await render({ groupId: 35 });
    const trigger = container.querySelector<HTMLButtonElement>(".vmp-trigger")!;
    expect(trigger.textContent).toContain("qwen4-max");
    expect(trigger.querySelector(".vmp-trigger-group")?.textContent).toBe("国模系列");
    expect(trigger.querySelector(".vmp-trigger-group")?.getAttribute("title")).toBe("国模系列");
    await render({ groupId: null });
    expect(trigger.querySelector(".vmp-trigger-group")).toBeNull();
  });

  it("limits model rows, search and every displayed price to authorized groups", async () => {
    await render({ models: [...props.models, "plaza-only"] });
    await open();
    expect(rows()).not.toContain("plaza-only");
    expect(container.textContent).not.toContain("未授权特价组");
    const qwen = container.querySelector('[data-model="qwen4-max"]')!;
    expect(qwen.querySelector(".vmp-price-summary")?.textContent).toContain("¥2.50");
    expect(qwen.textContent).not.toContain("¥0.01");
    await search("未授权特价组");
    expect(rows()).toEqual([]);
  });

  it("switches a specified group only after controlled props confirm it", async () => {
    await open();
    await group(35);
    expect(props.onSelect).not.toHaveBeenCalled();
    await click("应用分组");
    expect(props.onSelect).toHaveBeenCalledWith("qwen4-max", 35);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain("正在确认会话模型和分组");
    expect(readModelPreferences(modelPreferenceKey(profile.email)).recent).toEqual([]);
    await render({ groupId: 35 });
    expect(container.textContent).toContain("已应用 qwen4-max · 国模系列");
    expect(readModelPreferences(modelPreferenceKey(profile.email)).recent).toEqual(["qwen4-max"]);
  });

  it("confirms clearing an explicit group back to automatic with the same model", async () => {
    await render({ groupId: 35 });
    await open();
    await group(null);
    await click("应用分组");
    expect(props.onSelect).toHaveBeenCalledWith("qwen4-max", null);
    expect(container.textContent).toContain("正在确认");
    await render({ groupId: null });
    expect(container.textContent).toContain("已应用 qwen4-max · 自动选择分组");
  });

  it("requires a supported model when browsing another group", async () => {
    await open();
    await group(21);
    expect(button("应用分组").disabled).toBe(true);
    expect(rows()).toEqual(["gpt-example", "claude-example"]);
    await click("使用 gpt-example，ChatGPT企业");
    expect(props.onSelect).toHaveBeenCalledWith("gpt-example", 21);
    await render({ model: "gpt-example" });
    expect(container.textContent).toContain("正在确认");
    await render({ groupId: 21 });
    expect(container.textContent).toContain("已应用 gpt-example · ChatGPT企业");
  });

  it("reports an unconfirmed selection and keeps the panel available for retry", async () => {
    await open();
    vi.useFakeTimers();
    await click("使用 gpt-example，自动选择分组");
    await act(async () => { vi.advanceTimersByTime(5001); });
    expect(container.textContent).toContain("尚未确认会话模型和分组生效");
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(readModelPreferences(modelPreferenceKey(profile.email)).recent).toEqual([]);
    expect(button("使用 gpt-example，自动选择分组").disabled).toBe(false);
  });

  it("prevents unauthorized group selection and identifies old multi-group credentials", async () => {
    mocks.profile = { ...profile, group_ids: undefined, group_names: undefined };
    await render();
    await open();
    expect(container.textContent).toContain("旧版多分组授权");
    expect(container.querySelector(".vmp-offer")).toBeNull();
    expect(container.querySelectorAll("select option")).toHaveLength(1);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(button("使用 gpt-example，自动选择分组").disabled).toBe(false);
  });

  it("keeps favorites across reopen and excludes IDs that discovery removes", async () => {
    await open();
    await click("收藏 qwen4-max");
    await click("收藏 gpt-example");
    await click("收藏");
    expect(rows()).toEqual(["qwen4-max", "gpt-example"]);
    await click("关闭模型选择器");
    await open();
    await click("收藏");
    expect(rows()).toEqual(["qwen4-max", "gpt-example"]);
    await render({ models: ["gpt-example"] });
    expect(rows()).toEqual(["gpt-example"]);
    await click("取消收藏 gpt-example");
    expect(rows()).toEqual([]);
  });

  it("shows confirmed recent selections in most-recent order", async () => {
    await open();
    await click("使用 gpt-example，自动选择分组");
    await render({ model: "gpt-example" });
    await click("使用 qwen4-max，自动选择分组");
    await render({ model: "qwen4-max" });
    await click("最近使用");
    expect(rows()).toEqual(["qwen4-max", "gpt-example"]);
  });

  it("keeps project-default actions independent from conversation selection", async () => {
    await open();
    await click("设为项目默认模型和分组 · gpt-example · 自动选择分组");
    expect(props.onProjectDefault).toHaveBeenCalledWith("gpt-example", null);
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(container.textContent).toContain("正在确认项目默认模型");
    await render({ projectDefault: { model: "gpt-example", groupId: null } });
    expect(button("取消项目默认模型和分组 · gpt-example · 自动选择分组").getAttribute("aria-pressed")).toBe("true");
    await click("取消项目默认模型和分组 · gpt-example · 自动选择分组");
    expect(props.onProjectDefault).toHaveBeenLastCalledWith(null);
    await render({ projectDefault: null });
    expect(container.textContent).toContain("项目默认模型和分组已更新");
  });

  it("allows removing an unavailable project default", async () => {
    await render({ projectDefault: "removed-model" });
    await open();
    expect(container.textContent).toContain("removed-model 当前不可用");
    await click("清除项目默认");
    expect(props.onProjectDefault).toHaveBeenCalledWith(null);
  });

  it("reports unconfirmed project-default changes and allows retry", async () => {
    await open();
    vi.useFakeTimers();
    await click("设为项目默认模型和分组 · gpt-example · 自动选择分组");
    await act(async () => { vi.advanceTimersByTime(5001); });
    expect(container.textContent).toContain("项目默认模型和分组保存失败");
    expect(button("设为项目默认模型和分组 · gpt-example · 自动选择分组").disabled).toBe(false);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it("saves the pending fixed group independently and confirms both default fields", async () => {
    await open();
    await group(35);
    await click("将当前模型和待选分组设为项目默认");
    expect(props.onProjectDefault).toHaveBeenCalledWith("qwen4-max", 35);
    expect(props.onSelect).not.toHaveBeenCalled();
    await render({ projectDefault: { model: "qwen4-max", groupId: null } });
    expect(container.textContent).toContain("正在确认项目默认模型和分组");
    await render({ projectDefault: { model: "qwen4-max", groupId: 35 } });
    expect(container.textContent).toContain("已存项目默认 · qwen4-max · 国模系列");
    expect(container.textContent).toContain("按当前账户保存，仅用于此后新建的项目会话");
    expect(button("取消项目默认模型和分组 · qwen4-max · 国模系列").getAttribute("aria-pressed")).toBe("true");
    await group(null);
    expect(button("设为项目默认模型和分组 · qwen4-max · 自动选择分组").getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector('[data-model="qwen4-max"] .vmp-default-label')?.textContent).toContain("国模系列");
    await click("设为项目默认模型和分组 · qwen4-max · 自动选择分组");
    expect(props.onProjectDefault).toHaveBeenLastCalledWith("qwen4-max", null);
  });

  it("keeps a revoked group explicit and lets the user replace or clear the default", async () => {
    await render({ groupId: 99, projectDefault: { model: "qwen4-max", groupId: 99 } });
    expect(button("模型或分组失效，点击处理")).toBeDefined();
    await click("模型或分组失效，点击处理");
    expect(container.textContent).toContain("已存分组 未授权特价组 已失效");
    expect(container.querySelector<HTMLSelectElement>("select")?.value).toBe("99");
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onProjectDefault).not.toHaveBeenCalled();
    await click("清除项目默认");
    expect(props.onProjectDefault).toHaveBeenCalledWith(null);
    await render({ projectDefault: null });
    await group(35);
    await click("设为项目默认模型和分组 · qwen4-max · 国模系列");
    expect(props.onProjectDefault).toHaveBeenLastCalledWith("qwen4-max", 35);
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it("identifies a fixed default whose model was removed from the group without resetting it", async () => {
    await render({ projectDefault: { model: "gpt-example", groupId: 35 } });
    await open();
    expect(container.textContent).toContain("已存项目默认 · gpt-example · 国模系列");
    expect(container.querySelector('.vmp-project-default [role="alert"]')).not.toBeNull();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(props.onProjectDefault).not.toHaveBeenCalled();
  });

  it("allows clearing corrupt defaults and requires an explicit choice for an invalid session route", async () => {
    await render({ projectDefault: { invalid: true }, routeInvalid: true });
    await open();
    expect(container.textContent).toContain("无法确认项目默认模型和分组");
    expect(container.textContent).toContain("当前会话分组无效");
    await click("清除项目默认");
    expect(props.onProjectDefault).toHaveBeenCalledWith(null);
    expect(props.onSelect).not.toHaveBeenCalled();
    await click("使用 qwen4-max，自动选择分组");
    expect(props.onSelect).toHaveBeenCalledWith("qwen4-max", null);
    expect(container.textContent).toContain("正在确认会话模型和分组");
    await render({ projectDefault: null, routeInvalid: false });
    expect(container.textContent).toContain("项目默认模型和分组已更新");
    expect(container.textContent).toContain("已应用 qwen4-max · 自动选择分组");
  });

  it("disables default writes when signed out and reports a synchronous save failure", async () => {
    await render({ onProjectDefault: vi.fn(() => { throw new Error("storage full"); }) });
    await open();
    await click("设为项目默认模型和分组 · qwen4-max · 自动选择分组");
    expect(container.textContent).toContain("项目默认模型和分组保存失败");
    mocks.profile = null;
    await render();
    expect(button("将当前模型和待选分组设为项目默认").disabled).toBe(true);
  });

  it("keeps favorites usable in memory when local storage is unavailable", async () => {
    const storage = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("full"); });
    try {
      await open();
      await click("收藏 qwen4-max");
      await click("收藏 gpt-example");
      await click("收藏");
      expect(rows()).toEqual(["qwen4-max", "gpt-example"]);
      await click("取消收藏 qwen4-max");
      expect(rows()).toEqual(["gpt-example"]);
    } finally { storage.mockRestore(); }
  });

  it("uses selectable IDs when metadata requests fail and retries a refresh", async () => {
    mocks.invoke.mockRejectedValue(new Error("network"));
    await open();
    expect(rows()).toEqual(props.models);
    expect(container.textContent).toContain("模型广场价格暂时不可用");
    expect(container.textContent).toContain("模型能力信息暂时不可用");
    expect(button("使用 gpt-example，自动选择分组").disabled).toBe(false);
    mocks.invoke.mockImplementation(async (command: string) => command === "vand_plaza" ? plaza : catalog);
    await click("刷新模型和价格");
    expect(container.textContent).not.toContain("模型广场价格暂时不可用");
    expect(props.onRefresh).toHaveBeenCalledTimes(2);
  });

  it("does not load or mutate selections while disabled and closes on a running task", async () => {
    await render({ disabled: true });
    await open();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
    await render({ disabled: false });
    await open();
    await render({ disabled: true });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it("discards responses from a previous open and isolates account preferences", async () => {
    let resolveOld: (value: unknown) => void = () => {};
    mocks.invoke.mockImplementation((command: string) => command === "vand_plaza"
      ? new Promise((resolve) => { resolveOld = resolve; }) : Promise.resolve(catalog));
    await open();
    await click("收藏 qwen4-max");
    await click("关闭模型选择器");
    mocks.profile = { ...profile, email: "other@example.org" };
    mocks.invoke.mockImplementation(async (command: string) => command === "vand_plaza" ? { groups: [] } : catalog);
    await render();
    await open();
    await act(async () => resolveOld(plaza));
    expect(container.querySelector('[data-model="qwen4-max"] .vmp-price-summary')).toBeNull();
    await click("收藏");
    expect(rows()).toEqual([]);
  });

  it("uses the active i18n language", async () => {
    await act(async () => { await i18n.changeLanguage("en"); });
    await open();
    expect(container.textContent).toContain("Choose a model");
    expect(button("Use gpt-example, Automatic group")).toBeDefined();
    expect(container.textContent).toContain("CNY / million tokens");
  });
});
