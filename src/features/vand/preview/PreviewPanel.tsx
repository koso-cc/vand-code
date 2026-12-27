import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Crosshair, Monitor, MousePointer2, RotateCw, Smartphone, Tablet, Square } from "lucide-react";
import { useActionFeedback, ActionFeedbackIcon } from "@/components/base/action-feedback";
import { ipc, type DirEntry, type FileIndexEntry } from "@/lib/ipc";
import { invoke } from "@/lib/transport";
import { openFilePreview } from "@/lib/preview-url";
import { parseLocation, resolveFile } from "../navigate/navigation";
import { elementContext, parseElementSelection, type ElementSelection } from "./element-selection";
import "./preview.copy";
import "./preview.css";

type Props = { workspace: string; onInsert: (text: string) => void };
type Entry = { url: string; relative: string; directory: string };
const devices = {
  desktop: [1280, 800, Monitor],
  tablet: [768, 1024, Tablet],
  phone: [390, 844, Smartphone],
} as const;
type Device = keyof typeof devices;

export function pages(workspace: string, files: FileIndexEntry[]) {
  const rank = (name: string) => /^index\.html?$/i.test(name) ? 0 : name.split("/").length;
  return files.filter(({ rel, isDir }) => !isDir && /\.html?$/i.test(rel) &&
    parseLocation(workspace, rel).location?.relative === rel)
    .map(row => row.rel).sort((a,b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function stamp(entries: DirEntry[]) {
  return JSON.stringify(entries.filter(f => !f.isDir && /\.(?:html?|css|[cm]?js|svg|webp|gif|jpe?g|png|avif|woff2?)$/i.test(f.name))
    .map(f => [f.name, f.mtimeMs, f.size]).sort());
}

export function PreviewPanel(props: Props) {
  return <Project key={props.workspace} {...props} />;
}

function Project({ workspace, onInsert }: Props) {
  const { t } = useTranslation("vandPreview");
  const [files, setFiles] = useState<string[]>([]);
  const [selected, setSelected] = useState("");
  const [scan, setScan] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [entry, setEntry] = useState<Entry>();
  const generation = useRef(0);

  useEffect(() => {
    const id = ++generation.current;
    setBusy(true);
    setError(false);
    ipc.listFileIndex(workspace, true).then(data => {
      if (generation.current !== id) return;
      const found = pages(workspace, data);
      setFiles(found);
      setSelected(prev => found.includes(prev) ? prev : found[0] ?? "");
    }).catch(() => {
      if (generation.current === id) { setFiles([]); setSelected(""); setError(true); }
    }).finally(() => { if (generation.current === id) setBusy(false); });
    return () => { generation.current++; };
  }, [workspace, scan]);

  const start = async () => {
    if (busy || !files.includes(selected)) return;
    const id = ++generation.current;
    setBusy(true);
    setError(false);
    try {
      const file = await resolveFile(workspace, { relative: selected });
      if (id !== generation.current) return;
      if (file.error || !file.path || file.relative !== selected) throw Error();
      const url = await openFilePreview(file.path);
      const directory = file.path.slice(0, -selected.split("/").at(-1)!.length);
      if (id === generation.current) setEntry({
        relative: selected, url,
        directory: directory.length <= 3 ? directory : directory.replace(/[\\/]$/, ""),
      });
    } catch {
      if (id === generation.current) setError(true);
    } finally {
      if (id === generation.current) setBusy(false);
    }
  };
  if (entry) return <Viewer entry={entry} stop={() => setEntry(undefined)} onInsert={onInsert} />;
  return <div className="vp-root">
    <p>{t("intro")}</p>
    <div className="vp-controls">
      {!!files.length && <select aria-label={t("page")} value={selected} disabled={busy}
        onChange={e => setSelected(e.target.value)}>{files.map(f => <option key={f} value={f}>{f}</option>)}</select>}
      <button disabled={busy} onClick={() => setScan(v => v + 1)}><RotateCw className={busy ? "animate-spin" : undefined}/>{t("scan")}</button>
      <button className="vp-go" disabled={busy || !selected} onClick={() => void start()}>{t("start")}</button>
    </div>
    {busy ? <p role="status">{t("wait")}</p> : error ? <p role="alert">{t("error")}</p> :
      !files.length && <p role="status">{t("none")}</p>}
  </div>;
}

function Viewer({ entry, stop, onInsert }: { entry: Entry; stop: () => void; onInsert: Props["onInsert"] }) {
  const { t } = useTranslation("vandPreview");
  const [device, setDevice] = useState<Device>("desktop");
  const [width, height] = devices[device];
  const [revision, reload] = useState(0);
  const [live, setLive] = useState(true);
  const [failed, setFailed] = useState(false);
  const [marking, mark] = useState(false);
  const [canInspect, setCanInspect] = useState(false);
  const [inspecting, inspect] = useState(false);
  const [selection, select] = useState<ElementSelection>();
  const [point, pin] = useState<{x:number; y:number}>();
  const [note, edit] = useState("");
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [box, setBox] = useState({ width: 960, height: 520 });
  const scale = Math.min(1, box.width / width, box.height / height);
  useEffect(() => {
    if (!stage.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      if (contentRect.width && contentRect.height) setBox(contentRect);
    });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  const refresh = useActionFeedback({ spin: true });
  const previous = useRef<string>();
  useEffect(() => {
    if (!live || marking || inspecting || selection) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (document.visibilityState !== "hidden") {
        try {
          // No grant prompts or file reads from a timer. The user opened this folder explicitly.
          const entries = await invoke<DirEntry[]>("list_dir", { path: entry.directory });
          if (stopped) return;
          if (!entries.some(f => !f.isDir && f.name === entry.relative.split("/").at(-1))) throw Error();
          const next = stamp(entries);
          if (previous.current !== undefined && previous.current !== next) reload(v => v + 1);
          previous.current = next;
          setFailed(false);
        } catch {
          if (!stopped) { setFailed(true); setLive(false); }
          return;
        }
      }
      if (!stopped) timer = setTimeout(check, 1500);
    };
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [live, marking, inspecting, selection, entry]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!frame.current?.contentWindow || event.source !== frame.current.contentWindow) return;
      if (event.data?.type === "ccgui-preview:ready") {
        setCanInspect(true);
        return;
      }
      if (event.data?.type === "ccgui-preview:cancel") {
        if (inspecting) inspect(false);
        return;
      }
      if (!inspecting || event.data?.type !== "ccgui-preview:selection") return;
      const picked = parseElementSelection(event.data.selection);
      if (!picked) { inspect(false); return; }
      select(picked);
      inspect(false);
    };
    window.addEventListener("message", receive);
    if (!canInspect) frame.current?.contentWindow?.postMessage({ type: "ccgui-preview:probe" }, "*");
    return () => window.removeEventListener("message", receive);
  }, [inspecting, canInspect, revision]);

  useEffect(() => {
    if (canInspect) frame.current?.contentWindow?.postMessage({ type: "ccgui-preview:inspect", enabled: inspecting }, "*");
    if (!inspecting) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); inspect(false); }
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [inspecting, canInspect]);

  const size = width + " × " + height;
  const position = point && (point.x + "px, " + point.y + "px");
  const paused = marking || inspecting || !!selection;
  return <div className="vp-root">
    <div className="vp-controls">
      <strong className="vp-file" title={entry.relative}>{entry.relative}</strong>
      {(Object.keys(devices) as Device[]).map(name => {
        const Icon = devices[name][2];
        return <button key={name} aria-pressed={device === name} disabled={paused}
          onClick={() => setDevice(name)}><Icon/>{t(name)}</button>;
      })}
      <button disabled={paused || refresh.feedback === "running"} onClick={() => void refresh.start(async () => reload(v => v + 1))}>
        <ActionFeedbackIcon icon={RotateCw} feedback={refresh.feedback} spin/>{t("reload")}
      </button>
      <button onClick={stop}><Square/>{t("stop")}</button>
    </div>
    <div className="vp-stage" ref={stage}>
      <div className="vp-surface" style={{ width, height, transform: "scale(" + scale + ")" }}>
        <iframe key={revision} ref={frame} src={entry.url} title={entry.relative} sandbox="allow-scripts"
          referrerPolicy="no-referrer" style={{ width, height }} tabIndex={marking ? -1 : 0}
          onLoad={event => {
            setCanInspect(false);
            inspect(false);
            event.currentTarget.contentWindow?.postMessage({ type: "ccgui-preview:probe" }, "*");
          }}/>
        {marking && <button className="vp-mark" aria-label={t("pin")} onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          const coord = (delta: number, max: number) => Math.min(max-1, Math.max(0, Math.round(delta / scale)));
          pin(e.detail ? {x: coord(e.clientX - rect.left, width), y: coord(e.clientY - rect.top, height)} :
            { x: width / 2, y: height / 2 });
        }}>{point && <span style={{ left: point.x, top: point.y }}/>}</button>}
      </div>
    </div>
    <div className="vp-controls">
      <code>{size} · {Math.round(scale * 100)}%</code>
      <label><input type="checkbox" disabled={paused} checked={live} onChange={e => setLive(e.target.checked)}/>{t("live")}</label>
      <button aria-pressed={inspecting || !!selection} disabled={marking || (!canInspect && !selection)}
        title={canInspect || selection ? undefined : t("unavailable")} onClick={() => {
        inspect(!inspecting && !selection); select(undefined); pin(undefined); edit("");
      }}><MousePointer2/>{t(inspecting || selection ? "stopSelecting" : "selectElement")}</button>
      <button aria-pressed={marking} disabled={inspecting || !!selection} onClick={() => { mark(!marking); pin(undefined); edit(""); }}>
        <Crosshair/>{t(marking ? "exit" : "mark")}</button>
    </div>
    {failed && <p role="alert">{t("watchError")}</p>}
    {marking && <>
      <p role="status">{position || t("pin")} · {t("paused")}</p>
      <div className="vp-controls">
        <textarea aria-label={t("note")} placeholder={t("note")} rows={2} maxLength={1600}
          value={note} onChange={e => edit(e.target.value)}/>
        <button className="vp-go" disabled={!point || !note.trim()} onClick={() => {
          if (point && note.trim()) onInsert(t("feedback", { file: JSON.stringify(entry.relative), size, point: position }) + "\n" + note.trim());
        }}>{t("draft")}</button>
      </div>
    </>}
    {(inspecting || selection) && <>
      {inspecting && <p role="status">{t("inspectHint")}</p>}
      {selection && <div className="vp-selection" role="status">
        <strong>{t("selectedElement")}</strong> <code>{selection.selector}</code>
        <span>{selection.rect.width} × {selection.rect.height} px · ({selection.rect.x}, {selection.rect.y})</span>
        {selection.text && <p>{selection.text}</p>}
        <details><summary>{t("details")}</summary><code>{elementContext(selection)}</code></details>
      </div>}
      {selection && <div className="vp-controls">
        <textarea aria-label={t("note")} placeholder={t("note")} rows={2} maxLength={1600}
          value={note} onChange={e => edit(e.target.value)}/>
        <button className="vp-go" disabled={!note.trim()} onClick={() => {
          if (!selection || !note.trim()) return;
          onInsert(t("elementFeedback", {
            file: JSON.stringify(entry.relative), size, context: elementContext(selection),
          }) + "\n" + note.trim());
        }}>{t("draft")}</button>
      </div>}
    </>}
  </div>;
}
