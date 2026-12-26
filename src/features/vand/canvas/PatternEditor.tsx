import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Maximize2 from "lucide-react/dist/esm/icons/maximize-2";
import X from "lucide-react/dist/esm/icons/x";
import Play from "lucide-react/dist/esm/icons/play";
import Square from "lucide-react/dist/esm/icons/square";
import ChevronLeft from "lucide-react/dist/esm/icons/chevron-left";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right";
import {
  PATTERN_STYLES, PATTERN_WAVEFORMS, generatePattern, matchPatternPrompt, normalizePattern,
  patternDuration, renderPattern, varyPattern, type Pattern, type PatternTrack, type PatternVoice,
} from "./pattern";
import "./pattern.copy";
import "./pattern.css";

export type PatternEditorProps = {
  pattern?: Pattern;
  prompt: string;
  change: (value: Pattern) => void;
};
type PreviewSession = { audio: HTMLAudioElement; url: string };

// Keep incomplete typing local until blur or Enter, so entering 72 never becomes 40 then 240.
function PatternNumberInput({ value, min, max, step = 1, commit }: {
  value: number; min: number; max: number; step?: number; commit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft(String(value)); }, [value]);
  function apply() {
    const parsed = draft.trim() === "" ? Number.NaN : Number(draft);
    if (!Number.isFinite(parsed)) { setDraft(String(value)); return; }
    const next = Number(Math.min(max, Math.max(min, Math.round(parsed / step) * step)).toFixed(2));
    setDraft(String(next));
    if (next !== value) commit(next);
  }
  return <input type="number" min={min} max={max} step={step} value={draft}
    onChange={event => setDraft(event.target.value)} onBlur={apply} onKeyDown={event => {
      if (event.key === "Enter") { event.preventDefault(); apply(); }
      if (event.key === "Escape") { event.preventDefault(); setDraft(String(value)); }
    }} />;
}

function releasePreview({ audio, url }: PreviewSession) {
  audio.onended = null;
  audio.onerror = null;
  audio.ontimeupdate = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  URL.revokeObjectURL(url);
}

