import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { Check, ChevronDown, Clock3, Cpu, FolderCheck, RefreshCw, Search, Star, X } from "lucide-react";
import { ModalShell } from "@/components/dialogs";
import { ActionFeedbackIcon, useRunningFeedback } from "@/components/base/action-feedback";
import { useVandProfile } from "./VandAccount";
import {
  buildModelOptions, emptyModelPreferences, formatModelPrice, matchesModel, modelAuthorization,
  modelPreferenceKey, modelPreferencesEvent, offerRate, paidModelPrice, parseModelCatalog,
  parseModelPlaza, readModelPreferences, resolvedModelPrices, saveModelPreferences,
  type ModelMetadata, type ModelOffer, type ModelOption, type ModelPreferences, type PlazaGroup, type PriceField,
} from "./modelPicker";
import type { ProjectDefault, ProjectRoute } from "./sessionRouting";
import "./modelPicker.copy";
import "./modelPicker.css";

export type VandModelPickerProps = {
  model: string;
  models: string[];
  groupId: number | null;
  projectDefault: ProjectDefault | string;
  routeInvalid?: boolean;
  onSelect: (model: string, groupId: number | null) => void;
  onProjectDefault: (model: string | null, groupId?: number | null) => void;
  disabled: boolean;
  onRefresh: () => void;
};

type Translate = (key: string, values?: Record<string, unknown>) => string;
type Selection = { model: string; groupId: number | null; account: string };
type ModelView = "all" | "favorites" | "recent";

function capabilityLabels(metadata: ModelMetadata | undefined, t: Translate) {
  if (!metadata) return [];
  const labels = metadata.modalities.filter((value) => ["text", "image", "audio", "video"].includes(value)).map((value) => t(value));
  if (metadata.reasoning) labels.push(t("reasoning"));
  if (metadata.tools) labels.push(t("tools"));
  if (metadata.search) labels.push(t("webSearch"));
  if (metadata.context) {
    const size = metadata.context >= 1_000_000 ? `${+(metadata.context / 1_000_000).toFixed(2)}M`
      : metadata.context >= 1000 ? `${+(metadata.context / 1000).toFixed(1)}K` : String(metadata.context);
    labels.push(t("context", { size }));
  }
  return labels;
}

function unit(offer: ModelOffer, t: Translate) {
  const mode = offer.model.pricing?.billing_mode;
  if (mode === "token") return t("tokenUnit");
  if (mode === "image") return t("imageUnit");
  if (mode === "video") return t("videoUnit");
  return t("requestUnit");
}

function ModelPrices({ offers, t }: { offers: ModelOffer[]; t: Translate }) {
  const priced = offers.filter((offer) => offer.model.pricing && offerRate(offer) !== undefined);
  if (!priced.length) return <span className="vmp-muted">{t("noPrice")}</span>;
  const tokenOffers = priced.filter((offer) => offer.model.pricing?.billing_mode === "token");
  // Different billing units get their own summary to preserve the price's meaning.
  return <div className="vmp-price-summary">
    {tokenOffers.length > 0 && <>
      <span>{t("input")} <b>{formatModelPrice(tokenOffers.flatMap((offer) =>
        resolvedModelPrices(offer.model).map((tier) => paidModelPrice(offer, tier.input_price))))}</b></span>
      <span>{t("output")} <b>{formatModelPrice(tokenOffers.flatMap((offer) =>
        resolvedModelPrices(offer.model).map((tier) => paidModelPrice(offer, tier.output_price))))}</b></span>
      <small>{t("tokenUnit")}</small>
    </>}
    {["image", "video", "per_request"].map((mode) => {
      const matching = priced.filter((offer) => offer.model.pricing?.billing_mode === mode);
      if (!matching.length) return null;
      return <span key={mode}>{formatModelPrice(matching.flatMap((offer) =>
        resolvedModelPrices(offer.model).map((tier) => paidModelPrice(offer, tier.per_request_price))))}
        <small>{unit(matching[0], t)}</small></span>;
    })}
  </div>;
}

const detailPriceFields: { field: PriceField; label: string }[] = [
  { field: "input_price", label: "input" }, { field: "output_price", label: "output" },
  { field: "cache_read_price", label: "cacheRead" }, { field: "cache_write_price", label: "cacheWrite" },
  { field: "cache_write_1h_price", label: "cache1h" }, { field: "cache_write_12h_price", label: "cache12h" },
  { field: "image_input_price", label: "imageInput" }, { field: "image_output_price", label: "imageOutput" },
];

