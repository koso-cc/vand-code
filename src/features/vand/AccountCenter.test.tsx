import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "@/lib/sha256";
import type { Profile, Usage } from "./billing";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  openExternal: vi.fn(),
  profileChanged: vi.fn(),
  reload: vi.fn(),
  state: { bySession: {} as Record<string, { streaming: boolean }> },
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@/lib/platform", () => ({ isWeb: false, openExternal: mocks.openExternal }));
vi.mock("@/features/chat/store", () => ({
  useChatStore: Object.assign(
    (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
    { getState: () => mocks.state },
  ),
}));

import i18n from "@/lib/i18n";
import { APP_VERSION } from "@/version/app-version";
import "./copy";
import { AccountCenter } from "./AccountCenter";
import { VandGate, useVandProfile } from "./VandAccount";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const profile: Profile = {
  email: "user@example.com", group_id: 35, group_name: "Multi-group (2)",
  group_ids: [35, 12], group_names: ["National", "Grok"], expires_at: "2030-01-01T00:00:00Z",
};
const legacy: Profile = { email: profile.email, group_id: 35, group_name: "多分组（7）", expires_at: profile.expires_at };
const usage: Usage = {
  balance: 12.5, isValid: true,
  usage: {
    today: { cost: 4, actual_cost: 0.5, requests: 3, total_tokens: 300 },
    total: { actual_cost: 9.5, requests: 40, total_tokens: 9000 },
  },
  daily_usage: [
    { date: "2026-12-23", actual_cost: 1.25, requests: 2, total_tokens: 100 },
    { date: "2026-12-24", actual_cost: 0.5, requests: 3, total_tokens: 300 },
  ],
  model_stats: [
    { model: "vendor/free-model", cost: 3, actual_cost: 0, requests: 2, total_tokens: 30 },
    { model: "vendor/paid-model", cost: 4, actual_cost: 2, requests: 10, total_tokens: 300 },
    { model: "vendor/unknown-actual", cost: 9, requests: 1 },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
  vi.clearAllMocks();
  localStorage.clear();
  mocks.state.bySession = {};
  mocks.invoke.mockImplementation((command: string) => {
    if (command === "vand_usage") return Promise.resolve(usage);
    if (command === "vand_profile" || command === "vand_login") return Promise.resolve(profile);
    if (command === "vand_logout") return Promise.resolve(true);
    if (command === "vand_diagnose") return Promise.resolve({ site: true, gateway: false, authorized: null });
    return Promise.resolve(false);
  });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } },
    close: { configurable: true, value(this: HTMLDialogElement) {
      this.removeAttribute("open");
      this.dispatchEvent(new Event("close"));
    } },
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
  vi.useRealTimers();
});

