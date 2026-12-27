import { describe, expect, it } from "vitest";
import {
  allowances, authorizationInvalid, available, balanceWarning, hasGroupSummary,
  isAuthorizationFailure, isLowBalance, money, usageTrend, weeklyUsage, type Profile,
} from "./billing";

const profile: Profile = { email: "user@example.com", group_id: 35, group_name: "Personal", expires_at: "2030-01-01T00:00:00Z" };

describe("VAND usage", () => {
  it("distinguishes an unavailable balance from zero", () => {
    expect(money(available().value)).toBe("—");
    expect(money(available({ balance: 0, remaining: 45 }).value)).toBe("$0.00");
    expect(money(0.000003)).toBe("< $0.0001");
    expect(money(12.3456)).toBe("$12.3456");
  });
  it("displays a device quota independently of wallet balance", () => {
    expect(available({ quota: { remaining: 2 }, balance: 73 })).toEqual({ label: "quota", value: 2 });
  });
  it("shows the plan's remaining daily allowance and doesn't display negative allowance", () => {
    expect(available({ subscription: { daily_limit_usd: 5, daily_usage_usd: 1.5 } })).toEqual({ label: "daily", value: 3.5 });
    expect(available({ subscription: { daily_limit_usd: 5, daily_usage_usd: 6 } }).value).toBe(0);
  });

  it("respects the tightest subscription period", () => {
    expect(available({ subscription: {
      daily_limit_usd: 20, daily_usage_usd: 1,
      weekly_limit_usd: 100, weekly_usage_usd: 99,
      monthly_limit_usd: 300, monthly_usage_usd: 200,
    } })).toEqual({ label: "weekly", value: 1 });
    expect(available({ subscription: { monthly_limit_usd: 30, monthly_usage_usd: 31 } })).toEqual({ label: "monthly", value: 0 });
  });

  it("uses rolling limits for keys with only rate limits", () => {
    const usage = { mode: "quota_limited" as const, rate_limits: [
      { window: "5h", limit: 10, used: 9, remaining: 1, reset_at: "2030-01-01T12:00:00Z" },
      { window: "1d", limit: 40, used: 12, remaining: 28 },
    ] };
    expect(available(usage)).toEqual({ label: "window5h", value: 1 });
    expect(allowances(usage)[0].resetAt).toBe("2030-01-01T12:00:00Z");
    expect(balanceWarning(usage)).toBe("lowQuota");
  });

  it("keeps missing quota and subscription values unavailable", () => {
    expect(available({ mode: "quota_limited" }).value).toBeUndefined();
    expect(available({ quota: null, balance: 3 }).value).toBe(3);
    expect(available({ subscription: { daily_limit_usd: 10, daily_usage_usd: null } }).value).toBeUndefined();
    expect(money(null)).toBe("—");
    expect(money(Number.NaN)).toBe("—");
    expect(money(Infinity)).toBe("—");
  });

  it("warns at the wallet threshold including zero and negative balances", () => {
    expect(isLowBalance(5)).toBe(true);
    expect(isLowBalance(5.01)).toBe(false);
    expect(isLowBalance(-1)).toBe(true);
    expect(isLowBalance(undefined)).toBe(false);
    expect(isLowBalance(Infinity)).toBe(false);
    expect(balanceWarning({ balance: 5 })).toBe("lowBalance");
    expect(balanceWarning({ balance: 0 })).toBe("exhausted");
    expect(balanceWarning({ balance: -2 })).toBe("exhausted");
  });

  it("uses proportional warnings for quota instead of wallet thresholds", () => {
    expect(balanceWarning({ quota: { limit: 100, used: 90, remaining: 10 } })).toBe("lowQuota");
    expect(balanceWarning({ quota: { limit: 2, used: 1, remaining: 1 } })).toBeUndefined();
    expect(balanceWarning({ remaining: 3, subscription: {} })).toBeUndefined();
    expect(balanceWarning({ quota: { limit: 100, used: 100, remaining: 0 } })).toBe("exhausted");
  });

  it("identifies invalid authorization from status as well as isValid", () => {
    expect(authorizationInvalid(profile, { isValid: true, status: "expired" }, 0)).toBe(true);
    expect(authorizationInvalid(profile, { isValid: true, status: "disabled" }, 0)).toBe(true);
    expect(authorizationInvalid(profile, { isValid: false }, 0)).toBe(true);
    expect(authorizationInvalid(profile, { isValid: true, status: "quota_exhausted" }, 0)).toBe(false);
    expect(authorizationInvalid(profile, undefined, Date.parse(profile.expires_at))).toBe(true);
  });

  it("classifies native authorization errors without exposing messages", () => {
    expect(isAuthorizationFailure("VandUnauthorized: device key has expired")).toBe(true);
    expect(isAuthorizationFailure(new Error("VandNotLoggedIn: no active desktop session"))).toBe(true);
    expect(isAuthorizationFailure("VandHttpError: HTTP 401")).toBe(true);
    expect(isAuthorizationFailure("VandNetworkError: gateway request failed")).toBe(false);
    expect(isAuthorizationFailure("VandHttpError: HTTP 403")).toBe(false);
  });

  it("detects old multi-group summaries while preserving single-group credentials", () => {
    expect(hasGroupSummary({ ...profile, group_name: "多分组（7）" })).toBe(true);
    expect(hasGroupSummary({ ...profile, group_name: "Multi-group (7)" })).toBe(true);
    expect(hasGroupSummary({ ...profile, group_ids: [35, 12] })).toBe(true);
    expect(hasGroupSummary({ ...profile, group_name: "多分组（7）", group_names: ["National", "Grok"] })).toBe(false);
    expect(hasGroupSummary(profile)).toBe(false);
  });

  it("sorts returned daily data without changing the response and keeps seven days", () => {
    const daily = Array.from({ length: 9 }, (_, index) => ({ date: `2026-12-${10 + index}`, actual_cost: index }));
    daily.reverse();
    expect(usageTrend({ daily_usage: daily })?.map((day) => day.date)).toEqual([
      "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18",
    ]);
    expect(usageTrend({ daily_usage: daily }, 31)).toHaveLength(9);
    expect(daily[0].date).toBe("2026-12-18");
    expect(usageTrend({ daily_usage: [{ date: "2026-02-31" }, { date: "invalid" }] })).toEqual([]);
  });

  it("distinguishes empty daily data from unavailable daily data", () => {
    expect(weeklyUsage(usageTrend({ daily_usage: [] }))).toEqual({ actual_cost: 0, requests: 0, total_tokens: 0 });
    expect(weeklyUsage(usageTrend({ daily_usage: null }))).toBeUndefined();
    expect(weeklyUsage(usageTrend())).toBeUndefined();
  });

  it("totals only complete usage metrics and keeps actual_cost separate", () => {
    expect(weeklyUsage([
      { date: "2026-12-23", actual_cost: 1.25, requests: 2, total_tokens: 100 },
      { date: "2026-12-24", actual_cost: 0.5, requests: 3, total_tokens: 300 },
    ])).toEqual({ actual_cost: 1.75, requests: 5, total_tokens: 400 });
    expect(weeklyUsage([{ date: "2026-12-24", actual_cost: null, requests: 0 }])).toEqual({ requests: 0 });
  });
});
