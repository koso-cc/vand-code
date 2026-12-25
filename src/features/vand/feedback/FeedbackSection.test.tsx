import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { FeedbackSection } from "./FeedbackSection";
import type { BugEntry } from "./journal";

const mocks = vi.hoisted(() => {
  let consent = false;
  let account = true;
  let entries: readonly BugEntry[] = [];
  const consentListeners = new Set<() => void>();
  const bugListeners = new Set<() => void>();
  return {
    reset() { consent = false; account = true; entries = []; },
    setAccount(value: boolean) { account = value; },
    entries(value: readonly BugEntry[]) {
      entries = value;
      for (const listener of bugListeners) listener();
    },
    useFeedbackAccount: vi.fn(() => account),
    getConsent: vi.fn(() => consent),
    setConsent: vi.fn((value: boolean) => {
      consent = value;
      for (const listener of consentListeners) listener();
      return true;
    }),
    subscribeConsent: vi.fn((listener: () => void) => {
      consentListeners.add(listener);
      return () => consentListeners.delete(listener);
    }),
    getBugEntries: vi.fn(() => entries),
    subscribeBugs: vi.fn((listener: () => void) => {
      bugListeners.add(listener);
      return () => bugListeners.delete(listener);
    }),
    clearBugEntries: vi.fn(() => {
      entries = [];
      for (const listener of bugListeners) listener();
    }),
    sendFeedback: vi.fn(),
  };
});

vi.mock("./service", () => mocks);
vi.mock("./journal", () => mocks);

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const older: BugEntry = {
  source: "error", kind: "older", location: "app.tsx:10", version: "1.0.0",
  platform: "windows", count: 2, firstAt: "2026-01-01T00:00:00.000Z", lastAt: "2026-01-02T00:00:00.000Z",
};
const newer: BugEntry = {
  source: "render", kind: "newer", location: "view.tsx:20", version: "1.0.1",
  platform: "macos", count: 4, firstAt: "2026-02-01T00:00:00.000Z", lastAt: "2026-02-02T00:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === label);
  if (!found) throw new Error(`button not found: ${label}`);
  return found;
}

function textarea(): HTMLTextAreaElement {
  const found = container.querySelector("textarea");
  if (!(found instanceof HTMLTextAreaElement)) throw new Error("textarea not found");
  return found;
}

function toggle(): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>("input[role=switch]");
  if (!found) throw new Error("automatic sending switch not found");
  return found;
}

function attachment(): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>("input[type=checkbox]:not([role=switch])");
  if (!found) throw new Error("diagnostic checkbox not found");
  return found;
}

