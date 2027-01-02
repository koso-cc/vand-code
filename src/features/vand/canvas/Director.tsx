import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Clapperboard } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import i18n from "@/lib/i18n";
import type { Profile } from "../billing";
import { MAX_BLUEPRINT_BRIEF_LENGTH } from "./blueprints-core";
import type { BlueprintLanguage } from "./blueprints.copy";
import {
  buildDirectorBoard, DIRECTOR_LIMITS, directorGroups, directorOffers, directorPrice,
  isDirectorText, MAX_DIRECTOR_SHOTS, parseDirectorDraft,
  type DirectorDraft, type DirectorOffer, type DirectorShot,
} from "./director-core";
import { directorCopy } from "./director-copy";
import type { Board, Studio } from "./studio";
import "./copy";
import "./director-panel.css";

for (const [language, copy] of Object.entries(directorCopy)) {
  i18n.addResourceBundle(language, "vandDirector", copy, true, true);
}

const requestErrors = {
  director_unauthorized: "unauthorized",
  director_busy: "busy",
  director_invalid_request: "invalid",
  director_invalid_draft: "invalidDraft",
} as const;
type Notice = typeof requestErrors[keyof typeof requestErrors] | "cancelled" | "failed";
type Catalog = { status: "loading" | "failed" } | { status: "loaded"; offers: DirectorOffer[] };

