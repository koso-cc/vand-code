import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Edge, XYPosition } from "@xyflow/react";
import { Archive, ArchiveRestore, Clapperboard, Image, Images, Plus, Search, Star, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import {
  buildCollectionInsertion, collectionCategories, collectionKey, collectionTargetKinds, collectWorks, emptyCollection,
  firstLine, matchesCollection, readCollection, setCollectionFlag, updateCollection,
  type CollectionCategory, type CollectionData, type CollectionDestination, type CollectionEntry, type CollectionPayload,
  type CollectionScope, type CollectionWork,
} from "./collection-core";
import { uid, type Asset, type Board, type Studio, type Tile } from "./studio";
import "./collection-copy";
import "./collection.css";

export type CollectionProps = {
  studio: Studio;
  board: Board;
  assets: Asset[];
  close: () => void;
  append: (nodes: Tile[], edges?: Edge[], focusId?: string) => void;
  origin: XYPosition;
};

type Section = "works" | CollectionCategory;
type Draft = CollectionPayload & { id?: string; category: CollectionCategory; name: string };
const sections = ["works", ...collectionCategories] as const;
const scopes = ["active", "favorites", "archived"] as const;
const nameLimit = 100;
const textLimit = 4000;

function mediaKind(asset: Asset) {
  if (asset.mime.startsWith("image/")) return "image";
  if (asset.mime.startsWith("video/")) return "video";
  return "audio";
}

function loadCollection(storageKey: string): { data: CollectionData; error?: "readError" | "saveError" } {
  try {
    return { data: readCollection(storageKey) };
  } catch {
    return { data: emptyCollection(), error: "readError" };
  }
}

export function Collection(props: CollectionProps) {
  const storageKey = collectionKey(props.studio.email);
  return <AccountCollection key={storageKey} {...props} storageKey={storageKey}/>;
}

function AccountCollection({ studio, board, assets, close, append, origin, storageKey }: CollectionProps & { storageKey: string }) {
  const { t } = useTranslation("vandCollection");
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const lib = useStore(studio.state, state => state.lib);
  const [{ data, error }, setStorage] = useState(() => loadCollection(storageKey));
  const works = useMemo(() => collectWorks(lib.boards, lib.jobs, [...lib.imported, ...assets], data.savedWorks),
    [lib.boards, lib.jobs, lib.imported, assets, data.savedWorks]);
  const [section, setSection] = useState<Section>("works");
  const [scope, setScope] = useState<CollectionScope>("active");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [reuseId, setReuseId] = useState<string>();
  const [previewId, setPreviewId] = useState<string>();

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setStorage(loadCollection(storageKey));
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [storageKey]);

  function mutate(update: (previous: CollectionData) => CollectionData) {
    try {
      setStorage({ data: updateCollection(storageKey, update) });
      return true;
    } catch {
      setStorage(previous => ({ ...previous, error: previous.error === "readError" ? "readError" : "saveError" }));
      return false;
    }
  }

  function assetName(asset: Asset) {
    return t("assetName", { kind: t(mediaKind(asset)), id: asset.id.slice(0, 8) });
  }

  function changeSection(next: Section) {
    setSection(next);
    setReuseId(undefined);
    setPreviewId(undefined);
  }

  function openDraft(next: Draft) {
    setReuseId(undefined);
    setPreviewId(undefined);
    setDraft(next);
  }

  function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !draft.name.trim() || (!draft.asset && !draft.text.trim())) return;
    const entry: CollectionEntry = { ...draft, id: draft.id ?? "entry:" + uid(), name: draft.name.trim() };
    if (!mutate(previous => ({ ...previous, entries: [entry, ...previous.entries.filter(item => item.id !== entry.id)] }))) return;
    changeSection(entry.category);
    if (!draft.id) setScope("active");
    setSearch("");
    setDraft(undefined);
  }

  function insert(payload: CollectionPayload, destination: CollectionDestination) {
    const latest = studio.lib();
    const target = latest.boards.find(candidate => candidate.id === board.id);
    if (!target || latest.current !== board.id) return false;
    const graph = buildCollectionInsertion(target, origin, payload, destination);
    if (!graph) return false;
    append(graph.nodes, graph.edges, graph.focusId);
    close();
    return true;
  }

  function saveWork(work: CollectionWork) {
    openDraft({ category: "reference", name: (work.name || assetName(work.asset)).slice(0, nameLimit),
      text: work.text, asset: work.asset });
  }

  const items: (CollectionWork | CollectionEntry)[] = section === "works" ? works : data.entries.filter(item => item.category === section);
  const visible = items.filter(item => matchesCollection(search, scope, data.flags[item.id], [
    item.name, item.text, item.asset?.id ?? "", item.asset?.mime ?? "", item.asset ? t(mediaKind(item.asset)) : "",
    ...("boards" in item ? [...item.boards, item.model ?? ""] : [t(item.category)]),
  ]));
  const prompts = draft ? [
    ...lib.boards.flatMap(source => source.nodes.filter(node => node.data.kind === "prompt" && node.data.text.trim()).map(node => ({
      text: node.data.text, label: t("promptLabel", { board: source.name || t("untitled"), text: firstLine(node.data.text).slice(0, 65) }),
    }))),
    ...lib.prompts.filter(text => text.trim()).map(text => ({ text, label: firstLine(text).slice(0, 65) })),
  ] : [];

  return <dialog ref={dialog} className="va-modal vc-collection" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }}>
    <header><b id={titleId}>{t("title")}</b>
      <button type="button" aria-label={t("close")} onClick={close}><X aria-hidden/></button>
    </header>
    <div className="vc-body">
      <div className="vc-controls">
        <nav aria-label={t("navigation")} className="vc-actions">
          {sections.map(value => <button key={value} type="button" aria-pressed={section === value}
            onClick={() => { changeSection(value); setDraft(undefined); }}>{t(value)}</button>)}
        </nav>
        <div className="vc-filters">
          <label className="vc-search"><Search size={16} aria-hidden/>
            <input type="search" aria-label={t("search")} placeholder={t("search")} value={search} onChange={event => setSearch(event.target.value)}/>
          </label>
          <select aria-label={t("view")} value={scope} onChange={event => {
            setScope(event.target.value as CollectionScope);
            setReuseId(undefined);
            setPreviewId(undefined);
          }}>
            {scopes.map(value => <option key={value} value={value}>{t(value)}</option>)}
          </select>
          {section !== "works" && !draft && <button type="button" className="va-primary" onClick={() => openDraft({ category: section, name: "", text: "" })}>
            <Plus aria-hidden/>{t("newEntry")}
          </button>}
        </div>
      </div>
      {error && <p className="va-error" role="alert">{t(error)}</p>}
      {draft && <form className="vc-form" onSubmit={saveEntry}>
        <div className="vc-form-row">
          <label>{t("name")}<input autoFocus required maxLength={nameLimit} value={draft.name}
            onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
          <label>{t("category")}<select value={draft.category} onChange={event => setDraft({ ...draft, category: event.target.value as CollectionCategory })}>
            {collectionCategories.map(value => <option key={value} value={value}>{t(value)}</option>)}
          </select></label>
        </div>
        <div className="vc-form-row">
          <label>{t("media")}<select value={draft.asset?.id ?? ""} onChange={event => setDraft({ ...draft,
            asset: works.find(work => work.asset.id === event.target.value)?.asset })}>
            <option value="">{t("noMedia")}</option>
            {draft.asset && !works.some(work => work.asset.id === draft.asset?.id) && <option value={draft.asset.id}>{assetName(draft.asset)}</option>}
            {works.map(work => <option key={work.id} value={work.asset.id}>{work.name.slice(0, 75) || assetName(work.asset)}</option>)}
          </select></label>
          {prompts.length > 0 && <label>{t("usePrompt")}<select value="" onChange={event => {
            const prompt = prompts[Number(event.target.value)];
            if (event.target.value && prompt) setDraft({ ...draft, text: prompt.text.slice(0, textLimit) });
          }}>
            <option value="" disabled>{t("choosePrompt")}</option>
            {prompts.map((prompt, index) => <option key={index} value={index}>{prompt.label}</option>)}
          </select></label>}
        </div>
        <label>{t("text")}<textarea rows={3} maxLength={textLimit} value={draft.text}
          onChange={event => setDraft({ ...draft, text: event.target.value })}/></label>
        {!draft.asset && !draft.text.trim() && <p>{t("requireContent")}</p>}
        <div className="vc-actions">
          <button type="submit" className="va-primary" disabled={!draft.name.trim() || (!draft.asset && !draft.text.trim())}>{t("save")}</button>
          <button type="button" onClick={() => setDraft(undefined)}>{t("cancel")}</button>
        </div>
      </form>}
      {visible.length === 0 && <p className="vc-empty" role="status">
        {search.trim() || scope !== "active" || items.length ? t("noResults") : t(section === "works" ? "noWorks" : "noEntries")}
      </p>}
      {visible.length > 0 && <ul className="vc-items">{visible.map(item => {
        const work = "boards" in item ? item : undefined;
        const flags = data.flags[item.id];
        const name = item.name || (item.asset && assetName(item.asset));
        const AssetIcon = item.asset?.mime.startsWith("image/") ? Image : item.asset?.mime.startsWith("video/") ? Clapperboard : Images;
        const ArchiveIcon = flags?.archived ? ArchiveRestore : Archive;
        return <li key={item.id} className="vc-item">
          <div className="vc-item-heading">
            <div><h3>{name}</h3>{item.asset && item.name && <small>{assetName(item.asset)}</small>}</div>
            <button type="button" aria-label={t("favorite")} title={t("favorite")} aria-pressed={!!flags?.favorite}
              onClick={() => mutate(previous => setCollectionFlag(previous, item.id, "favorite", !flags?.favorite, work))}><Star aria-hidden/></button>
            <button type="button" aria-label={t(flags?.archived ? "restore" : "archive")} title={t(flags?.archived ? "restore" : "archive")}
              onClick={() => mutate(previous => setCollectionFlag(previous, item.id, "archived", !flags?.archived, work))}><ArchiveIcon aria-hidden/></button>
          </div>
          {(!!work?.boards.length || work?.model) && <div className="vc-meta">
            {!!work?.boards.length && <small>{t("source")} · {work.boards.join(" · ")}</small>}
            {work?.model && <small>{t("model")} · {work.model}</small>}
          </div>}
          {item.text && item.text !== name && <p className="vc-item-text">{item.text}</p>}
          <div className="vc-actions">
            {item.asset && <button type="button" aria-expanded={previewId === item.id}
              onClick={() => setPreviewId(previewId === item.id ? undefined : item.id)}>
              <AssetIcon aria-hidden/>{t(previewId === item.id ? "hidePreview" : "showPreview")}
            </button>}
            {"category" in item ? <button type="button" onClick={() => openDraft(item)}>{t("edit")}</button> :
              <button type="button" onClick={() => saveWork(item)}>{t("saveToLibrary")}</button>}
            <button type="button" className="vc-reuse" aria-expanded={reuseId === item.id}
              onClick={() => setReuseId(reuseId === item.id ? undefined : item.id)}>{t("reuse")}</button>
          </div>
          {item.asset && previewId === item.id && <AssetPreview key={item.asset.id} email={studio.email} asset={item.asset} name={name || ""}/>}
          {reuseId === item.id && <ReuseForm key={item.id} board={board} payload={item} insert={insert}/>}
        </li>;
      })}</ul>}
    </div>
  </dialog>;
}

