import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { openExternal } from "@/lib/platform";
import { finite, money, type Usage } from "../billing";
import { CopyResult, parseBudget, usageTable } from "../UsageTools";
import { budgetReached, modelSpending, spendingTotal, writeBudget, type BudgetPeriod, type Budgets, type monthSpend, type recentSpend } from "./spending-data";
import "./spending.copy";
import "./spending.css";

type SpendingManagerProps = {
  account: string;
  usage?: Usage;
  trend: ReturnType<typeof recentSpend>;
  month: ReturnType<typeof monthSpend>;
  busy: boolean;
  stale: boolean;
  blocked?: "permission" | "authorization";
  budgets: Budgets;
  onBudgetChange: (period: BudgetPeriod, amount: number | null) => void;
};

export function SpendingManager({ account, usage, trend, month, busy, stale, blocked, budgets, onBudgetChange }: SpendingManagerProps) {
  const { t } = useTranslation(["vandSpending", "vand"]);
  const titleId = useId();

  return <section className="vc-spending vc-usage-section" aria-labelledby={titleId} aria-busy={busy}>
    <h3 className="vc-spending-title" id={titleId}>{t("title")}</h3>
    {blocked
      ? <p className="vc-spending-note" role="status">{t(blocked)}</p>
      : <>
        {stale && usage && <p className="vc-spending-note" role="status">{t("snapshot")}</p>}
        <UsageStatistics usage={usage} trend={trend} month={month} busy={busy} stale={stale}/>
        <p className="vc-spending-note">{t("costNote")}</p>
      </>}
    <h3>{t("budgets")}</h3>
    <div className="vc-spending-budget-grid">
      <BudgetCard account={account} period="daily" amount={budgets.daily}
        spent={stale || blocked ? undefined : usage?.usage?.today?.actual_cost} onChange={onBudgetChange}/>
      <BudgetCard account={account} period="monthly" amount={budgets.monthly}
        spent={stale || blocked ? undefined : month?.summary?.actual_cost} onChange={onBudgetChange}/>
    </div>
    <p className="vc-spending-note">{t(account ? "budgetNotice" : "noAccount")}</p>
    {!blocked && <SpendingByModel usage={usage} busy={busy}/>}
  </section>;
}

function UsageStatistics({ usage, trend, month, busy, stale }: Pick<SpendingManagerProps, "usage" | "trend" | "month" | "busy" | "stale">) {
  const { t, i18n } = useTranslation(["vand", "vandSpending"]);
  const [selection, setSelection] = useState<{ period: "today" | "month" | "week" | "total"; date?: string }>({ period: "today" });
  const { period, date } = selection;
  const shownTrend = period === "month" ? month.days : trend;
  const selected = shownTrend?.find((point) => point.date === date);
  const summary = selected ?? (period === "month" ? month.summary : period === "week" ? spendingTotal(trend) : usage?.usage?.[period]);
  const maxCost = Math.max(0, ...(shownTrend ?? []).map((point) => finite(point.actual_cost) ? Math.abs(point.actual_cost) : 0));
  const count = (value?: number | null) => finite(value) ? value.toLocaleString(i18n.language) : "—";
  const dateLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(i18n.language, { timeZone: "UTC", month: "numeric", day: "numeric" });
  const trendTitle = period === "month" ? t("vandSpending:monthTrend") : t("usageTrendLabel");
  const monthSummary = period === "month" && !selected;

  return <>
    <div className="vc-section-heading">
      <div className="vc-periods vc-spending-periods" role="group" aria-label={t("usagePeriod")}>
        {(["today", "month", "week", "total"] as const).map((value) => <button type="button" key={value}
          aria-pressed={period === value} onClick={() => setSelection({ period: value })}>
          {t(value === "month" ? "vandSpending:month" : value)}
        </button>)}
      </div>
      {selected && <b>{dateLabel(selected.date)}</b>}
    </div>
    <dl className="vc-usage-grid vc-spending-metrics">
      <div><dt>{t(monthSummary ? "vandSpending:monthSpent" : "cost")}</dt><dd>{money(summary?.actual_cost)}</dd></div>
      <div><dt>{t("vandSpending:standardCost")}</dt><dd>{money(summary?.cost)}</dd></div>
      <div><dt>{t("requests")}</dt><dd>{count(summary?.requests)}</dd></div>
      <div><dt>{t("tokens")}</dt><dd>{count(summary?.total_tokens)}</dd></div>
    </dl>
    {period === "today" && !selected && usage && <p className="vc-spending-note">{t("vandSpending:todayResolution")}</p>}
    {period === "month" && month.days && <p className="vc-spending-note">
      {t("vandSpending:monthScope", { month: month.month, days: month.days.length, pricedDays: month.pricedDays })}
    </p>}
    <figure className="vc-trend-figure">
      <figcaption className="vc-section-heading">{trendTitle}
        {!stale && !!shownTrend?.length && <CopyResult value={usageTable(shownTrend)} label={t("copyUsage")}/>}
      </figcaption>
      {shownTrend && shownTrend.length > 0 ? <>
        <div className={period === "month" ? "vc-trend vc-spending-month-trend" : "vc-trend"}>{shownTrend.map((point) => {
          const cost = point.actual_cost;
          const label = t("dayUsage", {
            date: dateLabel(point.date), cost: money(cost), requests: count(point.requests), tokens: count(point.total_tokens),
          });
          return <button type="button" className="vc-trend-day" key={point.date} aria-pressed={selected?.date === point.date}
            onClick={() => setSelection({ period, date: selected?.date === point.date ? undefined : point.date })}
            aria-label={label} title={label}>
            <span className={finite(cost) ? "vc-trend-track" : "vc-trend-track vc-spending-missing-track"}>
              <span className={finite(cost) && cost < 0 ? "vc-spending-credit" : undefined}
                style={{ height: `${maxCost > 0 && finite(cost) ? Math.abs(cost) / maxCost * 100 : 0}%` }}/>
            </span>
            <small>{dateLabel(point.date)}</small>
          </button>;
        })}</div>
        <table className="vc-sr-only"><caption>{trendTitle}</caption>
          <thead><tr><th>{t("date")}</th><th>{t("cost")}</th><th>{t("vandSpending:standardCost")}</th><th>{t("requests")}</th><th>{t("tokens")}</th></tr></thead>
          <tbody>{shownTrend.map((point) => <tr key={point.date}><td>{point.date}</td><td>{money(point.actual_cost)}</td><td>{money(point.cost)}</td><td>{count(point.requests)}</td><td>{count(point.total_tokens)}</td></tr>)}</tbody>
        </table>
      </> : <div className="vc-trend-empty">
        {t(busy && !usage ? "loadingUsage" : !shownTrend ? "usageUnavailable" : period === "month" ? "vandSpending:monthEmpty" : "noUsage")}
      </div>}
    </figure>
    <p className="vc-usage-scope">{t("usageScope")}</p>
  </>;
}