export function PatternEditor({ pattern, prompt, change }: PatternEditorProps) {
  const { t } = useTranslation("vandPattern");
  const value = useMemo(() => normalizePattern(pattern), [pattern]);
  const [expanded, setExpanded] = useState(false);
  const [barIndex, setBarIndex] = useState(0);
  const [half, setHalf] = useState(0);
  const [voice, setVoice] = useState<PatternVoice>("kick");
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playTime, setPlayTime] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const session = useRef<PreviewSession | null>(null);
  const mounted = useRef(false);
  const bar = Math.min(barIndex, value.bars - 1);
  const step = bar * 16 + stepIndex;
  const track = value.tracks.find(item => item.voice === voice)!;
  const pitched = voice === "bass" || voice === "tone";
  const duration = patternDuration(value);
  const hasNotes = value.tracks.some(item => item.steps.some(velocity => velocity > 0));
  const audible = value.volume > 0 && value.tracks.some(item =>
    item.enabled && item.volume > 0 && item.steps.some(velocity => velocity > 0));

  const stop = useCallback(() => {
    const previous = session.current;
    session.current = null;
    if (previous) releasePreview(previous);
    if (mounted.current) {
      setPlaying(false);
      setPlayTime(0);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const visibility = () => { if (document.visibilityState === "hidden") stop(); };
    window.addEventListener("blur", stop);
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      mounted.current = false;
      window.removeEventListener("blur", stop);
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", visibility);
      stop();
    };
  }, [stop]);

  // Edits, undo, restored data, or node changes invalidate the current preview.
  useEffect(() => { stop(); }, [pattern, stop]);

  useEffect(() => {
    if (!expanded) {
      if (restoreFocus.current) { restoreFocus.current = false; expandButton.current?.focus(); }
      return;
    }
    const element = dialog.current!;
    element.showModal();
    return () => { if (element.open) element.close(); };
  }, [expanded]);

  function apply(next: Pattern) {
    stop();
    setMessage("");
    setError("");
    change(normalizePattern(next));
  }

  function updateTrack(patch: Partial<PatternTrack>) {
    apply({ ...value, tracks: value.tracks.map(item => item.voice === voice ? { ...item, ...patch } : item) });
  }

  function editStep(targetVoice: PatternVoice, targetStep: number, selectOnly: boolean) {
    setVoice(targetVoice);
    setStepIndex(targetStep % 16);
    if (selectOnly) return;
    apply({
      ...value,
      tracks: value.tracks.map(item => item.voice === targetVoice ? {
        ...item, steps: item.steps.map((velocity, index) => index === targetStep ? (velocity > 0 ? 0 : 0.75) : velocity),
      } : item),
    });
  }

  async function preview() {
    if (session.current) { stop(); return; }
    if (!audible || document.visibilityState === "hidden") return;
    setError("");
    if (typeof Audio === "undefined" || typeof URL.createObjectURL !== "function") {
      setError("unsupported");
      return;
    }
    let url: string | undefined;
    let active: PreviewSession | undefined;
    try {
      const bytes = renderPattern(value);
      url = URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer], { type: "audio/wav" }));
      const audio = new Audio();
      active = { audio, url };
      session.current = active;
      audio.loop = false;
      audio.src = url;
      audio.onended = stop;
      audio.ontimeupdate = () => {
        if (mounted.current && session.current === active) setPlayTime(audio.currentTime);
      };
      audio.onerror = () => {
        if (session.current !== active) return;
        stop();
        if (mounted.current) setError("failed");
      };
      setPlaying(true);
      await audio.play();
      // A pending play() can settle after blur, unmount, or another preview.
      if (session.current !== active) { audio.pause(); return; }
      if (document.hidden) stop();
    } catch {
      if (active && session.current !== active) return;
      if (active) stop();
      else if (url) URL.revokeObjectURL(url);
      if (mounted.current) setError("failed");
    }
  }

  function resizeEditor(open: boolean) {
    stop();
    restoreFocus.current = !open;
    setExpanded(open);
  }

  const editor = <>
    <div className="pattern-heading">
      <strong>{t("title")}</strong>
      <button type="button" ref={expandButton} aria-label={t(expanded ? "close" : "expand")} title={t(expanded ? "close" : "expand")}
        onClick={() => resizeEditor(!expanded)}>{expanded ? <X size={16} /> : <Maximize2 size={16} />}</button>
    </div>
    <div className="pattern-settings">
      <label>{t("bpm")}<PatternNumberInput min={40} max={240} value={value.bpm}
        commit={bpm => apply({ ...value, bpm })} /></label>
      <label>{t("bars")}<select value={value.bars} onChange={event => {
        const bars = Number(event.target.value);
        setBarIndex(Math.min(bar, bars - 1));
        apply({ ...value, bars });
      }}>{Array.from({ length: 8 }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}</select></label>
      <label>{t("swing")} · {Math.round(value.swing * 100)}%<input type="range" min={0} max={0.45} step={0.01} value={value.swing}
        onChange={event => apply({ ...value, swing: event.target.valueAsNumber })} /></label>
      <label>{t("volume")} · {Math.round(value.volume * 100)}%<input type="range" min={0} max={1} step={0.01} value={value.volume}
        onChange={event => apply({ ...value, volume: event.target.valueAsNumber })} /></label>
    </div>
    <label>{t("style")}<select value={value.style} onChange={event => apply({ ...value, style: event.target.value as Pattern["style"] })}>
      {PATTERN_STYLES.map(style => <option value={style} key={style}>{t(style)}</option>)}
    </select></label>
    <div className="pattern-actions">
      <button type="button" disabled={!prompt.trim()} onClick={() => {
        apply(matchPatternPrompt(prompt, value));
        setMessage("matched");
      }}>{t("match")}</button>
      <button type="button" className="pattern-create" onClick={() => apply(generatePattern(value))}>
        {t(hasNotes ? "regenerate" : "generate")}</button>
      <button type="button" disabled={!hasNotes} onClick={() => apply(varyPattern(value))}>{t("vary")}</button>
      <button type="button" disabled={!hasNotes} onClick={() => apply({
        ...value, tracks: value.tracks.map(item => ({ ...item, steps: item.steps.map(() => 0) })),
      })}>{t("clear")}</button>
    </div>
    {message && <output className="pattern-status" role="status">{t(message)}</output>}
    {!hasNotes && <p>{t("empty")}</p>}
    <div className="pattern-bar">
      <button type="button" aria-label={t("previous")} disabled={bar === 0} onClick={() => setBarIndex(bar - 1)}><ChevronLeft size={16} /></button>
      <select aria-label={t("bar", { value: bar + 1, total: value.bars })} value={bar} onChange={event => setBarIndex(Number(event.target.value))}>
        {Array.from({ length: value.bars }, (_, index) => <option key={index} value={index}>{t("barOption", { value: index + 1 })}</option>)}
      </select>
      <button type="button" aria-label={t("next")} disabled={bar === value.bars - 1} onClick={() => setBarIndex(bar + 1)}><ChevronRight size={16} /></button>
    </div>
    <div className="pattern-halves">
      {["firstHalf", "secondHalf"].map((key, index) => <button type="button" key={key} aria-pressed={half === index}
        onClick={() => setHalf(index)}>{t(key)}</button>)}
    </div>
    <div className="pattern-sequences">
      {[0, 1].map(page => <div className="pattern-grid" key={page} hidden={!expanded && half !== page}
        role="group" aria-label={t("grid", { bar: bar + 1, from: page * 8 + 1, to: page * 8 + 8 })}>
        <div className="pattern-grid-row pattern-numbers" aria-hidden="true"><span />
          {Array.from({ length: 8 }, (_, index) => <span key={index}>{page * 8 + index + 1}</span>)}
        </div>
        {value.tracks.map(item => <div className="pattern-grid-row" key={item.voice} data-muted={!item.enabled}>
          <button type="button" className="pattern-track" aria-pressed={voice === item.voice} title={t(item.voice)}
            onClick={() => setVoice(item.voice)}>{t(item.voice)}</button>
          {Array.from({ length: 8 }, (_, index) => {
            const localStep = page * 8 + index;
            const indexInPattern = bar * 16 + localStep;
            const velocity = item.steps[indexInPattern];
            const label = t("step", { voice: t(item.voice), bar: bar + 1, step: localStep + 1, velocity: Math.round(velocity * 100) });
            return <button type="button" className="pattern-cell" key={index} aria-pressed={velocity > 0} aria-label={label} title={label}
              data-pattern-step={`${item.voice}:${indexInPattern}`} data-beat={localStep % 4 === 0}
              aria-current={voice === item.voice && stepIndex === localStep ? "step" : undefined}
              onClick={event => editStep(item.voice, indexInPattern, event.shiftKey)}
              onContextMenu={event => { event.preventDefault(); editStep(item.voice, indexInPattern, true); }}>
              <span aria-hidden="true" style={{ opacity: 0.4 + velocity * 0.6 }}>{velocity > 0 ? "●" : ""}</span>
            </button>;
          })}
        </div>)}
      </div>)}
    </div>
    <small>{t("editHint")}</small>
    <section className="pattern-inspector" aria-label={t(voice)}>
      <div className="pattern-heading"><strong>{t(voice)}</strong>
        <button type="button" aria-pressed={!track.enabled} onClick={() => updateTrack({ enabled: !track.enabled })}>
          {t(track.enabled ? "mute" : "unmute")}</button>
      </div>
      <div className="pattern-settings">
        <label>{t("trackVolume")} · {Math.round(track.volume * 100)}%<input type="range" min={0} max={1} step={0.01} value={track.volume}
          onChange={event => updateTrack({ volume: event.target.valueAsNumber })} /></label>
        <label>{t("decay")}<PatternNumberInput min={0.04} max={1.2} step={0.01} value={track.decay}
          commit={decay => updateTrack({ decay })} /></label>
        {voice !== "hat" && voice !== "clap" && <label>{t("tuning")}<PatternNumberInput min={24} max={96} value={track.pitch}
          commit={pitch => {
            updateTrack({ pitch, notes: track.notes.map(note => note + pitch - track.pitch) });
          }} /></label>}
        {pitched && <label>{t("waveform")}<select value={track.waveform}
          onChange={event => updateTrack({ waveform: event.target.value as PatternTrack["waveform"] })}>
          {PATTERN_WAVEFORMS.map(waveform => <option key={waveform} value={waveform}>{t(waveform)}</option>)}
        </select></label>}
      </div>
      <small>{t("selected", { bar: bar + 1, step: stepIndex + 1 })}</small>
      <label>{t("velocity")} · {Math.round(track.steps[step] * 100)}%<input type="range" min={0} max={1} step={0.05} value={track.steps[step]}
        onChange={event => updateTrack({ steps: track.steps.map((velocity, index) => index === step ? event.target.valueAsNumber : velocity) })} /></label>
      {pitched && <label>{t("note")}<PatternNumberInput min={24} max={96} value={track.notes[step]}
        commit={pitch => updateTrack({ notes: track.notes.map((note, index) => index === step ? pitch : note) })} />
        <small>{t("noteHint")}</small></label>}
    </section>
    <div className="pattern-preview">
      <button type="button" disabled={!audible && !playing} onClick={() => void preview()}>
        {playing ? <Square size={14} /> : <Play size={14} />}{t(playing ? "stop" : "preview")}
      </button>
      <small>{t("seconds", { value: duration.toFixed(1) })}</small>
      {playing && <progress aria-label={t("progress")} max={duration} value={Math.min(playTime, duration)} />}
    </div>
    {playing && <output className="pattern-status" role="status">{t("playing")}</output>}
    {error && <p className="pattern-error" role="alert">{t(error)}</p>}
  </>;

  return <div ref={root} className={`pattern-editor nodrag nopan nowheel${expanded ? " pattern-expanded" : ""}`}
    onKeyDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
    onWheel={event => event.stopPropagation()} onBlur={event => {
      if (!root.current?.contains(event.relatedTarget as Node | null)) stop();
    }}>
    {expanded ? <dialog ref={dialog} className="pattern-dialog" aria-label={t("title")} onCancel={event => {
      event.preventDefault();
      event.stopPropagation();
      resizeEditor(false);
    }}>{editor}</dialog> : editor}
  </div>;
}

export default PatternEditor;