function OfferDetails({ offer, disabled, onSelect, t }: {
  offer: ModelOffer; disabled: boolean; onSelect: () => void; t: Translate;
}) {
  const { group, model } = offer;
  const token = model.pricing?.billing_mode === "token";
  const fields = token ? detailPriceFields : [{ field: "per_request_price" as const, label: "perRequest" }];
  const tiers = resolvedModelPrices(model);
  const rate = offerRate(offer);
  return <section className="vmp-offer">
    <div className="vmp-offer-heading">
      <b>{group.name}</b>
      {rate !== undefined && <small>{t("rate", { rate })}</small>}
      <button type="button" disabled={disabled} onClick={onSelect}
        aria-label={t("useGroup", { group: group.name })}>
        {t("useGroup", { group: group.name })}
      </button>
    </div>
    {group.description && <p className="vmp-muted">{group.description}</p>}
    {tiers.length > 0 ? <>
      <small className="vmp-muted">{unit(offer, t)}</small>
      {tiers.map((tier, index) => <div className="vmp-tier" key={index}>
        {tier.label && <b>{tier.label}</b>}
        <dl>{fields.filter(({ field }) => tier[field] != null).map(({ field, label }) =>
          <div key={field}><dt>{t(label)}</dt><dd>{formatModelPrice([paidModelPrice(offer, tier[field])])}</dd></div>)}
          {token && model.image_cache_read_price !== undefined && <div>
            <dt>{t("imageCache")}</dt><dd>{formatModelPrice([paidModelPrice(offer, model.image_cache_read_price)])}</dd>
          </div>}
        </dl>
      </div>)}
    </> : <p className="vmp-muted">{t("noPrice")}</p>}
    {tiers.length > 1 && <p className="vmp-muted">{t(model.long_context_basis === "marginal" ? "tierMarginal" : "tierWhole")}</p>}
    {model.time_pricing?.periods.map((period, index) => <p className="vmp-muted" key={index}>
      {t("timeRate", { start: period.start_time, end: period.end_time, rate: period.multiplier, timezone: model.time_pricing!.timezone })}
      {model.time_pricing!.weekdays_only && ` · ${t("weekdays")}`}
    </p>)}
    {group.peak_rate_enabled && <p className="vmp-muted">{t("peak", {
      start: group.peak_start, end: group.peak_end, rate: group.peak_rate_multiplier ?? "—",
    })}</p>}
    {Object.entries(model.pricing?.reasoning_effort_multipliers ?? {}).map(([effort, multiplier]) =>
      <p key={effort} className="vmp-muted">{t("reasoningRate", { effort, rate: multiplier })}</p>)}
    {model.note && <p className="vmp-muted">{model.note}</p>}
  </section>;
}