async function selectOption(anchor: string, value: string) {
  const field = container.querySelector<HTMLSelectElement>(`[data-setting-anchor="${anchor}"] select`);
  if (!field) throw new Error(`select not found: ${anchor}`);
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function confirmClear() {
  const dialog = document.querySelector('[role="dialog"]');
  const confirm = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((item) => item.textContent?.trim() === "清空本地记录");
  if (!confirm) throw new Error("clear confirmation not found");
  await act(async () => confirm.click());
}

async function render(language = "zh") {
  await i18n.changeLanguage(language);
  await act(async () => root.render(<FeedbackSection />));
}

async function setMessage(value: string) {
  await act(async () => {
    const field = textarea();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reset();
  mocks.entries([older, newer]);
  mocks.sendFeedback.mockResolvedValue(731);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  await i18n.changeLanguage("zh");
});

describe("FeedbackSection", () => {
  it.each(["zh", "en", "ko"])("renders the customer feedback flow in %s", async (language) => {
    await render(language);
    expect(container.querySelector("form")?.getAttribute("aria-label")).toBe(i18n.t("vandFeedback:formTitle"));
    expect(container.textContent).toContain(i18n.t("vandFeedback:sensitive"));
    expect(container.textContent).toContain(i18n.t("vandFeedback:privacy"));
    expect(container.textContent).toContain("newer");
    expect(container.textContent).toContain("older");
  });

  it("requires a non-empty message, caps it at 2000 characters, and keeps the text on failure", async () => {
    await render();
    expect(button("私密发送反馈").disabled).toBe(true);
    await setMessage("A useful report");
    expect(button("私密发送反馈").disabled).toBe(false);
    await act(async () => button("私密发送反馈").click());
    expect(mocks.sendFeedback).toHaveBeenCalledWith({ category: "bug", message: "A useful report" });
    expect(container.textContent).toContain("回执编号 #731");
    expect(textarea().value).toBe("");

    mocks.sendFeedback.mockRejectedValueOnce(new Error("network details must not appear"));
    await setMessage("Keep this draft");
    await act(async () => button("私密发送反馈").click());
    expect(textarea().value).toBe("Keep this draft");
    expect(container.textContent).toContain("反馈发送失败");
    expect(container.textContent).not.toContain("network details must not appear");

    await setMessage("x".repeat(2001));
    expect(button("私密发送反馈").disabled).toBe(true);
  });

  it.each(["bug", "suggestion", "other"])("sends category %s with no diagnostic by default", async (category) => {
    await render();
    expect(attachment().checked).toBe(false);
    await selectOption("category", category);
    await setMessage("  Descriptive feedback  ");
    await act(async () => button("私密发送反馈").click());
    expect(mocks.sendFeedback).toHaveBeenCalledWith({ category, message: "Descriptive feedback" });
  });

  it("validates whitespace and the Unicode character limit even when the form is submitted directly", async () => {
    await render();
    for (const value of [" \n\t", "x".repeat(2001)]) {
      await setMessage(value);
      expect(button("私密发送反馈").disabled).toBe(true);
      await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
      expect(mocks.sendFeedback).not.toHaveBeenCalled();
    }
    await setMessage("🙂".repeat(2000));
    expect(button("私密发送反馈").disabled).toBe(false);
    expect(container.textContent).toContain("2000 / 2000");
    await act(async () => button("私密发送反馈").click());
    expect(mocks.sendFeedback).toHaveBeenCalledWith({ category: "bug", message: "🙂".repeat(2000) });
  });

  it.each(["auth", "invalid", "limited", "network"])("preserves the draft and selected attachment on %s failures", async (code) => {
    mocks.sendFeedback.mockRejectedValueOnce(new Error(code));
    await render();
    await setMessage("Please investigate");
    await act(async () => attachment().click());
    await act(async () => button("私密发送反馈").click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(i18n.t(`vandFeedback:errors.${code}`));
    expect(textarea().value).toBe("Please investigate");
    expect(attachment().checked).toBe(true);
    expect(button("私密发送反馈").disabled).toBe(false);
    await act(async () => button("私密发送反馈").click());
    expect(mocks.sendFeedback).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("回执编号 #731");
  });

  it("prevents duplicate submissions and sends the selected diagnostic only when opted in", async () => {
    let finish!: (id: number) => void;
    mocks.sendFeedback.mockReturnValueOnce(new Promise<number>((resolve) => { finish = resolve; }));
    await render();
    await setMessage("The editor flickers");

    const checkbox = container.querySelector<HTMLInputElement>("input[type=checkbox]");
    expect(checkbox).toBeTruthy();
    await act(async () => checkbox?.click());
    expect(container.textContent).toContain("newer");
    const submit = button("私密发送反馈");
    await act(async () => { submit.click(); submit.click(); });
    expect(mocks.sendFeedback).toHaveBeenCalledTimes(1);
    expect(button("正在发送…").disabled).toBe(true);
    expect(mocks.sendFeedback).toHaveBeenCalledWith(expect.objectContaining({
      diagnostic: newer,
    }));
    await act(async () => finish(732));
    expect(container.textContent).toContain("回执编号 #732");
  });

  it("keeps the selected diagnostic when new records arrive and cancels the attachment if it is removed", async () => {
    await render();
    await act(async () => attachment().click());
    const olderKey = JSON.stringify([older.source, older.kind, older.location, older.version, older.platform]);
    await selectOption("diagnostic", olderKey);
    const newest = { ...newer, kind: "third", lastAt: "2026-03-01T00:00:00.000Z" };
    await act(async () => mocks.entries([newest, newer, older]));
    expect(container.querySelector('[aria-label="本次附带的 BUG 摘要预览"]')?.textContent).toContain("older");
    await setMessage("Stable attachment");
    await act(async () => button("私密发送反馈").click());
    expect(mocks.sendFeedback).toHaveBeenLastCalledWith({ category: "bug", message: "Stable attachment", diagnostic: older });
    await act(async () => attachment().click());
    await act(async () => mocks.entries([]));
    expect(attachment().checked).toBe(false);
    expect(attachment().disabled).toBe(true);
    await act(async () => mocks.entries([newest]));
    expect(attachment().checked).toBe(false);
  });

  it("requires login for submission and automatic sending, while local records remain available", async () => {
    mocks.setAccount(false);
    await render();
    expect(container.textContent).toContain("登录 VAND 账号后可提交反馈");
    expect(button("私密发送反馈").disabled).toBe(true);
    const toggle = container.querySelector<HTMLInputElement>("input[role=switch]");
    expect(toggle?.disabled).toBe(true);
    await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(mocks.sendFeedback).not.toHaveBeenCalled();
    expect(mocks.setConsent).not.toHaveBeenCalled();
    expect(container.textContent).toContain("newer");
    expect(container.textContent).toContain("older");
  });

  it("reflects external consent changes and reports a failed save using fixed copy", async () => {
    await render();
    expect(mocks.setConsent).not.toHaveBeenCalled();
    await act(async () => mocks.setConsent(true));
    expect(toggle().checked).toBe(true);
    await act(async () => mocks.setConsent(false));
    expect(toggle().checked).toBe(false);
    mocks.setConsent.mockReturnValueOnce(false);
    await act(async () => toggle().click());
    expect(toggle().checked).toBe(false);
    expect(container.textContent).toContain(i18n.t("vandFeedback:consentFailed"));
  });

  it("keeps automatic sending off by default and allows explicit consent to be revoked", async () => {
    await render();
    const toggle = container.querySelector<HTMLInputElement>("input[role=switch]");
    expect(toggle?.checked).toBe(false);
    await act(async () => toggle?.click());
    expect(mocks.setConsent).toHaveBeenCalledWith(true);
    expect(container.textContent).toContain("自动发送已开启");
    await act(async () => toggle?.click());
    expect(mocks.setConsent).toHaveBeenLastCalledWith(false);
    expect(container.textContent).toContain("自动发送已关闭");
  });

  it("sorts local records by latest time and clears them", async () => {
    await render();
    const text = container.textContent ?? "";
    expect(text.indexOf("newer")).toBeLessThan(text.indexOf("older"));
    await act(async () => button("清空本地记录").click());
    expect(mocks.clearBugEntries).not.toHaveBeenCalled();
    await confirmClear();
    expect(mocks.clearBugEntries).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("本地 BUG 记录已清空");
    expect(container.textContent).toContain("暂无本地 BUG 记录");
  });

  it("preserves records on clear cancellation and reports clear failures", async () => {
    await render();
    await act(async () => button("清空本地记录").click());
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((item) => item.textContent === "取消");
    await act(async () => cancel?.click());
    expect(mocks.clearBugEntries).not.toHaveBeenCalled();
    expect(container.textContent).toContain("newer");
    mocks.clearBugEntries.mockImplementationOnce(() => { throw new Error("private storage path"); });
    await act(async () => button("清空本地记录").click());
    await confirmClear();
    expect(container.textContent).toContain(i18n.t("vandFeedback:clearFailed"));
    expect(container.textContent).not.toContain("private storage path");
  });
});
