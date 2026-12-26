import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, ChevronRight, CircleAlert, ExternalLink, LoaderCircle, LogOut, RefreshCw, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useChatStore } from "@/features/chat/store";
import { openExternal } from "@/lib/platform";
import { APP_VERSION } from "@/version/app-version";
import {
  allowances, authorizationInvalid, available, balanceWarning, finite, hasGroupSummary, isAuthorizationFailure,
  money, usageTrend, weeklyUsage, type Profile, type Usage,
} from "./billing";

import { CopyResult, DailyBudget, diagnosisReport, readBudget, usageTable } from "./UsageTools";

type Diagnosis = { site: boolean; gateway: boolean; authorized: boolean | null };
type AuthAction = "idle" | "logout" | "revoking" | "login" | "cancelling";
const publicSite = "https://vand.app";

function hasRunningTasks() {
  return Object.values(useChatStore.getState().bySession).some((session) => session.streaming || !!session.queue?.length);
}

export function AccountCenter({ profile, onProfileChange }: {
  profile: Profile;
  onProfileChange: (profile: Profile | null) => void;
}) {
  const { t, i18n } = useTranslation("vand");
  const titleId = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const mounted = useRef(true);
  const revision = useRef(0);
  const usageRequest = useRef<number | null>(null);
  const diagnosing = useRef(false);
  const action = useRef<AuthAction>("idle");
  const [usage, setUsage] = useState<Usage>();
  const [budget, setBudget] = useState(readBudget);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number>();
  const [invalid, setInvalid] = useState(() => authorizationInvalid(profile));
  const [confirm, setConfirm] = useState(false);
  const [reauthConfirm, setReauthConfirm] = useState(false);
  const [authAction, setAuthAction] = useState<AuthAction>("idle");
  const [authError, setAuthError] = useState("");
  const [diagnosis, setDiagnosis] = useState<Diagnosis>();
  const [diagnosisBusy, setDiagnosisBusy] = useState(false);
  const [diagnosisFailed, setDiagnosisFailed] = useState(false);
  const streaming = useChatStore((state) => Object.values(state.bySession).some((session) => session.streaming || !!session.queue?.length));
  const wasStreaming = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++revision.current;
      usageRequest.current = null;
      if (action.current === "login") void invoke("vand_cancel_login").catch(() => {});
    };
  }, []);

  const refresh = useCallback(async () => {
    if (usageRequest.current !== null || action.current !== "idle") return;
    const turn = revision.current;
    usageRequest.current = turn;
    setBusy(true);
    try {
      const data = await invoke<Usage | null>("vand_usage");
      if (!mounted.current || turn !== revision.current) return;
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid usage response");
      setUsage(data);
      setStale(false);
      setInvalid(authorizationInvalid(profile, data));
      setUpdatedAt(Date.now());
    } catch (error) {
      if (!mounted.current || turn !== revision.current) return;
      if (isAuthorizationFailure(error)) {
        setInvalid(true);
        setUsage(undefined);
      } else {
        setStale(true);
      }
    } finally {
      if (usageRequest.current === turn) usageRequest.current = null;
      if (mounted.current && turn === revision.current) setBusy(false);
    }
  }, [profile]);

  useEffect(() => {
    if (streaming) {
      wasStreaming.current = true;
      setConfirm(false);
      setReauthConfirm(false);
      return;
    }
    const timer = window.setTimeout(() => void refresh(), wasStreaming.current ? 1500 : 0);
    wasStreaming.current = false;
    return () => window.clearTimeout(timer);
  }, [refresh, streaming]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    setInvalid(authorizationInvalid(profile));
    const checkExpiry = () => {
      const remaining = Date.parse(profile.expires_at) - Date.now();
      if (remaining <= 0) setInvalid(true);
      if (remaining > 0) timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    };
    checkExpiry();
    return () => clearTimeout(timer);
  }, [profile]);

  const changeAction = (next: AuthAction) => {
    action.current = next;
    setAuthAction(next);
  };

  const reauthorize = async () => {
    if (!reauthConfirm || action.current !== "idle" || hasRunningTasks()) return;
    const turn = ++revision.current;
    usageRequest.current = null;
    setBusy(false);
    setConfirm(false);
    setAuthError("");
    setDiagnosis(undefined);
    changeAction("revoking");
    let failureMessage = "revocationFailed";
    try {
      const revoked = await invoke<boolean | undefined>("vand_logout");
      if (!mounted.current || turn !== revision.current) return;
      if (revoked === false) {
        setReauthConfirm(false);
        return;
      }
      setInvalid(true);
      setUsage(undefined);
      if (hasRunningTasks()) {
        setAuthError("active");
        return;
      }
      changeAction("login");
      failureMessage = "reauthorizeFailed";
      const next = await invoke<Profile | null>("vand_login");
      if (!mounted.current || turn !== revision.current) return;
      if (!next) throw new Error("Empty profile");
      setStale(false);
      setUpdatedAt(undefined);
      onProfileChange(next);
      window.location.reload();
    } catch {
      if (mounted.current && turn === revision.current) {
        setAuthError(failureMessage);
      }
    } finally {
      if (mounted.current && turn === revision.current) changeAction("idle");
    }
  };

  const cancelAuthorization = async () => {
    if (action.current !== "login") return;
    ++revision.current;
    changeAction("cancelling");
    try {
      await invoke("vand_cancel_login");
      const activeProfile = await invoke<Profile | null>("vand_profile");
      if (mounted.current && activeProfile) {
        onProfileChange(activeProfile);
        window.location.reload();
      }
    } catch {
      if (mounted.current) setAuthError("cancelFailed");
    } finally {
      if (mounted.current) changeAction("idle");
    }
  };

  const close = async () => {
    if (action.current === "login") await cancelAuthorization();
    if (action.current === "idle") modal.current?.close();
  };

  const logout = async () => {
    if (hasRunningTasks() || action.current !== "idle") return;
    if (!confirm) {
      setConfirm(true);
      setAuthError("");
      return;
    }
    ++revision.current;
    usageRequest.current = null;
    setBusy(false);
    changeAction("logout");
    try {
      const revoked = await invoke<boolean | undefined>("vand_logout");
      if (!mounted.current) return;
      if (revoked === false) {
        setConfirm(false);
        return;
      }
      onProfileChange(null);
    } catch {
      if (mounted.current) {
        setAuthError("revocationFailed");
        setConfirm(false);
      }
    } finally {
      if (mounted.current) changeAction("idle");
    }
  };

  const diagnose = async () => {
    if (diagnosing.current || action.current !== "idle") return;
    diagnosing.current = true;
    const turn = revision.current;
    setDiagnosisBusy(true);
    setDiagnosisFailed(false);
    setDiagnosis(undefined);
    try {
      const result = await invoke<Diagnosis>("vand_diagnose");
      if (!mounted.current || turn !== revision.current) return;
      if (!result || typeof result.site !== "boolean" || typeof result.gateway !== "boolean" ||
          (result.authorized !== null && typeof result.authorized !== "boolean")) throw new Error("Invalid diagnosis response");
      setDiagnosis(result);
      if (result.authorized === false) setInvalid(true);
    } catch {
      if (mounted.current && turn === revision.current) setDiagnosisFailed(true);
    } finally {
      diagnosing.current = false;
      if (mounted.current) setDiagnosisBusy(false);
    }
  };

  const remaining = available(usage);
  const summaryOnly = hasGroupSummary(profile);
  const warning = !stale && !invalid ? balanceWarning(usage) : undefined;
  const authBusy = authAction !== "idle";
  const groups = profile.group_names?.filter((name) => name.trim()) ?? [];
  const expiry = Date.parse(profile.expires_at);
  const expiryLabel = Number.isFinite(expiry) ? new Date(expiry).toLocaleDateString(i18n.language) : "—";
  const today = !stale && !invalid ? usage?.usage?.today?.actual_cost : undefined;
  const budgetReached = budget !== null && finite(today) && today >= budget;
  const status = invalid ? t("invalidShort") : warning ? t(warning) : budgetReached ? t("overBudget") : `${profile.group_name} · ${money(remaining.value)}`;

  const requestReauthorization = () => {
    if (hasRunningTasks() || action.current !== "idle") return;
    setConfirm(false);
    setAuthError("");
    setReauthConfirm(true);
  };

  return <>
    <button type="button" className="vc-account" aria-haspopup="dialog" onClick={() => {
      if (!modal.current?.open) modal.current?.showModal();
      void refresh();
    }}>
      <img src="/app-icon.png" alt="" />
      <span className="vc-account-copy"><b>{profile.email}</b><small>{stale && !invalid ? t("stale") : status}</small></span>
      {(warning || invalid || budgetReached) && <CircleAlert className="vc-account-warning" size={14} aria-label={status}/>}
      <ChevronRight size={14}/>
    </button>
    {createPortal(<dialog ref={modal} className="vc-dialog" aria-labelledby={titleId}
      onClose={() => { setConfirm(false); setReauthConfirm(false); }} onCancel={(event) => { event.preventDefault(); void close(); }}>
      <header className="vc-dialog-header">
        <h2 id={titleId}>{t("account")}</h2>
        <button type="button" className="vc-icon-button" aria-label={t("close")}
          disabled={authBusy && authAction !== "login"} onClick={() => void close()}><X size={18}/></button>
      </header>

      <section className="vc-identity">
        <img src="/app-icon.png" alt="" />
        <div><b>{profile.email}</b><p>{t("expires")} · {expiryLabel}</p></div>
        <button type="button" className="vc-icon-button" disabled={busy || authBusy} aria-label={t("refresh")}
          title={t("refresh")} onClick={() => void refresh()}><RefreshCw className={busy ? "animate-spin" : ""} size={15}/></button>
      </section>
      <section className="vc-group-section" aria-label={t("groups")}>
        <div className="vc-section-heading"><span className="vc-section-label">{t("groups")}</span>
          {!invalid && !summaryOnly && !reauthConfirm && <button className="vc-change" type="button"
            disabled={streaming || authBusy} onClick={requestReauthorization}>{t("changeGroups")}</button>}</div>
        <div className="vc-group-list">{(groups.length ? groups : [profile.group_name]).map((name, index) =>
          <span className="vc-group" key={`${name}-${index}`}>{name}</span>)}</div>
        {summaryOnly && <div className="vc-group-upgrade"><p>{t("groupSummaryOnly")}</p>
          <button type="button" disabled={streaming || authBusy} onClick={requestReauthorization}>{t("reauthorize")}<ArrowRight size={14}/></button>
        </div>}
      </section>

      {(invalid || reauthConfirm || authBusy || authError) && <section className="vc-authorization" aria-live="polite">
        <p><CircleAlert size={16}/>{t(authAction === "login" ? "pending" : invalid ? "invalid" : "authorization")}</p>
        {reauthConfirm && authAction === "idle" && <p className="vc-muted">{t("reauthorizeNotice")}</p>}
        {authAction === "login" && <p className="vc-muted">{t("wait")}</p>}
        {authError && <p role="alert">{t(authError)}</p>}
        <div className="vc-authorization-actions">
          {(invalid || reauthConfirm) && authAction === "idle" && <button type="button" disabled={streaming}
            onClick={() => reauthConfirm ? void reauthorize() : requestReauthorization()}>
            {t(reauthConfirm ? "confirmReauthorize" : "reauthorize")}<ArrowRight size={14}/></button>}
          {reauthConfirm && authAction === "idle" && <button type="button" onClick={() => setReauthConfirm(false)}>{t("cancelAction")}</button>}
          {authAction === "login" && <button type="button" onClick={() => void cancelAuthorization()}>{t("cancel")}</button>}
          {authBusy && <span role="status"><LoaderCircle size={14} className="animate-spin"/>{t(authAction === "login" ? "pending" : "working")}</span>}
        </div>
        {(invalid || reauthConfirm) && streaming && <small>{t("active")}</small>}
      </section>}

      <section className={`vc-balance${warning ? " is-low" : ""}`} aria-busy={busy}>
        <div><span className="vc-section-label">{t(remaining.label)}</span><strong>{money(remaining.value)}</strong></div>
        <button type="button" className="vc-credit-button" onClick={() => openExternal(publicSite + "/purchase")}>{t("purchase")}<ArrowRight size={14}/></button>
        {warning && <p className="vc-balance-warning" role="status"><CircleAlert size={14}/>{t(warning)} · {t(remaining.label)} {money(remaining.value)}</p>}
      </section>

      {allowances(usage).length > 0 && <div className="vc-allowances">{allowances(usage).map((item, index) =>
        <div className="vc-allowance" key={`${item.label}-${index}`}>
          <div><span>{t(item.label)}</span><span>{money(item.remaining)} / {money(item.limit)}</span></div>
          {finite(item.remaining) && <progress value={Math.max(0, Math.min(item.limit, item.remaining))} max={item.limit} aria-label={t(item.label)}/>}
          {item.resetAt && Number.isFinite(Date.parse(item.resetAt)) && <small>{t("resetsAt", { date: new Date(item.resetAt).toLocaleString(i18n.language) })}</small>}
        </div>)}</div>}
      {usage?.subscription?.expires_at && Number.isFinite(Date.parse(usage.subscription.expires_at)) &&
        <p className="vc-plan-expiry">{t("planExpires", { date: new Date(usage.subscription.expires_at).toLocaleDateString(i18n.language) })}</p>}

      {stale && <div className="vc-message" role="status"><span>{t("stale")}{updatedAt && ` · ${t("lastUpdated", { time: new Date(updatedAt).toLocaleTimeString(i18n.language) })}`}</span>
        <button type="button" disabled={busy || authBusy} onClick={() => void refresh()}>{t("retry")}</button></div>}
      <UsageStatistics usage={usage} busy={busy} stale={stale || invalid} />
      <DailyBudget spent={today} budget={budget} setBudget={setBudget}/>

      <section className="vc-diagnosis-section" aria-busy={diagnosisBusy}>
        <div className="vc-section-heading"><h3>{t("connection")}</h3>
          <button type="button" disabled={diagnosisBusy || authBusy} onClick={() => void diagnose()}>
            {diagnosisBusy && <LoaderCircle size={13} className="animate-spin"/>}{t(diagnosisBusy ? "diagnosing" : "diagnose")}</button>
        </div>
        {diagnosis && <div className="vc-diagnosis-list" role="status">
          <DiagnosisRow label={t("site")} value={diagnosis.site}/>
          <DiagnosisRow label={t("gateway")} value={diagnosis.gateway}/>
          <DiagnosisRow label={t("authorization")} value={diagnosis.authorized}/>
          <CopyResult value={diagnosisReport(diagnosis)} label={t("copyDiagnosis")}/>
        </div>}
        {diagnosisFailed && <p className="vc-muted" role="alert">{t("diagnoseUnavailable")}</p>}
      </section>

      <nav className="vc-links" aria-label={t("accountLinks")}>
        {[["details", "/usage"], ["devices", "/keys"], ["home", ""]].map(([key, path]) =>
          <button type="button" key={key} onClick={() => openExternal(publicSite + path)}>{t(key)}<ExternalLink size={12}/></button>)}
      </nav>
      <footer className="vc-signout">
        <div><button type="button" disabled={streaming || authBusy} onClick={() => void logout()}>
          <LogOut size={14}/>{t(confirm ? "confirmLogout" : "logout")}</button>
          {confirm && <button type="button" className="vc-cancel-logout" disabled={authBusy} onClick={() => setConfirm(false)}>{t("cancelAction")}</button>}
          <small>v{APP_VERSION}</small></div>
        {(streaming || confirm) && <p>{t(streaming ? "active" : "confirm")}</p>}
      </footer>
    </dialog>, document.body)}
  </>;
}