function SpendingByModel({ usage, busy }: { usage?: Usage; busy: boolean }) {
  const { t, i18n } = useTranslation(["vandSpending", "vand"]);
  const models = modelSpending(usage);
  const count = (value?: number | null) => finite(value) ? value.toLocaleString(i18n.language) : "—";

  return <details className="vc-spending-details">
    <summary>{t("models")}</summary>
    {models?.length ? <>
      <p className="vc-spending-note">{t("modelScope")}</p>
      <ul className="vc-spending-models">
        {models.map((row) => <li key={row.model}>
          <strong>{row.model}</strong>
          <dl className="vc-spending-model-metrics">
            <div><dt>{t("vand:cost")}</dt><dd>{money(row.actual_cost)}</dd></div>
            <div><dt>{t("standardCost")}</dt><dd>{money(row.cost)}</dd></div>
            <div><dt>{t("vand:requests")}</dt><dd>{count(row.requests)}</dd></div>
            <div><dt>{t("vand:tokens")}</dt><dd>{count(row.total_tokens)}</dd></div>
          </dl>
        </li>)}
      </ul>
    </> : <p className="vc-spending-note">{t(busy ? "vand:loadingUsage" : "modelsUnavailable")}</p>}
    <p className="vc-spending-note">{t("groupUnavailable")}</p>
    <button type="button" onClick={() => openExternal("https://vand.app/usage")}>{t("historyLink")}</button>
  </details>;
}

function BudgetCard({ account, period, amount, spent, onChange }: {
  account: string;
  period: BudgetPeriod;
  amount: number | null;
  spent?: number | null;
  onChange: SpendingManagerProps["onBudgetChange"];
}) {
  const { t } = useTranslation(["vandSpending", "vand"]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<"invalidBudget" | "cannotSaveBudget">();
  const titleId = useId();
  const daily = period === "daily";
  const title = t(daily ? "vand:dailyBudget" : "monthlyBudget");
  const exceeded = budgetReached(spent, amount);

  function save(value: number | null) {
    if (!writeBudget(account, period, value)) {
      setError("cannotSaveBudget");
      return;
    }
    onChange(period, value);
    setEditing(false);
  }

  return <section className="vc-budget" aria-labelledby={titleId}>
    <div className="vc-section-heading">
      <span id={titleId}>{title}</span>
      {!editing && <button type="button" disabled={!account}
        aria-label={t(amount === null ? "setBudget" : "editBudget", { period: title })}
        onClick={() => { setError(undefined); setDraft(amount?.toString() ?? ""); setEditing(true); }}>
        {t(amount === null ? "vand:setBudget" : "vand:editBudget")}
      </button>}
    </div>
    {!daily && <small>{t("monthBudgetBasis")}</small>}
    {editing && <form onSubmit={(event) => {
      event.preventDefault();
      const value = parseBudget(draft);
      if (value === null) setError("invalidBudget");
      else save(value);
    }}>
      <label>$<input aria-labelledby={titleId} inputMode="decimal" placeholder="10.00" value={draft} maxLength={12}
        onChange={(event) => { setError(undefined); setDraft(event.target.value); }}/></label>
      <button type="submit">{t("vand:saveBudget")}</button>
      <button type="button" onClick={() => setEditing(false)}>{t("vand:cancelAction")}</button>
      {amount !== null && <button type="button" onClick={() => save(null)}>{t("vand:disableBudget")}</button>}
      {error && <small role="alert">{t("vand:" + error)}</small>}
    </form>}
    {amount !== null && <div className={exceeded ? "is-over" : undefined}>
      <div role="status">
        {finite(spent)
          ? `${t(daily ? "vand:budgetSpent" : "monthSpent")} · ${money(spent)} / ${money(amount)}`
          : `${t("missingSpend")} · ${money(amount)}`}
        {exceeded && <strong className="vc-spending-budget-alert">{t(daily ? "vand:overBudget" : "monthAlert")}</strong>}
      </div>
      {finite(spent) && <progress aria-labelledby={titleId} max={amount} value={Math.max(0, Math.min(spent, amount))}/>}
    </div>}
  </section>;
}
