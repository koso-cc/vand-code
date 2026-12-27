import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Clapperboard, Film, Image, LayoutTemplate, Mic, Music2, Search, Sparkles, Type, X, type LucideIcon } from "lucide-react";
import i18n from "@/lib/i18n";
import type { Profile } from "../billing";
import type { Board, Studio } from "./studio";
import { Director } from "./Director";
import { directorCopy } from "./director-copy";
import {
  blueprintCategories, blueprintTemplates, buildBlueprint,
  filterBlueprints, MAX_BLUEPRINT_BRIEF_LENGTH, MAX_BLUEPRINT_ROWS, planBlueprint,
  MAX_BLUEPRINT_VOICEOVER_LENGTH, type BlueprintTemplate,
} from "./blueprints-core";
import { blueprintCopy } from "./blueprints.copy";
import "./blueprints.css";

for (const [language, copy] of Object.entries(blueprintCopy)) {
  i18n.addResourceBundle(language, "vandBlueprints", copy.ui, true, true);
}

const templateIcons: Record<BlueprintTemplate, LucideIcon> = {
  poster: Image,
  storyboard: LayoutTemplate,
  shortVideo: Film,
  variations: Image,
  voiceover: Mic,
  music: Music2,
};
const kindIcons = { prompt: Type, image: Image, video: Film, audio: Mic, music: Music2 };

