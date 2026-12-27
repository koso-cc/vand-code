import { sha256Hex } from "@/lib/sha256";
import { readStoredJson } from "@/lib/storage";
import { finite, usageTrend, weeklyUsage, type DailyUsagePoint, type Usage, type UsageSummary } from "../billing";
import { parseBudget } from "../UsageTools";

export type BudgetPeriod = "daily" | "monthly";
export type Budgets = Record<BudgetPeriod, number | null>;

export function spendingAccount(email: string) {
  const normalized = email.trim().toLowerCase();
  return normalized ? sha256Hex(normalized) : "";
}

function budgetKey(account: string, period: BudgetPeriod) {
  return "vand.spendingBudget.usd.v1." + period + "." + account;
}

export function readBudgets(account: string): Budgets {
  const read = (period: BudgetPeriod) => account
    ? readStoredJson(budgetKey(account, period), (value) => finite(value) ? parseBudget(String(value)) : null)
    : null;
  return { daily: read("daily"), monthly: read("monthly") };
}

export function writeBudget(account: string, period: BudgetPeriod, amount: number | null) {
  if (!account) return false;
  try {
    const key = budgetKey(account, period);
    if (amount === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(amount));
    return true;
  } catch {
    return false;
  }
}

type Trend = DailyUsagePoint[] | undefined;
const dayMs = 24 * 60 * 60 * 1000;
// The gateway defaults to Asia/Shanghai and does not return a reporting time zone.
const reportingOffsetMs = 8 * 60 * 60 * 1000;

function reportingDay(now: number) {
  return new Date(now + reportingOffsetMs).toISOString().slice(0, 10);
}

export function reportingDayEnd(now: number) {
  return Date.parse(reportingDay(now) + "T00:00:00Z") + dayMs - reportingOffsetMs;
}

export function reportedTrend(usage?: Usage): Trend {
  const raw = usage?.daily_usage;
  if (!Array.isArray(raw)) return undefined;
  const counts = new Map<string, number>();
  for (const row of raw) {
    if (typeof row?.date === "string") counts.set(row.date, (counts.get(row.date) ?? 0) + 1);
  }
  const days = usageTrend({ daily_usage: raw.filter((row) => counts.get(row?.date) === 1) }, 31);
  return raw.length > 0 && !days?.length ? undefined : days;
}

export function recentSpend(trend: Trend, now: number) {
  const start = reportingDay(now - 6 * dayMs);
  const end = reportingDay(now);
  return trend?.filter(({ date }) => start <= date && date <= end);
}

export function spendingTotal(days: Trend): UsageSummary | undefined {
  if (!days) return undefined;
  const summary = weeklyUsage(days);
  const cost = days.every((day) => finite(day.cost))
    ? days.reduce((sum, day) => sum + day.cost!, 0)
    : undefined;
  return { ...summary, cost: finite(cost) ? cost : undefined };
}

export function monthSpend(trend: Trend, now: number, emptyIsZero: boolean) {
  const today = reportingDay(now);
  const month = today.slice(0, 7);
  const days = trend?.filter((point) => point.date.startsWith(month + "-") && point.date <= today);
  const known = days?.map((day) => day.actual_cost).filter(finite) ?? [];
  const sum = known.reduce((total, cost) => total + cost, 0);
  const actual = known.length > 0 && finite(sum) ? sum : undefined;
  const summary = days?.length ? { ...spendingTotal(days), actual_cost: actual }
    : days && emptyIsZero ? spendingTotal(days) : undefined;
  return { month, days, pricedDays: known.length, summary };
}

export function modelSpending(usage?: Usage) {
  if (!Array.isArray(usage?.model_stats)) return undefined;
  const models = usage.model_stats.filter((row) => typeof row?.model === "string" && row.model.trim());
  if (usage.model_stats.length && !models.length) return undefined;
  const cost = (value: unknown) => finite(value) ? value : -Infinity;
  return models.sort((left, right) => cost(right.actual_cost) - cost(left.actual_cost) || left.model.localeCompare(right.model));
}

export function budgetReached(spent: number | null | undefined, budget: number | null) {
  // Summing decimal charges can fall a few floating-point bits below the threshold.
  return budget !== null && finite(spent) && budget - spent <= Number.EPSILON * budget;
}
