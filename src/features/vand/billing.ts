export type Profile = {
  email: string;
  group_id: number;
  group_name: string;
  expires_at: string;
  group_ids?: number[];
  group_names?: string[];
};
export type UsageSummary = {
  requests?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  total_tokens?: number | null;
  cost?: number | null;
  actual_cost?: number | null;
};

export type DailyUsagePoint = UsageSummary & {
  date: string;
};

export type ModelUsage = UsageSummary & { model: string };

export type Usage = {
  isValid?: boolean;
  mode?: "quota_limited" | "unrestricted";
  status?: string;
  planName?: string;
  balance?: number | null;
  remaining?: number | null;
  expires_at?: string | null;
  quota?: { limit?: number | null; used?: number | null; remaining?: number | null } | null;
  rate_limits?: { window: string; limit?: number; used?: number; remaining?: number; reset_at?: string | null }[] | null;
  usage?: { today?: UsageSummary | null; total?: UsageSummary | null } | null;
  subscription?: {
    daily_limit_usd?: number | null;
    daily_usage_usd?: number | null;
    weekly_limit_usd?: number | null;
    weekly_usage_usd?: number | null;
    monthly_limit_usd?: number | null;
    monthly_usage_usd?: number | null;
    expires_at?: string | null;
  } | null;
  daily_usage?: DailyUsagePoint[] | null;
  model_stats?: ModelUsage[] | null;
};

export const LOW_BALANCE_THRESHOLD = 5;

export function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function money(value?: number | null) {
  if (!finite(value)) return "—";
  if (value > 0 && value < 0.0001) return "< $0.0001";
  return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

export type Allowance = {
  label: string;
  limit: number;
  used?: number;
  remaining?: number;
  resetAt?: string | null;
};

export function allowances(usage?: Usage): Allowance[] {
  const result: Allowance[] = [];
  const quota = usage?.quota;
  if (finite(quota?.limit) && quota.limit > 0) {
    result.push({ label: "quota", limit: quota.limit, used: quota.used ?? undefined,
      remaining: finite(quota.remaining) ? Math.max(0, quota.remaining) : finite(quota.used) ? Math.max(0, quota.limit - quota.used) : undefined });
  }
  for (const item of usage?.rate_limits ?? []) {
    if (!finite(item.limit) || item.limit <= 0) continue;
    const labels: Record<string, string> = { "5h": "window5h", "1d": "window1d", "7d": "window7d" };
    result.push({ label: labels[item.window] ?? "quota", limit: item.limit, used: item.used,
      remaining: finite(item.remaining) ? Math.max(0, item.remaining) : finite(item.used) ? Math.max(0, item.limit - item.used) : undefined,
      resetAt: item.reset_at });
  }
  const plan = usage?.subscription;
  for (const period of ["daily", "weekly", "monthly"] as const) {
    const limit = plan?.[`${period}_limit_usd`];
    const used = plan?.[`${period}_usage_usd`];
    if (finite(limit) && limit > 0) {
      result.push({ label: period, limit, used: finite(used) ? used : undefined,
        remaining: finite(used) ? Math.max(0, limit - used) : undefined });
    }
  }
  return result;
}

export function available(usage?: Usage): { label: string; value?: number } {
  const limits = allowances(usage).filter((item) => finite(item.remaining));
  const limiting = limits.reduce<Allowance | undefined>((lowest, item) =>
    !lowest || item.remaining! < lowest.remaining! ? item : lowest, undefined);
  if (limiting) return { label: limiting.label, value: limiting.remaining };
  if (usage?.quota || usage?.mode === "quota_limited") {
    const value = usage.quota?.remaining ?? usage.remaining;
    return { label: "quota", value: finite(value) ? Math.max(0, value) : undefined };
  }
  const value = usage?.balance ?? usage?.remaining;
  return { label: usage?.subscription || (usage?.planName && !finite(usage.balance)) ? "allowance" : "balance",
    value: finite(value) ? value : undefined };
}

export function isLowBalance(value?: number) {
  return typeof value === "number" && Number.isFinite(value) && value <= LOW_BALANCE_THRESHOLD;
}

export function balanceWarning(usage?: Usage): "lowBalance" | "lowQuota" | "exhausted" | undefined {
  const remaining = available(usage);
  if (!finite(remaining.value)) return undefined;
  if (remaining.value <= 0) return "exhausted";
  if (remaining.label === "balance") return isLowBalance(remaining.value) ? "lowBalance" : undefined;
  const low = allowances(usage).some((item) => finite(item.remaining) && item.remaining / item.limit <= 0.1);
  return low ? "lowQuota" : undefined;
}

export function authorizationInvalid(profile: Profile, usage?: Usage, now = Date.now()) {
  return usage?.isValid === false || usage?.status === "expired" || usage?.status === "disabled" ||
    Date.parse(profile.expires_at) <= now || Date.parse(usage?.expires_at ?? "") <= now;
}

export function hasGroupSummary(profile: Profile) {
  if (profile.group_names?.some((name) => name.trim())) return false;
  return (profile.group_ids?.length ?? 0) > 1 || /^多分组\s*[（(]\s*\d+\s*[)）]$|^multi(?:ple)?[\s-]*groups?\b/i.test(profile.group_name);
}

export function isAuthorizationFailure(error: unknown) {
  return /VandUnauthorized\b|VandNotLoggedIn\b|\bHTTP\s+401\b/i.test(String(error));
}

export function usageTrend(usage?: Usage, days = 7) {
  if (!Array.isArray(usage?.daily_usage)) return undefined;
  return usage.daily_usage.filter((point) => {
    if (typeof point?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(point.date)) return false;
    const date = new Date(`${point.date}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === point.date;
  }).sort((left, right) => left.date.localeCompare(right.date)).slice(-days);
}

export function weeklyUsage(points?: DailyUsagePoint[]): UsageSummary | undefined {
  if (!points) return undefined;
  const summary: UsageSummary = {};
  for (const field of ["actual_cost", "requests", "total_tokens"] as const) {
    if (points.every((point) => finite(point[field]))) {
      summary[field] = points.reduce((sum, point) => sum + point[field]!, 0);
    }
  }
  return summary;
}