function ReuseForm({ board, payload, insert }: {
  board: Board;
  payload: CollectionPayload;
  insert: (payload: CollectionPayload, destination: CollectionDestination) => boolean;
}) {
  const { t } = useTranslation("vandCollection");
  const [includeMedia, setIncludeMedia] = useState(!!payload.asset);
  const [includeText, setIncludeText] = useState(!!payload.text.trim());
  const [destination, setDestination] = useState("standalone");
  const [failed, setFailed] = useState(false);
  const selected = { asset: includeMedia ? payload.asset : undefined, text: includeText ? payload.text : "" };
  const kinds = collectionTargetKinds(selected);
  const options: { key: string; label: string; value: CollectionDestination }[] = [
    { key: "standalone", label: t("standalone"), value: { mode: "standalone" } },
    ...board.nodes.flatMap((node, index) => kinds.some(kind => kind === node.data.kind) ? [{
      key: "node:" + node.id,
      label: t("existingTarget", { kind: t(node.data.kind), number: index + 1, name: firstLine(node.data.text).slice(0, 48) || node.data.model || t("unnamedTarget") }),
      value: { mode: "existing" as const, id: node.id },
    }] : []),
    ...kinds.map(kind => ({ key: "new:" + kind, label: t("newTarget", { kind: t(kind) }), value: { mode: "new" as const, kind } })),
  ];
  const option = options.find(target => target.key === destination);
  return <form className="vc-insert" onSubmit={event => {
    event.preventDefault();
    if (option && !insert(selected, option.value)) setFailed(true);
  }}>
    {payload.asset && !!payload.text.trim() && <div className="vc-actions vc-checks">
      <label><input type="checkbox" checked={includeMedia} onChange={event => { setIncludeMedia(event.target.checked); setFailed(false); }}/>{t("media")}</label>
      <label><input type="checkbox" checked={includeText} onChange={event => { setIncludeText(event.target.checked); setFailed(false); }}/>{t("text")}</label>
    </div>}
    <label>{t("destination", { board: board.name || t("untitled") })}
      <select value={option?.key ?? ""} onChange={event => { setDestination(event.target.value); setFailed(false); }}>
        {!option && <option value="" disabled>{t("chooseDestination")}</option>}
        {options.map(target => <option key={target.key} value={target.key}>{target.label}</option>)}
      </select>
    </label>
    {!!selected.asset && !kinds.length && <p>{t("standaloneMedia")}</p>}
    {(failed || !option) && <p className="va-error" role="alert">{t("insertError")}</p>}
    <button type="submit" className="va-primary" disabled={!option || (!selected.asset && !selected.text.trim())}>{t("insert")}</button>
  </form>;
}

function AssetPreview({ email, asset, name }: { email: string; asset: Asset; name: string }) {
  const { t } = useTranslation("vandCollection");
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    void invoke<ArrayBuffer>("vand_media_read", { email, id: asset.id }).then(bytes => {
      if (!active) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: asset.mime }));
      setUrl(objectUrl);
    }).catch(() => { if (active) setFailed(true); });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [email, asset.id, asset.mime]);
  if (failed) return <p role="status">{t("previewError")}</p>;
  if (!url) return <p role="status">{t("loadingPreview")}</p>;
  const onError = () => setFailed(true);
  return <div className="vc-preview">
    {mediaKind(asset) === "image" ? <img src={url} alt={name} onError={onError}/> : mediaKind(asset) === "video" ?
      <video src={url} controls playsInline aria-label={name} onError={onError}/> : <audio src={url} controls aria-label={name} onError={onError}/>}
  </div>;
}
