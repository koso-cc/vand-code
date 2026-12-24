import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "lucide-react";
import { readStoredJson } from "@/lib/storage";
import { APP_VERSION } from "@/version/app-version";
import { finite, money, type DailyUsagePoint } from "./billing";

export const budgetKey = "vand.localDailyBudget.usd.v1";

export function readBudget() {
  return readStoredJson(budgetKey, (v) => finite(v) && parseBudget(String(v)) === v ? v : null);
}

export function parseBudget(raw: string) {
  const text = raw.trim();
  if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  return value > 0 && value <= 1000000 ? value : null;
}

export function DailyBudget({ spent, budget, setBudget }: {
  spent?: number | null;
  budget: number | null;
  setBudget: (amount: number | null) => void;
}) {
  const { t } = useTranslation("vand");
  const [editing, edit] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const exceeded = budget !== null && finite(spent) && spent >= budget;

  function save(amount: number | null) {
    try {
      if (amount === null) localStorage.removeItem(budgetKey);
      else localStorage.setItem(budgetKey, String(amount));
    } catch {
      setError("cannotSaveBudget");
      return;
    }
    setBudget(amount);
    edit(false);
  }

  return <div className="vc-budget">
    <div className="vc-section-heading">
      <span>{t("dailyBudget")}</span>
      {!editing && <button type="button" onClick={() => {
        setError(""); setDraft(budget?.toString() ?? ""); edit(true);
      }}>{budget === null ? t("setBudget") : t("editBudget")}</button>}
    </div>
    {editing ? <form onSubmit={(e) => {
      e.preventDefault();
      const amount = parseBudget(draft);
      if (!amount) return setError("invalidBudget");
      save(amount);
    }}>
      <label>$<input aria-label={t("dailyBudget")} inputMode="decimal" placeholder="10.00"
        value={draft} maxLength={12} onChange={(e) => { setError(""); setDraft(e.target.value); }}/></label>
      <button type="submit">{t("saveBudget")}</button>
      <button type="button" onClick={() => edit(false)}>{t("cancelAction")}</button>
      {budget !== null && <button type="button" onClick={() => save(null)}>{t("disableBudget")}</button>}
      {error && <small role="alert">{t(error)}</small>}
    </form> : budget !== null && <div className={exceeded ? "is-over" : undefined}>
      <div role="status">{t(exceeded ? "overBudget" : "budgetSpent")} · {money(spent)} / {money(budget)}</div>
      {finite(spent) && <progress aria-label={t("dailyBudget")} max={budget} value={Math.max(0, Math.min(spent, budget))}/>}
    </div>}
    {(editing || budget !== null) && <small>{t("budgetNotice")}</small>}
  </div>;
}

// Export a small, spreadsheet-friendly list of known scalar fields only.
export function usageTable(points: DailyUsagePoint[]) {
  const numeric = (value?: number | null) => finite(value) ? String(value) : "";
  const rows = points.filter(p => /^\d{4}-\d\d-\d\d$/.test(p.date)).map(p =>
    [p.date, numeric(p.actual_cost), numeric(p.requests), numeric(p.total_tokens)].join("\t"));
  return ["Date\tUSD\tRequests\tTokens", ...rows].join("\n");
}

export function diagnosisReport(result: { site: boolean; gateway: boolean; authorized: boolean | null }) {
  const check = (ok: boolean | null) => ok === true ? "OK" : ok === false ? "Failed" : "Unknown";
  return [`V& Code ${APP_VERSION} · Windows x64`, "Site: " + check(result.site),
    "Gateway: " + check(result.gateway), "Device authorization: " + check(result.authorized)].join("\n");
}

export function CopyResult({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation("vand");
  const [state, setState] = useState<"idle" | "copied" | "copyFailed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2200);
    return () => window.clearTimeout(timer);
  }, [state]);
  return <button type="button" className="vc-copy" onClick={async () => {
    try { await navigator.clipboard.writeText(value); setState("copied"); }
    catch { setState("copyFailed"); }
  }}>
    {state === "copied" ? <Check size={12}/> : <Copy size={12}/>}
    <span aria-live="polite">{state === "idle" ? label : t(state)}</span>
  </button>;
}