export function VandModelPicker({ model, models, groupId, projectDefault, routeInvalid = false, onSelect, onProjectDefault, disabled, onRefresh }: VandModelPickerProps) {
  const { t } = useTranslation("vandModels");
  const profile = useVandProfile();
  const account = modelPreferenceKey(profile?.email ?? "");
  const authorization = useMemo(() => modelAuthorization(profile), [profile]);
  const allowedGroups = useMemo(() => new Set(authorization.groups.map((group) => group.id)), [authorization]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [vendor, setVendor] = useState("");
  const [view, setView] = useState<ModelView>("all");
  const [draftGroup, setDraftGroup] = useState(groupId);
  const [groups, setGroups] = useState<PlazaGroup[]>([]);
  const [plazaAccount, setPlazaAccount] = useState<string | null>(null);
  const [catalog, setCatalog] = useState(new Map<string, ModelMetadata>());
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loadErrors, setLoadErrors] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Selection | null>(null);
  const [pendingDefault, setPendingDefault] = useState<{ value: ProjectRoute | null; account: string } | null>(null);
  const [stored, setStored] = useState(() => ({ account, value: readModelPreferences(account) }));
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const searchId = useId();
  const groupSelectId = useId();
  const feedback = useRunningFeedback(loading);
  const preferences = stored.account === account ? stored.value : emptyModelPreferences;
  const invalidDefault = Boolean(projectDefault && typeof projectDefault === "object" && "invalid" in projectDefault);
  const savedDefault = typeof projectDefault === "string" ? { model: projectDefault, groupId: undefined }
    : projectDefault && "model" in projectDefault ? projectDefault : null;
  const savedModel = savedDefault?.model;
  const savedGroup = savedDefault?.groupId;

  useEffect(() => {
    const reload = () => setStored({ account, value: readModelPreferences(account) });
    const onStorage = (event: StorageEvent) => { if (event.key === account || event.key === null) reload(); };
    const onPreferences = (event: Event) => { if ((event as CustomEvent<string>).detail === account) reload(); };
    reload();
    window.addEventListener("storage", onStorage);
    window.addEventListener(modelPreferencesEvent, onPreferences);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(modelPreferencesEvent, onPreferences);
    };
  }, [account]);

  useEffect(() => {
    setDraftGroup(groupId);
  }, [groupId, account]);

  useEffect(() => {
    setPending(null);
    setPendingDefault(null);
    setNotice("");
    setError("");
  }, [account]);

  useEffect(() => {
    if (disabled) { setOpen(false); setPending(null); setPendingDefault(null); }
  }, [disabled]);

  useEffect(() => {
    if (!open || disabled || !profile) return;
    let cancelled = false;
    setLoading(true);
    setPlazaAccount(null);
    setLoadErrors([]);
    void Promise.allSettled([
      invoke<unknown>("vand_plaza").then(parseModelPlaza),
      invoke<unknown>("vand_models").then(parseModelCatalog),
      Promise.resolve().then(() => refreshRef.current()),
    ]).then(([plaza, metadata, discovery]) => {
      if (cancelled) return;
      setGroups(plaza.status === "fulfilled" ? plaza.value : []);
      setPlazaAccount(plaza.status === "fulfilled" ? account : null);
      setCatalog(metadata.status === "fulfilled" ? metadata.value : new Map());
      setLoadErrors([
        ...(plaza.status === "rejected" ? ["plazaFailed"] : []),
        ...(metadata.status === "rejected" ? ["catalogFailed"] : []),
        ...(discovery.status === "rejected" ? ["refreshFailed"] : []),
      ]);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [open, disabled, account, revision, Boolean(profile)]);

  useEffect(() => {
    if (!pending || pending.account !== account) return;
    if (model === pending.model && groupId === pending.groupId && !routeInvalid) {
      const value = readModelPreferences(account, preferences);
      const next = { ...value, recent: [model, ...value.recent.filter((id) => id !== model)].slice(0, 12) };
      saveModelPreferences(account, next);
      setStored({ account, value: next });
      const applied = t("applied", { model, group: groupName(groupId) });
      setNotice((previous) => [previous, applied].filter(Boolean).join(" · "));
      setPending(null);
      return;
    }
    const timeout = window.setTimeout(() => { setPending(null); setError("selectFailed"); }, 5000);
    return () => window.clearTimeout(timeout);
  }, [pending, model, groupId, routeInvalid, account, t]);

  useEffect(() => {
    if (!pendingDefault || pendingDefault.account !== account) return;
    if (!invalidDefault && (pendingDefault.value === null ? savedDefault === null
      : savedModel === pendingDefault.value.model && savedGroup === pendingDefault.value.groupId)) {
      setPendingDefault(null);
      const updated = t("defaultApplied");
      setNotice((previous) => [previous, updated].filter(Boolean).join(" · "));
      return;
    }
    const timeout = window.setTimeout(() => { setPendingDefault(null); setError("defaultFailed"); }, 5000);
    return () => window.clearTimeout(timeout);
  }, [pendingDefault, savedModel, savedGroup, invalidDefault, account, t]);

  const options = useMemo(() => buildModelOptions(models, catalog, plazaAccount === account ? groups : [])
    // Device discovery also covers private models absent from the public plaza.
    .filter((option) => !option.offers.length || authorization.requiresReauth ||
      option.offers.some((offer) => allowedGroups.has(offer.group.id)))
    .map((option) => ({ ...option, offers: option.offers.filter((offer) => allowedGroups.has(offer.group.id)) })),
  [models, catalog, groups, plazaAccount, account, authorization, allowedGroups]);
  const busy = disabled || pending !== null;
  const groupChanged = draftGroup !== groupId;
  const currentOption = options.find((option) => option.id === model);
  const scopedOptions = options.filter((option) => draftGroup === null || option.offers.some(({ group }) => group.id === draftGroup));
  const inView = scopedOptions.filter((option) => view === "all" || preferences[view === "favorites" ? "favorites" : "recent"].includes(option.id));
  const searched = inView.filter((option) => matchesModel(option, query, capabilityLabels(option.metadata, t).join(" ")));
  const vendors = [...new Set(searched.map((option) => option.vendor.name))].sort((a, b) => a.localeCompare(b));
  const visible = searched.filter((option) => !vendor || option.vendor.name === vendor);
  if (view === "recent") visible.sort((a, b) => preferences.recent.indexOf(a.id) - preferences.recent.indexOf(b.id));
  const activeAuthorized = groupId === null || allowedGroups.has(groupId);
  const currentCanApply = Boolean(currentOption && canSelect(currentOption, draftGroup));
  const defaultUnavailable = invalidDefault || Boolean(savedDefault && (!models.includes(savedDefault.model) ||
    savedDefault.groupId != null && (!allowedGroups.has(savedDefault.groupId) ||
      !loading && plazaAccount === account &&
      !groups.some((group) => group.id === savedDefault.groupId && group.models.some((item) => item.name === savedDefault.model)))));

  function groupName(id: number | null | undefined): string {
    if (id === undefined) return t("inheritGroup");
    if (id === null) return t("auto");
    return (plazaAccount === account ? groups.find((group) => group.id === id)?.name : undefined)
      ?? authorization.groups.find((group) => group.id === id)?.name ?? String(id);
  }

  function canSelect(option: ModelOption, group: number | null): boolean {
    return Boolean(profile) && models.includes(option.id) && (group === null ||
      allowedGroups.has(group) && option.offers.some((offer) => offer.group.id === group));
  }

  function select(option: ModelOption, group: number | null) {
    if (busy || !canSelect(option, group)) { setError("unavailable"); return; }
    setError("");
    setNotice("");
    setDraftGroup(group);
    setPending({ model: option.id, groupId: group, account });
    try { onSelect(option.id, group); }
    catch { setPending(null); setError("selectFailed"); }
  }

  function changeDefault(value: ProjectRoute | null) {
    if (disabled || pendingDefault || !profile) return;
    if (value && !options.some((option) => option.id === value.model && canSelect(option, value.groupId))) {
      setError("unavailable");
      return;
    }
    setError("");
    setNotice("");
    setPendingDefault({ value, account });
    try {
      if (value) onProjectDefault(value.model, value.groupId);
      else onProjectDefault(null);
    }
    catch { setPendingDefault(null); setError("defaultFailed"); }
  }

  function toggleFavorite(id: string) {
    const current = readModelPreferences(account, preferences);
    const favorites = preferences.favorites.includes(id) ? current.favorites.filter((item) => item !== id)
      : [...new Set([...current.favorites, id])].slice(-200);
    const value: ModelPreferences = { ...current, favorites };
    saveModelPreferences(account, value);
    setStored({ account, value });
  }

  function close() {
    setOpen(false);
    setPending(null);
    setPendingDefault(null);
  }

  const status = pending ? t("applying") : pendingDefault ? t("defaultPending") : notice;
  const activeGroupName = routeInvalid ? t("invalidGroup") : groupName(groupId);
  function show() {
    setDraftGroup(groupId);
    setQuery("");
    setVendor("");
    setView("all");
    setError("");
    setNotice("");
    setOpen(true);
  }
  return <>
    <button type="button" className="vmp-trigger" disabled={disabled}
      title={disabled ? t("disabled") : t("open", { model, group: activeGroupName })}
      aria-label={t("open", { model, group: activeGroupName })} aria-haspopup="dialog" aria-expanded={open}
      onClick={show}>
      <Cpu size={14}/><span className="vmp-trigger-model">{model || t("title")}</span>
      {groupId !== null && <span className="vmp-trigger-group" title={groupName(groupId)}>{groupName(groupId)}</span>}
      <ChevronDown size={13}/>
    </button>
    {(defaultUnavailable || !activeAuthorized || routeInvalid) && <button type="button" className="vmp-default-warning"
      disabled={disabled} onClick={show}>{t("reviewDefault")}</button>}
    {open && <ModalShell onClose={close} label={t("title")} className="vmp-modal" dialogClassName="vmp-dialog">
      <header className="vmp-header">
        <div><h2>{t("title")}</h2><p>{t("currentGroup", { group: activeGroupName })}</p></div>
        <button type="button" className="vmp-icon" disabled={loading} aria-label={t("refresh")} title={t("refresh")}
          onClick={() => setRevision((value) => value + 1)}>
          <ActionFeedbackIcon icon={RefreshCw} feedback={loadErrors.length ? "idle" : feedback} spin/>
        </button>
        <button type="button" className="vmp-icon" aria-label={t("close")} title={t("close")} onClick={close}><X size={18}/></button>
      </header>
      <div className="vmp-controls">
        <label className="vmp-search" htmlFor={searchId}><Search size={16}/>
          <input id={searchId} autoFocus type="search" value={query} placeholder={t("search")} aria-label={t("search")}
            onChange={(event) => setQuery(event.target.value)}/>
        </label>
        <div className="vmp-group-control">
          <label htmlFor={groupSelectId}>{t("group")}</label>
          <select id={groupSelectId} value={draftGroup ?? "auto"} disabled={busy || !profile}
            onChange={(event) => { setDraftGroup(event.target.value === "auto" ? null : Number(event.target.value)); setError(""); setNotice(""); }}>
            <option value="auto">{t("auto")}</option>
            <optgroup label={t("authorized")}>
              {authorization.groups.map((group) => <option key={group.id} value={group.id}>{groupName(group.id)}</option>)}
            </optgroup>
            {draftGroup !== null && !allowedGroups.has(draftGroup) &&
              <option value={draftGroup} disabled>{groupName(draftGroup)} · {t("notAuthorized")}</option>}
          </select>
          {groupChanged && <button type="button" className="vmp-apply-group" disabled={busy || !currentCanApply}
            onClick={() => currentOption && select(currentOption, draftGroup)}>{t("applyGroup")}</button>}
        </div>
        {groupChanged && <p className="vmp-group-hint">{t(currentCanApply ? "stagedGroup" : "groupNeedsModel", { group: groupName(draftGroup) })}</p>}
        <section className="vmp-project-default" aria-label={t("projectDefault")}>
          <p>{savedDefault ? t("savedDefault", { model: savedDefault.model, group: groupName(savedDefault.groupId) })
            : t(invalidDefault ? "invalidSavedDefault" : "noDefault")}</p>
          <div>
            <button type="button" disabled={disabled || pendingDefault !== null || !currentCanApply}
              onClick={() => changeDefault({ model, groupId: draftGroup })}>{t("saveCurrentDefault")}</button>
            {projectDefault !== null && <button type="button" disabled={disabled || pendingDefault !== null || !profile}
              onClick={() => changeDefault(null)}>{t("clearUnavailableDefault")}</button>}
          </div>
          <p className="vmp-muted">{t("defaultScope")}</p>
          {defaultUnavailable && <p role="alert" className="vmp-error">{t(invalidDefault ? "defaultInvalid" : "defaultUnavailable", {
            model: savedDefault?.model, group: groupName(savedDefault?.groupId ?? null),
          })}</p>}
        </section>
      </div>
      {!profile && <p role="alert" className="vmp-alert">{t("signIn")}</p>}
      {authorization.requiresReauth && <p role="alert" className="vmp-alert">{t("reauthorize")}</p>}
      {!activeAuthorized && !authorization.requiresReauth && <p role="alert" className="vmp-alert">{t("notAuthorized")}</p>}
      {routeInvalid && <p role="alert" className="vmp-alert">{t("invalidGroup")}</p>}
      {loadErrors.map((key) => <p key={key} role="alert" className="vmp-alert">{t(key)}</p>)}
      <nav className="vmp-tabs" aria-label={t("title")}>
        {(["all", "favorites", "recent"] as const).map((value) => <button key={value} type="button" aria-pressed={view === value}
          onClick={() => { setView(value); setVendor(""); }}>
          {value === "favorites" && <Star size={14}/>}{value === "recent" && <Clock3 size={14}/>}{t(value)}
        </button>)}
        <span>{t("count", { count: visible.length })}</span>
      </nav>
      <div className="vmp-content">
        <nav className="vmp-vendors" aria-label={t("manufacturers")}>
          <button type="button" aria-pressed={!vendor} onClick={() => setVendor("")}>{t("allVendors")}<small>{searched.length}</small></button>
          {vendors.map((name) => <button type="button" key={name} aria-pressed={name === vendor} onClick={() => setVendor(name)}>
            <span>{name === "other" ? t("other") : name}</span><small>{searched.filter((option) => option.vendor.name === name).length}</small>
          </button>)}
        </nav>
        <div className="vmp-models" aria-busy={loading}>
          {loading && <p role="status" className="vmp-loading">{t("loading")}</p>}
          {!visible.length && !loading && <div className="vmp-empty">
            <Cpu size={26}/><p>{t(!options.length ? "emptyModels" : query || vendor || draftGroup !== null ? "empty"
              : view === "favorites" ? "emptyFavorites" : view === "recent" ? "emptyRecent" : "empty")}</p>
            {(query || vendor || draftGroup !== null) && <button type="button" onClick={() => { setQuery(""); setVendor(""); setDraftGroup(null); }}>{t("reset")}</button>}
          </div>}
          {visible.map((option) => {
            const favorite = preferences.favorites.includes(option.id);
            const isDefaultModel = savedDefault?.model === option.id;
            const isDefault = isDefaultModel && savedDefault.groupId === draftGroup;
            const selected = option.id === model && draftGroup === groupId && !routeInvalid;
            const labels = capabilityLabels(option.metadata, t);
            const offers = option.offers.filter(({ group }) => (draftGroup === null || draftGroup === group.id) && allowedGroups.has(group.id));
            return <article className="vmp-model" key={option.id} data-model={option.id} data-selected={selected}>
              <div className="vmp-model-main">
                <button type="button" className="vmp-select" disabled={busy || !canSelect(option, draftGroup)}
                  aria-label={t("select", { model: option.id, group: groupName(draftGroup) })}
                  aria-pressed={selected} onClick={() => select(option, draftGroup)}>
                  <span className="vmp-check">{selected ? <Check size={15}/> : <Cpu size={15}/>}</span>
                  <span className="vmp-model-name"><b>{option.metadata?.name || option.id}</b>
                    {option.metadata?.name && option.metadata.name !== option.id && <small>{option.id}</small>}
                  </span>
                </button>
                <button type="button" className="vmp-icon vmp-favorite" aria-pressed={favorite}
                  aria-label={t(favorite ? "unfavorite" : "favorite", { model: option.id })} onClick={() => toggleFavorite(option.id)}>
                  <Star size={15} fill={favorite ? "currentColor" : "none"}/>
                </button>
                <button type="button" className="vmp-icon vmp-default"
                  disabled={disabled || pendingDefault !== null || !profile || !isDefault && !canSelect(option, draftGroup)}
                  aria-label={`${t(isDefault ? "clearDefault" : "setDefault")} · ${option.id} · ${groupName(draftGroup)}`}
                  title={t(isDefault ? "clearDefault" : "setDefault")}
                  aria-pressed={isDefault} onClick={() => changeDefault(isDefault ? null : { model: option.id, groupId: draftGroup })}><FolderCheck size={16}/></button>
              </div>
              <div className="vmp-model-meta"><span>{option.vendor.name === "other" ? t("other") : option.vendor.name}</span>
                {labels.map((label) => <span key={label}>{label}</span>)}
                {!labels.length && <span>{t("unknownCapabilities")}</span>}
                {isDefaultModel && <span className="vmp-default-label">{t("projectDefault")} · {groupName(savedDefault.groupId)}</span>}
              </div>
              <ModelPrices offers={offers} t={t}/>
              <details className="vmp-details"><summary>{t("details")}<ChevronDown size={12}/></summary>
                {option.metadata?.description && <p className="vmp-description">{option.metadata.description}</p>}
                {option.offers.length ? option.offers.map((offer) => <OfferDetails key={`${offer.group.id}:${offer.model.platform}`}
                  offer={offer} disabled={busy}
                  onSelect={() => select(option, offer.group.id)} t={t}/>) : <p className="vmp-muted">{t("noPrice")}</p>}
              </details>
            </article>;
          })}
        </div>
      </div>
      <footer className="vmp-footer">
        {error && <p role="alert" className="vmp-error">{t(error)}</p>}
        <p role="status" className="vmp-status">{status}</p>
        <p className="vmp-price-note">{t("priceNote")}</p>
      </footer>
    </ModalShell>}
  </>;
}