export function Director({ active, brief, onBriefChange, profile, language, onApply, close, studio }: {
  active: boolean;
  brief: string;
  onBriefChange: (brief: string) => void;
  profile: Profile;
  language: BlueprintLanguage;
  onApply: (board: Board) => void;
  close: () => void;
  studio: Studio;
}) {
  const { t } = useTranslation("vandDirector");
  const [shotCount, setShotCount] = useState(3);
  const [group, setGroup] = useState(0);
  const [model, setModel] = useState("");
  const [catalog, setCatalog] = useState<Catalog>({ status: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [draft, setDraft] = useState<DirectorDraft>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const requesting = useRef(false);
  const mounted = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;
  const storageError = useStore(studio.state, state => state.error);
  const saving = useStore(studio.state, state => state.saving);
  const canAuthorize = directorGroups(profile).length > 0;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!active || !canAuthorize) return;
    let current = true;
    setCatalog({ status: "loading" });
    void Promise.all([invoke<unknown>("vand_models"), invoke<unknown>("vand_plaza")])
      .then(([models, plaza]) => {
        if (current) setCatalog({ status: "loaded", offers: directorOffers(profile, models, plaza) });
      })
      .catch(() => { if (current) setCatalog({ status: "failed" }); });
    return () => { current = false; };
  }, [active, profile, refresh, canAuthorize]);

  useEffect(() => {
    if (catalog.status !== "loaded" || !catalog.offers.length) return;
    const nextGroup = catalog.offers.some(item => item.group === group) ? group : catalog.offers[0].group;
    if (nextGroup !== group) setGroup(nextGroup);
    const inGroup = catalog.offers.filter(item => item.group === nextGroup);
    if (!inGroup.some(item => item.model === model)) setModel(inGroup[0]?.model ?? "");
  }, [catalog]);

  const offers = canAuthorize && catalog.status === "loaded" ? catalog.offers : [];
  const groups = [...new Map(offers.map(offer => [offer.group, offer.groupName]))];
  const models = offers.filter(offer => offer.group === group);
  const offer = models.find(offer => offer.model === model);
  const price = offer && directorPrice(offer);
  const canRequest = !!offer && !storageError && isDirectorText(brief, MAX_BLUEPRINT_BRIEF_LENGTH);
  const reviewed = draft && parseDirectorDraft(draft);

  async function requestDraft() {
    if (!active || !offer || !canRequest || requesting.current || !directorGroups(profile).some(item => item.id === offer.group)) return;
    requesting.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const request = { brief: brief.trim(), group: offer.group, model: offer.model, shotCount, locale: language };
      const send = () => invoke<unknown>("vand_director_plan", { email: profile.email, request });
      const response = await studio.runDirector(request, () => mounted.current && activeRef.current, send);
      if (!mounted.current) return;
      if (response === undefined) return;
      if (response === null) {
        setNotice("cancelled");
        return;
      }
      const nextDraft = parseDirectorDraft(response, shotCount);
      if (nextDraft) setDraft(nextDraft);
      else setNotice("invalidDraft");
    } catch (error) {
      if (!mounted.current) return;
      setNotice(typeof error === "string" && Object.hasOwn(requestErrors, error)
        ? requestErrors[error as keyof typeof requestErrors] : "failed");
    } finally {
      requesting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function editShot(index: number, field: keyof DirectorShot, value: string) {
    setDraft(current => current && {
      ...current, shots: current.shots.map((shot, row) => row === index ? { ...shot, [field]: value } : shot),
    });
  }

  return <div className="vd-director">
    <p>{t("description")}</p>
    <div className="vb-workspace">
      <section className="vb-config" aria-label={t("title")}>
        <label>{t("brief")}<textarea rows={5} value={brief} maxLength={MAX_BLUEPRINT_BRIEF_LENGTH}
          placeholder={t("example")} disabled={busy} onChange={event => onBriefChange(event.target.value)}/></label>
        <label>{t("shots")}<select value={shotCount} disabled={busy}
          onChange={event => setShotCount(Number(event.target.value))}>
          {Array.from({ length: MAX_DIRECTOR_SHOTS }, (_, index) => index + 1).map(count =>
            <option key={count} value={count}>{count}</option>)}
        </select></label>
        <label>{t("group")}<select value={groups.some(([id]) => id === group) ? group : 0}
          disabled={busy || !groups.length} onChange={event => {
            setGroup(Number(event.target.value));
            setModel("");
          }}>
          <option value={0}>{t("chooseGroup")}</option>
          {groups.map(([id, name]) => <option value={id} key={id}>{name} · #{id}</option>)}
        </select></label>
        <label>{t("model")}<select value={offer?.model ?? ""} disabled={busy || !models.length}
          onChange={event => setModel(event.target.value)}>
          <option value="">{t("chooseModel")}</option>
          {models.map(choice => <option key={choice.model} value={choice.model}>{choice.model}</option>)}
        </select></label>
        {!canAuthorize ? <p role="status">{t("unauthorized")}</p> : <>
          {catalog.status === "loading" && <p role="status">{t("load")}</p>}
          {catalog.status === "loaded" && !offers.length && <p role="status">{t("noModels")}</p>}
          {catalog.status === "failed" && <div className="vd-reload">
            <p role="alert">{t("loadError")}</p>
            <button type="button" onClick={() => setRefresh(value => value + 1)}>{t("reload")}</button>
          </div>}
        </>}
        {offer && <p className="vd-note">{price?.perRequest ? t("requestRate", { price: price.perRequest }) :
          price?.input && price.output ? t("tokenRate", { input: price.input, output: price.output }) :
            t("unavailableRate")}</p>}
        <p className="vd-note">{t("fee")}</p>
        {storageError && <div className="vd-reload" role="alert"><p>{t("saveError", { ns: "vandCanvas" })}</p>
          <button type="button" disabled={saving} onClick={() => void studio.retrySave()}>{t("retrySave", { ns: "vandCanvas" })}</button>
        </div>}
        <button type="button" className="va-primary vd-request" disabled={!canRequest || busy}
          onClick={() => void requestDraft()}>
          <Clapperboard size={16} aria-hidden/>{t(draft ? "requestAgain" : "request")}
        </button>
        {busy && <p role="status">{t("pending")}</p>}
        {notice && <p role={notice === "cancelled" ? "status" : "alert"}>{t(notice)}</p>}
      </section>

      <section className="vb-preview vd-review" aria-label={t("review")}>
        <div className="vb-preview-head"><strong>{t("review")}</strong></div>
        {!draft ? <div className="vb-preview-empty"><p>{t("empty")}</p></div> : <div className="vb-graph">
          <label>{t("boardTitle")}<input value={draft.title} maxLength={DIRECTOR_LIMITS.title} disabled={busy}
            onChange={event => setDraft({ ...draft, title: event.target.value })}/></label>
          {draft.shots.map((shot, index) => <fieldset key={index} className="vb-preview-row vd-shot" disabled={busy}>
            <legend>{t("shotHeading", { number: index + 1 })}</legend>
            <label>{t("shotTitle")}<input value={shot.title} maxLength={DIRECTOR_LIMITS.shotTitle}
              onChange={event => editShot(index, "title", event.target.value)}/></label>
            <label>{t("imagePrompt")}<textarea rows={3} value={shot.imagePrompt} maxLength={DIRECTOR_LIMITS.imagePrompt}
              onChange={event => editShot(index, "imagePrompt", event.target.value)}/></label>
            <label>{t("videoPrompt")}<textarea rows={2} value={shot.videoPrompt} maxLength={DIRECTOR_LIMITS.videoPrompt}
              onChange={event => editShot(index, "videoPrompt", event.target.value)}/></label>
          </fieldset>)}
          <p className="vd-note">{t("reviewHint")}</p>
        </div>}
      </section>
    </div>
    <footer className="vb-footer">
      <p>{t("applyHint")}</p>
      <div className="vb-buttons">
        <button type="button" onClick={close}>{t("close")}</button>
        <button type="button" className="va-primary" disabled={!reviewed || busy}
          onClick={() => { if (active && reviewed && !requesting.current) onApply(buildDirectorBoard(reviewed)); }}>
          {t("apply")}
        </button>
      </div>
    </footer>
  </div>;
}