export function Blueprints({ onCreate, close, profile, studio }: {
  onCreate: (board: Board) => void;
  close: () => void;
  profile?: Profile;
  studio?: Studio;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const hintId = useId();
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const { t, i18n: translation } = useTranslation("vandBlueprints");
  const language = translation.language.startsWith("ko") ? "ko" : translation.language.startsWith("en") ? "en" : "zh";
  const copy = blueprintCopy[language];
  const [selectedMode, setMode] = useState<"smart" | "library" | "director">("smart");
  const [directorOpened, setDirectorOpened] = useState(false);
  const [selected, setSelected] = useState<BlueprintTemplate>("poster");
  const [category, setCategory] = useState<(typeof blueprintCategories)[number] | "all">("all");
  const [search, setSearch] = useState("");
  const [brief, setBrief] = useState("");
  const submitted = useRef(false);
  const mode = selectedMode === "director" && (!profile || !studio) ? "smart" : selectedMode;
  const directorActive = mode === "director";

  const plan = useMemo(() => planBlueprint(brief, language, mode === "library" ? selected : undefined),
    [brief, language, mode, selected]);
  const templates = filterBlueprints(search, category, language);
  const selectedVisible = mode === "smart" || templates.includes(selected);
  const canCreate = !!plan && selectedVisible;
  const nodeCount = plan?.rows.reduce((count, row) => count + 1 + row.media.length, 0) ?? 0;
  const includesVideo = plan?.rows.some(row => row.media.some(media => media.kind === "video"));

  function filter(query: string, nextCategory: typeof category) {
    setSearch(query);
    setCategory(nextCategory);
    const matches = filterBlueprints(query, nextCategory, language);
    if (matches.length && !matches.includes(selected)) setSelected(matches[0]);
  }

  function createBoard(board: Board) {
    if (submitted.current) return;
    submitted.current = true;
    try {
      onCreate(board);
    } catch (error) {
      submitted.current = false;
      throw error;
    }
    close();
  }

  return <dialog className="va-modal vb-modal" ref={dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header><b id={titleId}>{t("title")}</b>
      <button type="button" aria-label={t("dismiss")} title={t("dismiss")} onClick={close}><X size={17} aria-hidden/></button>
    </header>
    <div className="vb-blueprints">
      {!directorActive && <p className="vb-intro">{t("description")}</p>}
      <div className="vb-modes" role="group" aria-label={t("modes")}>
        <button type="button" aria-pressed={mode === "smart"} onClick={() => setMode("smart")}>
          <Sparkles aria-hidden size={16}/>{t("smart")}
        </button>
        <button type="button" aria-pressed={mode === "library"} onClick={() => setMode("library")}>
          <LayoutTemplate aria-hidden size={16}/>{t("library")}
        </button>
        {profile && studio && <button type="button" aria-pressed={directorActive} onClick={() => {
          setDirectorOpened(true);
          setMode("director");
        }}>
          <Clapperboard aria-hidden size={16}/>{directorCopy[language].title}
        </button>}
      </div>

      {profile && studio && directorOpened && <div hidden={!directorActive}>
        <Director key={JSON.stringify(profile)} active={directorActive} brief={brief} onBriefChange={setBrief}
          profile={profile} studio={studio} language={language} onApply={createBoard} close={close}/>
      </div>}
      {!directorActive && <>
      <div className="vb-workspace">
        <section className="vb-config">
          {mode === "library" && <div className="vb-library">
            <label className="vb-search">
              <span className="vb-sr-only">{t("search")}</span>
              <Search aria-hidden size={16}/>
              <input type="search" autoFocus value={search} placeholder={t("search")} maxLength={120}
                onChange={event => filter(event.target.value, category)}/>
            </label>
            <div className="vb-categories" role="group" aria-label={t("categories")}>
              {(["all", ...blueprintCategories] as const).map(id =>
                <button type="button" key={id} aria-pressed={category === id} onClick={() => filter(search, id)}>
                  {t(id)}
                </button>)}
            </div>
            <div className="vb-templates">
              {templates.map(id => {
                const Icon = templateIcons[id];
                const template = copy.templates[id];
                return <button type="button" className="vb-template" key={id} aria-pressed={selected === id}
                  onClick={() => setSelected(id)}>
                  <span className="vb-template-icon"><Icon size={20} aria-hidden/></span>
                  <span><strong>{template.title}</strong><small>{template.description}</small></span>
                  <span className="vb-template-kind">{t(blueprintTemplates[id])}</span>
                </button>;
              })}
              {!templates.length && <div className="vb-no-results" role="status">
                <p>{t("noResults")}</p>
                <button type="button" onClick={() => filter("", "all")}>{t("reset")}</button>
              </div>}
            </div>
          </div>}

          <label className="vb-brief">
            <span>{t("brief")}</span>
            <textarea rows={mode === "smart" ? 9 : 4} value={brief} maxLength={MAX_BLUEPRINT_BRIEF_LENGTH}
              autoFocus={mode === "smart"} aria-describedby={hintId}
              placeholder={mode === "smart" ? t("smartExample") : copy.templates[selected].example}
              onChange={event => setBrief(event.target.value)}/>
          </label>
          <div className="vb-brief-meta">
            <small id={hintId}>{t(mode === "smart" ? "smartHint" : "templateHint")}</small>
            <small>{brief.length}/{MAX_BLUEPRINT_BRIEF_LENGTH}</small>
          </div>
          <button type="button" className="vb-example" onClick={() => setBrief(
            mode === "smart" ? t("smartExample") : copy.templates[selected].example,
          )}>{t("example")}</button>
        </section>

        <section className="vb-preview" aria-label={t("preview")}>
          <div className="vb-preview-head">
            <strong>{t("preview")}</strong>
            <small role="status">{plan ? t("summary", {
              template: copy.templates[plan.template].title, count: nodeCount,
            }) : t("empty")}</small>
          </div>
          <div className="vb-graph">
            {plan?.rows.map((row, index) => <article className="vb-preview-row" key={index}>
              <h3>{row.label}</h3>
              <p className="vb-row-prompt">{row.prompt}</p>
              <div className="vb-row-nodes">
                {(["prompt", ...row.media.map(media => media.kind)] as const).map((kind, nodeIndex) => {
                  const Icon = kindIcons[kind];
                  return <span className="vb-node-step" key={nodeIndex}>
                    {nodeIndex > 0 && <ArrowRight size={14} aria-hidden/>}
                    <span className={"vb-mini-node vb-mini-" + kind}><Icon size={15} aria-hidden/>{t(kind)}</span>
                  </span>;
                })}
              </div>
              <div className="vb-node-details">
                {row.media.filter(media => media.text).map((media, mediaIndex) => <p key={mediaIndex}>
                  <b>{t(media.kind)}</b><span>{media.text}</span>
                </p>)}
              </div>
            </article>)}
            {!plan && <div className="vb-preview-empty"><LayoutTemplate size={32} aria-hidden/><p>{t("empty")}</p></div>}
          </div>
          {includesVideo && <small className="vb-preview-note">{t("firstFrameHint")}</small>}
          {plan?.limited && <small className="vb-preview-note" role="status">{t("rowLimit", { max: MAX_BLUEPRINT_ROWS })}</small>}
          {plan?.voiceoverLimited && <small className="vb-preview-note" role="status">
            {t("voiceLimit", { max: MAX_BLUEPRINT_VOICEOVER_LENGTH })}
          </small>}
        </section>
      </div>

      <footer className="vb-footer">
        <p>{t("localNotice")}</p>
        <div className="vb-buttons">
          <button type="button" onClick={close}>{t("cancel")}</button>
          <button type="button" className="va-primary" disabled={!canCreate} onClick={() => {
            if (plan && canCreate && !submitted.current) createBoard(buildBlueprint(plan));
          }}>
            <Sparkles size={16} aria-hidden/>{t("create")}
          </button>
        </div>
      </footer>
      </>}
    </div>
  </dialog>;
}

export default Blueprints;