function DiagnosisRow({ label, value }: { label: string; value: boolean | null }) {
  const { t } = useTranslation("vand");
  return <div className="vc-diagnosis-row"><span>{label}</span>
    <span className={`vc-diagnosis-state ${value === true ? "is-online" : value === false ? "is-offline" : "is-unknown"}`}>
      <i aria-hidden="true"/>{t(value === true ? "connected" : value === false ? "disconnected" : "unknown")}</span></div>;
}

function UsageStatistics({ usage, busy, stale }: { usage?: Usage; busy: boolean; stale: boolean }) {
  const [selectedDate, selectDate] = useState<string>();
  const { t, i18n } = useTranslation("vand");
  const [period, setPeriod] = useState<"today" | "week" | "total">("today");
  const trend = usageTrend(usage);
  const selected = trend?.find((point) => point.date === selectedDate);
  const summary = selected ?? (period === "week" ? weeklyUsage(trend) : usage?.usage?.[period]);
  const maxCost = Math.max(0, ...(trend ?? []).map((point) => finite(point.actual_cost) ? point.actual_cost : 0));
  const count = (value?: number | null) => finite(value) ? value.toLocaleString(i18n.language) : "—";
  const dateLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(i18n.language, { month: "numeric", day: "numeric" });

  return <section className="vc-usage-section" aria-busy={busy}>
    <div className="vc-section-heading"><h3>{selected ? dateLabel(selected.date) : t("usage")}</h3>
      <div className="vc-periods" role="group" aria-label={t("usagePeriod")}>
        {(["today", "week", "total"] as const).map((value) => <button type="button" key={value}
          aria-pressed={!selected && period === value} onClick={() => { selectDate(undefined); setPeriod(value); }}>{t(value)}</button>)}
      </div>
    </div>
    <dl className="vc-usage-grid">
      <div><dt>{t("cost")}</dt><dd>{money(summary?.actual_cost)}</dd></div>
      <div><dt>{t("requests")}</dt><dd>{count(summary?.requests)}</dd></div>
      <div><dt>{t("tokens")}</dt><dd>{count(summary?.total_tokens)}</dd></div>
    </dl>
    <figure className="vc-trend-figure">
      <figcaption className="vc-section-heading">{t("usageTrendLabel")}
        {!stale && !!trend?.length && <CopyResult value={usageTable(trend)} label={t("copyUsage")}/>}
      </figcaption>
      {trend && trend.length > 0 ? <>
        <div className="vc-trend">{trend.map((point) =>
          <button type="button" className="vc-trend-day" key={point.date} aria-pressed={selected?.date === point.date}
            onClick={() => selectDate(selected?.date === point.date ? undefined : point.date)} title={t("dayUsage", {
            date: dateLabel(point.date), cost: money(point.actual_cost), requests: count(point.requests), tokens: count(point.total_tokens),
          })}>
            <span className="vc-trend-track"><span style={{ height: `${maxCost > 0 && finite(point.actual_cost) ? Math.max(0, point.actual_cost) / maxCost * 100 : 0}%` }}/></span>
            <small>{dateLabel(point.date)}</small>
          </button>)}</div>
        <table className="vc-sr-only"><caption>{t("usageTrendLabel")}</caption>
          <thead><tr><th>{t("date")}</th><th>{t("cost")}</th><th>{t("requests")}</th><th>{t("tokens")}</th></tr></thead>
          <tbody>{trend.map((point) => <tr key={point.date}><td>{point.date}</td><td>{money(point.actual_cost)}</td><td>{count(point.requests)}</td><td>{count(point.total_tokens)}</td></tr>)}</tbody>
        </table>
      </> : <div className="vc-trend-empty">{t(busy && !usage ? "loadingUsage" : trend ? "noUsage" : "usageUnavailable")}</div>}
    </figure>
    <p className="vc-usage-scope">{t("usageScope")}</p>
  </section>;
}