async function renderCenter(account = profile) {
  await act(async () => {
    root.render(<AccountCenter profile={account} onProfileChange={mocks.profileChanged}/>);
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

function button(label: string, scope: ParentNode = document.body) {
  const result = Array.from(scope.querySelectorAll("button")).find((element) =>
    element.textContent?.trim() === label || element.getAttribute("aria-label") === label);
  if (!result) throw new Error(`Missing button ${label}`);
  return result;
}

async function click(element: HTMLElement) {
  await act(async () => { element.click(); });
}

function calls(command: string) {
  return mocks.invoke.mock.calls.filter(([name]) => name === command);
}

async function typeBudget(scope: HTMLElement, text: string) {
  const input = scope.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function saveBudget(scope: HTMLElement, text: string) {
  await click(button("Set amount", scope));
  await typeBudget(scope, text);
  await click(button("Save", scope));
}


describe("Account center", () => {
  it("shows the installed build version in the account footer", async () => {
    await renderCenter();
    await click(document.querySelector<HTMLButtonElement>(".vc-account")!);
    expect(document.querySelector(".vc-dialog[open] .vc-signout small")?.textContent).toBe("v" + APP_VERSION);
  });

  it("lets an active account change groups only after confirming", async () => {
    await renderCenter();
    await click(button("Change groups"));
    expect(button("Revoke and authorize again")).toBeDefined();
    await click(button("Cancel", document.querySelector(".vc-authorization")!));
    expect(calls("vand_logout")).toHaveLength(0);
    expect(calls("vand_login")).toHaveLength(0);
  });

  it("selects a specific day, restores the active period and copies safe fields", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await renderCenter();
    await click(button("7 days"));
    const day = document.querySelector<HTMLButtonElement>(".vc-trend-day")!;
    await click(day);
    expect(day.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$1.25");
    await click(day);
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$1.75");
    await click(button("Copy details"));
    expect(writeText).toHaveBeenCalledWith("Date\tUSD\tRequests\tTokens\n2026-12-23\t1.25\t2\t100\n2026-12-24\t0.5\t3\t300");
    await click(button("Run diagnostics"));
    await click(button("Copy diagnostics"));
    const result = writeText.mock.calls[1][0];
    expect(result.split("\n")[0]).toBe("V& Code " + APP_VERSION);
    expect(result).toContain("Gateway: Failed");
    expect(result).toContain("Device authorization: Unknown");
    expect(result).not.toContain(profile.email);
    expect(result).not.toContain("National");
  });

  it("shows copy failure without leaking the error or writing stale records", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("private message")) } });
    await renderCenter();
    await click(button("Copy details"));
    expect(document.body.textContent).toContain("Copy failed");
    expect(document.body.textContent).not.toContain("private message");
    mocks.invoke.mockRejectedValue(new Error("network unavailable"));
    await click(button("Refresh usage"));
    expect(document.querySelector(".vc-trend-figure .vc-copy")).toBeNull();
  });

it("keeps both budget periods local, validates cents and flags the exact threshold", async () => {
    await renderCenter();
    const [daily, monthly] = document.querySelectorAll<HTMLElement>(".vc-budget");
    await click(button("Set amount", daily));
    await typeBudget(daily, "0.009");
    await click(button("Save", daily));
    expect(daily.querySelector("[role=alert]")).not.toBeNull();

    await typeBudget(daily, "0.50");
    await click(button("Save", daily));
    expect(daily.querySelector(".is-over")?.textContent).toContain("Daily alert reached");
    expect(document.querySelector(".vc-account")?.textContent).toContain("Daily alert reached");
    expect(daily.querySelector("progress")?.value).toBe(0.5);

    await saveBudget(monthly, "2.00");
    expect(monthly.querySelector("progress")?.value).toBe(1.75);
    expect(monthly.querySelector("progress")?.max).toBe(2);
    expect(monthly.querySelector(".is-over")).toBeNull();
    expect(monthly.textContent).toContain("actual charges reported for this month");

    await click(button("Edit", daily));
    await click(button("Disable", daily));
    expect(daily.querySelector(".is-over")).toBeNull();
    expect(daily.querySelector("progress")).toBeNull();

    await click(button("Edit", monthly));
    await typeBudget(monthly, "1.75");
    await click(button("Save", monthly));
    expect(monthly.querySelector(".is-over")?.textContent).toContain("Reported monthly spend reached");
    expect(document.querySelector(".vc-account")?.textContent).toContain("Monthly alert reached");
    expect(calls("vand_usage")).toHaveLength(1);
  });

  it("isolates saved budgets, drafts and pending usage by account", async () => {
    localStorage.setItem("vand.localDailyBudget.usd.v1", "0.25");
    await renderCenter();
    let [daily, monthly] = document.querySelectorAll<HTMLElement>(".vc-budget");
    expect(daily.querySelector("progress")).toBeNull();
    await saveBudget(daily, "0.50");
    await saveBudget(monthly, "1.75");
    const hash = sha256Hex(profile.email);
    expect(localStorage.getItem("vand.spendingBudget.usd.v1.daily." + hash)).toBe("0.5");
    expect(localStorage.getItem("vand.spendingBudget.usd.v1.monthly." + hash)).toBe("1.75");
    expect(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).some((key) => key?.includes(profile.email))).toBe(false);
    await click(button("Edit", daily));
    await typeBudget(daily, "10.00");
    let finish: (value: Usage) => void = () => {};
    mocks.invoke.mockReturnValueOnce(new Promise<Usage>((resolve) => { finish = resolve; }));
    await click(button("Refresh usage"));

    mocks.invoke.mockResolvedValue({ usage: { today: { actual_cost: 0 } } });
    await renderCenter({ ...profile, email: "other@example.com" });
    [daily, monthly] = document.querySelectorAll<HTMLElement>(".vc-budget");
    expect(daily.querySelector("input")).toBeNull();
    expect(daily.querySelector("progress")).toBeNull();
    expect(monthly.querySelector("progress")).toBeNull();
    await act(async () => { finish(usage); });
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$0.00");

    mocks.invoke.mockResolvedValue(usage);
    await renderCenter({ ...profile, email: profile.email.toUpperCase() });
    [daily, monthly] = document.querySelectorAll<HTMLElement>(".vc-budget");
    expect(daily.querySelector("progress")?.max).toBe(0.5);
    expect(monthly.querySelector("progress")?.max).toBe(1.75);
    expect(localStorage.getItem("vand.localDailyBudget.usd.v1")).toBe("0.25");
  });

  it("uses only reported month dates and keeps standard amounts separate from actual spend", async () => {
    mocks.invoke.mockResolvedValue({
      ...usage,
      daily_usage: [
        { date: "2026-11-30", actual_cost: 7 },
        { date: "2026-12-22", cost: 2, actual_cost: 0, requests: 0 },
        { date: "2026-12-23", cost: 3, actual_cost: null, requests: 2 },
        { date: "2026-12-24", cost: 4, actual_cost: 0.5, requests: 3 },
      ],
    });
    await renderCenter();
    await click(button("This month"));
    expect(document.querySelector(".vc-usage-grid dt")?.textContent).toBe("Reported spend this month");
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$0.50");
    expect(document.querySelector(".vc-spending")?.textContent).toContain("3 days reported, 2 with actual spend");
    expect(document.querySelectorAll(".vc-usage-grid dd")[1]?.textContent).toBe("$9.00");
    expect(document.querySelectorAll(".vc-trend-day")).toHaveLength(3);
    const dates = [...document.querySelectorAll(".vc-sr-only tbody tr")].map((row) => row.firstChild?.textContent);
    expect(dates).toEqual(["2026-12-22", "2026-12-23", "2026-12-24"]);
    expect(document.querySelectorAll(".vc-spending-missing-track")).toHaveLength(1);

    await click(document.querySelectorAll<HTMLButtonElement>(".vc-trend-day")[0]);
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$0.00");
    await click(document.querySelectorAll<HTMLButtonElement>(".vc-trend-day")[1]);
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("—");
    expect(document.querySelector(".vc-spending-details")?.textContent).toContain("Charges by group are unavailable");
    await click(button("View usage details on VAND.APP"));
    expect(mocks.openExternal).toHaveBeenCalledWith("https://vand.app/usage");
    expect(calls("vand_usage")).toHaveLength(1);
  });

  it("keeps 31 reporting days available while the seven-day view uses seven calendar days", async () => {
    vi.setSystemTime(new Date("2027-01-01T15:00:00Z"));
    mocks.invoke.mockResolvedValue({
      ...usage,
      daily_usage: Array.from({ length: 31 }, (_, index) => ({
        date: new Date(Date.UTC(2027, 0, index - 29)).toISOString().slice(0, 10),
        actual_cost: 1,
        cost: 2,
      })),
    });
    await renderCenter();
    await click(button("7 days"));
    expect(document.querySelectorAll(".vc-trend-day")).toHaveLength(7);
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$7.00");

    vi.setSystemTime(new Date("2027-01-31T12:00:00Z"));
    mocks.invoke.mockResolvedValue({
      ...usage,
      daily_usage: Array.from({ length: 31 }, (_, index) => ({
        date: "2027-01-" + String(index + 1).padStart(2, "0"),
        actual_cost: 1,
        cost: 2,
      })),
    });
    await click(button("Refresh usage"));
    await click(button("This month"));
    expect(document.querySelectorAll(".vc-trend-day")).toHaveLength(31);
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$31.00");
    expect(document.querySelectorAll(".vc-usage-grid dd")[1]?.textContent).toBe("$62.00");

    await click(button("7 days"));
    expect(document.querySelectorAll(".vc-trend-day")).toHaveLength(7);
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$7.00");
    expect(document.querySelector(".vc-sr-only tbody td")?.textContent).toBe("2027-01-25");
    expect(calls("vand_usage")).toHaveLength(2);
  });

  it("shows model details for their rolling 30-day period and never substitutes standard cost", async () => {
    await renderCenter();
    await click(button("This month"));
    const details = document.querySelector<HTMLDetailsElement>(".vc-spending-details")!;
    await click(details.querySelector("summary")!);
    expect(details.textContent).toContain("Rolling 30 days");
    const models = [...details.querySelectorAll("li")];
    expect(models.map((row) => row.querySelector("strong")?.textContent)).toEqual([
      "vendor/paid-model", "vendor/free-model", "vendor/unknown-actual",
    ]);
    expect([...models[0].querySelectorAll("dd")].map((cell) => cell.textContent)).toEqual(["$2.00", "$4.00", "10", "300"]);
    expect([...models[1].querySelectorAll("dd")].map((cell) => cell.textContent)).toEqual(["$0.00", "$3.00", "2", "30"]);
    expect([...models[2].querySelectorAll("dd")].map((cell) => cell.textContent)).toEqual(["—", "$9.00", "1", "—"]);
    await click(button("Today"));
    expect(details.textContent).toContain("Rolling 30 days");
    expect(calls("vand_usage")).toHaveLength(1);

    mocks.invoke.mockResolvedValue({ ...usage, model_stats: undefined });
    await click(button("Refresh usage"));
    expect(details.textContent).toContain("No model details are available");
  });

  it("suppresses stale budget alerts and recovers after usage permission is restored", async () => {
    await renderCenter();
    const daily = document.querySelector<HTMLElement>(".vc-budget")!;
    await saveBudget(daily, "0.50");
    expect(daily.querySelector(".is-over")).not.toBeNull();

    mocks.invoke.mockRejectedValue(new Error("VandNetworkError: private snapshot failure"));
    await click(button("Refresh usage"));
    expect(document.querySelector(".vc-spending")?.textContent).toContain("last successful refresh");
    expect(daily.querySelector(".is-over")).toBeNull();
    expect(daily.querySelector("progress")).toBeNull();

    mocks.invoke.mockRejectedValue(new Error("VandHttpError: HTTP 403 private permission detail"));
    await click(button("Retry"));
    expect(document.querySelector(".vc-spending")?.textContent).toContain("cannot read usage");
    expect(document.querySelector(".vc-authorization")).toBeNull();
    expect(document.querySelector(".vc-usage-grid")).toBeNull();
    expect(document.body.textContent).not.toContain("private permission detail");

    mocks.invoke.mockResolvedValue(usage);
    await click(button("Refresh usage"));
    expect(daily.querySelector(".is-over")).not.toBeNull();
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$0.50");
  });


  it("expires budget progress at the reporting day boundary until usage is refreshed", async () => {
    vi.setSystemTime(new Date("2026-12-31T15:59:59Z"));
    await renderCenter();
    const daily = document.querySelector<HTMLElement>(".vc-budget")!;
    await saveBudget(daily, "0.50");
    expect(daily.querySelector(".is-over")).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(daily.querySelector("progress")).toBeNull();
    expect(document.querySelector(".vc-message")?.textContent).toContain("Refresh to see");
    expect(calls("vand_usage")).toHaveLength(1);
    await click(button("This month"));
    expect(document.querySelector(".vc-spending")?.textContent).toContain("Reporting month 2027-01");
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("—");

    mocks.invoke.mockResolvedValue({ ...usage, daily_usage: [], usage: { today: { actual_cost: 0 } } });
    await click(button("Retry"));
    expect(daily.querySelector("progress")?.value).toBe(0);
    expect(document.querySelector(".vc-message")).toBeNull();
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$0.00");
    expect(document.querySelector(".vc-trend-empty")?.textContent).toBe("No daily records for this month.");
  });

  it("shows all authorized groups and an explicit device expiry", async () => {
    await renderCenter();
    expect(Array.from(document.querySelectorAll(".vc-group")).map((item) => item.textContent)).toEqual(["National", "Grok"]);
    expect(document.querySelector(".vc-identity")?.textContent).toContain(profile.email);
    expect(document.querySelector(".vc-group-upgrade")).toBeNull();
    expect(calls("vand_logout")).toHaveLength(0);
  });

  it("requires confirmation before revoking a valid legacy authorization", async () => {
    await renderCenter(legacy);
    expect(document.querySelector(".vc-group-upgrade")?.textContent).toContain("older authorization");
    await click(button("Authorize again"));
    expect(document.querySelector(".vc-authorization")?.textContent).toContain("revokes this device's existing authorization");
    expect(document.querySelector(".vc-authorization")?.textContent).toContain("Confirm your account and groups again");
    expect(calls("vand_logout")).toHaveLength(0);
    await click(button("Cancel", document.querySelector(".vc-authorization")!));
    expect(calls("vand_logout")).toHaveLength(0);
    expect(document.querySelector(".vc-authorization")).toBeNull();
  });

  it("revokes only after confirmation and reloads after successful authorization", async () => {
    await renderCenter(legacy);
    const originalWindow = window;
    vi.stubGlobal("window", new Proxy(originalWindow, {
      get(target, key) {
        if (key === "location") return { reload: mocks.reload };
        return Reflect.get(target, key, target);
      },
    }));
    await click(button("Authorize again"));
    await click(button("Revoke and authorize again"));
    expect(calls("vand_logout")).toHaveLength(1);
    expect(calls("vand_login")).toHaveLength(1);
    const commands = mocks.invoke.mock.calls.map(([command]) => command);
    expect(commands.indexOf("vand_logout")).toBeLessThan(commands.indexOf("vand_login"));
    expect(mocks.profileChanged).toHaveBeenCalledWith(profile);
    expect(mocks.reload).toHaveBeenCalledOnce();
  });

  it("retains the account and stops reauthorization when revocation fails", async () => {
    await renderCenter(legacy);
    mocks.invoke.mockImplementation((command: string) => command === "vand_logout"
      ? Promise.reject(new Error("private failure detail")) : Promise.resolve(usage));
    await click(button("Authorize again"));
    await click(button("Revoke and authorize again"));
    expect(calls("vand_login")).toHaveLength(0);
    expect(mocks.profileChanged).not.toHaveBeenCalled();
    expect(document.querySelector("[role='alert']")?.textContent).toContain("Could not revoke access");
    expect(document.body.textContent).not.toContain("private failure detail");
  });

  it("cancels the pending browser authorization", async () => {
    let rejectLogin: (error: Error) => void = () => {};
    const pending = new Promise<Profile>((_resolve, reject) => { rejectLogin = reject; });
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "vand_usage") return Promise.resolve(usage);
      if (command === "vand_login") return pending;
      if (command === "vand_profile") return Promise.resolve(null);
      if (command === "vand_cancel_login") rejectLogin(new Error("VandCancelled"));
      return Promise.resolve();
    });
    await renderCenter(legacy);
    await click(button("Authorize again"));
    await click(button("Revoke and authorize again"));
    expect(document.querySelector(".vc-authorization")?.textContent).toContain("Waiting for authorization");
    await click(button("Cancel sign-in"));
    expect(calls("vand_cancel_login")).toHaveLength(1);
    expect(mocks.profileChanged).not.toHaveBeenCalled();
    expect(button("Revoke and authorize again").disabled).toBe(false);
  });

  it("reconciles an authorization completed immediately before cancellation", async () => {
    const next = { ...profile, group_names: ["Claude"] };
    let finishLogin: (value: Profile) => void = () => {};
    const pending = new Promise<Profile>((resolve) => { finishLogin = resolve; });
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "vand_usage") return Promise.resolve(usage);
      if (command === "vand_login") return pending;
      if (command === "vand_cancel_login") finishLogin(next);
      if (command === "vand_profile") return Promise.resolve(next);
      return Promise.resolve();
    });
    await renderCenter(legacy);
    const originalWindow = window;
    vi.stubGlobal("window", new Proxy(originalWindow, {
      get(target, key) {
        if (key === "location") return { reload: mocks.reload };
        return Reflect.get(target, key, target);
      },
    }));
    await click(button("Authorize again"));
    await click(button("Revoke and authorize again"));
    await click(button("Cancel sign-in"));
    expect(mocks.profileChanged).toHaveBeenCalledWith(next);
    expect(mocks.reload).toHaveBeenCalledOnce();
  });

  it("blocks revocation and reauthorization while a task runs", async () => {
    mocks.state.bySession = { task: { streaming: true } };
    await renderCenter(legacy);
    expect(button("Authorize again").disabled).toBe(true);
    expect(button("Sign out and revoke").disabled).toBe(true);
    await click(button("Authorize again"));
    await click(button("Sign out and revoke"));
    expect(calls("vand_logout")).toHaveLength(0);
    expect(calls("vand_usage")).toHaveLength(0);
  });

  it("identifies expired status even when isValid is true", async () => {
    mocks.invoke.mockResolvedValue({ ...usage, isValid: true, status: "expired" });
    await renderCenter();
    expect(document.querySelector(".vc-authorization")?.textContent).toContain("Device authorization expired");
    expect(button("Authorize again")).toBeDefined();
    expect(calls("vand_logout")).toHaveLength(0);
  });

  it("identifies native authorization failures and redacts their detail", async () => {
    mocks.invoke.mockRejectedValue(new Error("VandUnauthorized: private-device-detail"));
    await renderCenter();
    expect(button("Authorize again")).toBeDefined();
    expect(document.body.textContent).not.toContain("private-device-detail");
    expect(calls("vand_logout")).toHaveLength(0);
  });

  it("preserves the last successful usage when refresh fails", async () => {
    await renderCenter();
    mocks.invoke.mockRejectedValue(new Error("VandNetworkError: private-network-detail"));
    await click(button("Refresh usage"));
    expect(document.querySelector(".vc-balance strong")?.textContent).toBe("$12.50");
    expect(document.querySelector(".vc-message")?.textContent).toContain("Last updated");
    expect(document.body.textContent).not.toContain("private-network-detail");
    expect(document.querySelector(".vc-authorization")).toBeNull();
  });

  it("updates the low-balance warning after a successful refresh", async () => {
    mocks.invoke.mockResolvedValue({ ...usage, balance: 5 });
    await renderCenter();
    expect(document.querySelector(".vc-balance-warning")?.textContent).toContain("Low balance");
    mocks.invoke.mockResolvedValue(usage);
    await click(button("Refresh usage"));
    expect(document.querySelector(".vc-balance-warning")).toBeNull();
  });

  it("switches between today's, seven-day and all-time actual usage", async () => {
    await renderCenter();
    const cost = () => document.querySelector(".vc-usage-grid dd")?.textContent;
    expect(cost()).toBe("$0.50");
    await click(button("7 days"));
    expect(cost()).toBe("$1.75");
    expect(button("7 days").getAttribute("aria-pressed")).toBe("true");
    await click(button("All time"));
    expect(cost()).toBe("$9.50");
    expect(document.querySelectorAll(".vc-sr-only tbody tr")).toHaveLength(2);
  });

  it("shows unavailable statistics separately from an empty seven-day response", async () => {
    mocks.invoke.mockResolvedValue({ balance: 0 });
    await renderCenter();
    expect(document.querySelector(".vc-trend-empty")?.textContent).toBe("Daily usage unavailable");
    await click(button("7 days"));
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("—");
    mocks.invoke.mockResolvedValue({ balance: 0, daily_usage: [] });
    await click(button("Refresh usage"));
    expect(document.querySelector(".vc-trend-empty")?.textContent).toContain("No usage");
    expect(document.querySelector(".vc-usage-grid dd")?.textContent).toBe("$0.00");
  });

  it("runs diagnostics only on request and preserves all three result states", async () => {
    await renderCenter();
    expect(calls("vand_diagnose")).toHaveLength(0);
    await click(button("Run diagnostics"));
    expect(document.querySelector(".vc-diagnosis-state.is-online")?.textContent).toBe("Healthy");
    expect(document.querySelector(".vc-diagnosis-state.is-offline")?.textContent).toBe("Failed");
    expect(document.querySelector(".vc-diagnosis-state.is-unknown")?.textContent).toBe("Unconfirmed");
    expect(document.querySelector(".vc-authorization")).toBeNull();
  });

  it("offers explicit reauthorization when diagnostics report invalid access", async () => {
    await renderCenter();
    mocks.invoke.mockResolvedValue({ site: true, gateway: true, authorized: false });
    await click(button("Run diagnostics"));
    expect(button("Authorize again")).toBeDefined();
    expect(calls("vand_logout")).toHaveLength(0);
  });

  it("handles unsupported diagnostics with localized, redacted feedback", async () => {
    await renderCenter();
    mocks.invoke.mockRejectedValue(new Error("unknown command private-detail"));
    await click(button("Run diagnostics"));
    expect(document.querySelector("[role='alert']")?.textContent).toContain("Diagnostics unavailable");
    expect(document.body.textContent).not.toContain("private-detail");
  });

  it("requires a separate confirmation for sign-out and preserves failed sessions", async () => {
    await renderCenter();
    mocks.invoke.mockRejectedValue(new Error("revocation failed"));
    await click(button("Sign out and revoke"));
    expect(calls("vand_logout")).toHaveLength(0);
    await click(button("Confirm sign out and revoke"));
    expect(calls("vand_logout")).toHaveLength(1);
    expect(mocks.profileChanged).not.toHaveBeenCalled();
  });

  it("returns to the sign-in gate after confirmed sign-out", async () => {
    await renderCenter();
    await click(button("Sign out and revoke"));
    await click(button("Confirm sign out and revoke"));
    expect(mocks.profileChanged).toHaveBeenCalledWith(null);
  });

  it("refreshes usage after a running task settles", async () => {
    mocks.state.bySession = { task: { streaming: true } };
    await renderCenter();
    mocks.state.bySession = {};
    await renderCenter();
    await act(async () => { await vi.advanceTimersByTimeAsync(1499); });
    expect(calls("vand_usage")).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(calls("vand_usage")).toHaveLength(1);
  });

  it("deduplicates outstanding usage requests", async () => {
    let finish: (value: Usage) => void = () => {};
    mocks.invoke.mockReturnValue(new Promise<Usage>((resolve) => { finish = resolve; }));
    await renderCenter();
    await click(document.querySelector<HTMLButtonElement>(".vc-account")!);
    await click(document.querySelector<HTMLButtonElement>(".vc-account")!);
    expect(calls("vand_usage")).toHaveLength(1);
    await act(async () => { finish(usage); });
    expect(document.querySelector(".vc-balance strong")?.textContent).toBe("$12.50");
  });

  it("opens the dialog with reauthorization confirmation when triggered by vand:open-account-center", async () => {
    await renderCenter();
    const dialog = document.querySelector<HTMLDialogElement>("dialog.vc-dialog")!;
    expect(dialog.hasAttribute("open")).toBe(false);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("vand:open-account-center", { detail: { reauthorize: true } }));
    });
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(document.querySelector(".vc-authorization")?.textContent).toContain("Confirm");
  });
});

describe("VAND profile context", () => {
  function ProfileConsumer() {
    const account = useVandProfile();
    return <div data-testid="profile">{account?.group_names?.join(",") ?? "none"}</div>;
  }

  it("shows the login time left and reconciles a callback received just before cancel", async () => {
    let accepted = false;
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "vand_profile") return Promise.resolve(accepted ? profile : null);
      if (command === "vand_login") return new Promise(() => {});
      if (command === "vand_cancel_login") accepted = true;
      return Promise.resolve(false);
    });
    await act(async () => { root.render(<VandGate><ProfileConsumer/></VandGate>); });
    expect(container.querySelector(".vc-edition span:last-child")?.textContent).toBe("v" + APP_VERSION);
    await click(button("Visit VAND.APP"));
    expect(mocks.openExternal).toHaveBeenCalledWith("https://vand.app");
    await click(button("Sign in with VAND"));
    expect(document.querySelector("[role=timer]")?.textContent).toContain("3:00");
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(document.querySelector("[role=timer]")?.textContent).toContain("2:58");
    await click(button("Cancel sign-in"));
    expect(container.textContent).toContain("National,Grok");
    expect(document.querySelector("[role=timer]")).toBeNull();
  });

  it.each([
    ["VandTimeout", "timed out"],
    ["VandBrowserError", "default browser settings"],
    ["VandCredentialError", "system account"],
    ["VandCallbackError", "Local callback"],
    ["VandNetworkError", "VAND.APP"],
    ["VandUnexpected", "Connection failed"],
  ])("shows safe hints for %s without exposing error text", async (code, expected) => {
    mocks.invoke.mockImplementation((command: string) => command === "vand_login"
      ? Promise.reject(new Error(code + ": private details")) : Promise.resolve(null));
    await act(async () => { root.render(<VandGate><ProfileConsumer/></VandGate>); });
    await click(button("Sign in with VAND"));
    expect(document.querySelector("[role=alert]")?.textContent).toContain(expected);
    expect(document.body.textContent).not.toContain("private details");
    expect(button("Sign in with VAND").disabled).toBe(false);
  });

  it("exposes the current safe profile to model-picker consumers", async () => {
    await act(async () => { root.render(<VandGate><ProfileConsumer/></VandGate>); });
    expect(container.querySelector("[data-testid='profile']")?.textContent).toBe("National,Grok");
  });

  it("returns null outside the account provider", async () => {
    await act(async () => { root.render(<ProfileConsumer/>); });
    expect(container.textContent).toBe("none");
  });
});
