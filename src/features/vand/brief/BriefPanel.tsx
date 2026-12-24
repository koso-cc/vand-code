import { useId, useLayoutEffect, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { useScopedSession } from "@/features/chat/split/session-scope";
import { useChatStore, type ChatStore } from "@/features/chat/store";
import { EMPTY_ATTACHMENTS, mergeAttachments, resolveAttachmentKey, type ComposerAttachments } from "@/features/chat/store/attachments";
import { sameTab, sessionKey, type ActiveSession } from "@/features/chat/store/persistence";
import { ipc } from "@/lib/ipc";
import type { Profile } from "../billing";
import { displayName, FILE_ACCEPT, formatBrief, isRasterPreview, MAX_FILES, readBriefFile, type BriefFile, type BriefImage, type FileIssue } from "./brief-data";
import "./brief.copy";
import "./brief.css";

type BriefPanelProps = {
  workspace: string;
  sessionId: string | null;
  profile: Profile;
  supportsImages: boolean;
  onInsert: (text: string) => void;
  onClose: () => void;
};

type Selection = { id: number; file: BriefFile };
type FileProblem = { name: string; issue: FileIssue };

function isOpenTarget(state: ChatStore, tab: ActiveSession | null, key: string | null, moveSeq: number) {
  return tab !== null && key !== null && !state.archivedSessionKeys[key] &&
    resolveAttachmentKey(state.composerAttachmentMoves, key, moveSeq) === key &&
    state.openTabs.some((candidate) => sameTab(candidate, tab.engine, tab.sessionId, tab.workspacePath));
}

export function BriefPanel({ workspace, sessionId, profile, supportsImages, onInsert, onClose }: BriefPanelProps) {
  const { t } = useTranslation("vandBrief");
  const tab = useScopedSession();
  const chatKey = workspace && tab?.workspacePath === workspace && tab.sessionId === sessionId
    ? sessionKey(tab.engine, sessionId, workspace) : null;
  const activeAtRender = useChatStore((state) => state.active);
  const [moveSeq] = useState(() => useChatStore.getState().composerAttachmentMoves.seq);
  const open = useChatStore((state) => isOpenTarget(state, tab, chatKey, moveSeq));
  const attachments = useChatStore((state) => chatKey !== null
    ? state.composerAttachments[chatKey] ?? EMPTY_ATTACHMENTS : EMPTY_ATTACHMENTS);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const sequence = useRef(0);
  const operation = useRef<AbortController>();
  const savedImages = useRef(new WeakMap<BriefImage, string>());
  const live = useRef({ chatKey, workspace, account: profile.email, supportsImages, onInsert });
  const [selection, setSelection] = useState<Selection[]>([]);
  const [problems, setProblems] = useState<FileProblem[]>([]);
  const [overLimit, setOverLimit] = useState(false);
  const [requirement, setRequirement] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<"reading" | "saving">();
  const [insertError, setInsertError] = useState<"saveFailed" | "unavailable">();
  const reviewing = draft !== null;
  const hasImages = selection.some(({ file }) => file.kind === "image");
  const blockedImages = hasImages && !supportsImages;

  useLayoutEffect(() => {
    live.current = { chatKey, workspace, account: profile.email, supportsImages, onInsert };
  });
  useLayoutEffect(() => () => operation.current?.abort(), []);

  function start(action: "reading" | "saving") {
    const controller = new AbortController();
    operation.current = controller;
    setBusy(action);
    setInsertError(undefined);
    return controller;
  }

  function finish(controller: AbortController) {
    if (!controller.signal.aborted) {
      operation.current = undefined;
      setBusy(undefined);
    }
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const list = event.currentTarget.files;
    if (operation.current || reviewing || !open || !list?.length) return;
    const count = Math.min(list.length, MAX_FILES - selection.length);
    const picked = Array.from({ length: count }, (_, index) => list[index]);
    setOverLimit(count < list.length);
    event.currentTarget.value = "";
    const controller = start("reading");
    const accepted: Selection[] = [];
    const rejected: FileProblem[] = [];
    try {
      for (const file of picked) {
        const result = await readBriefFile(file, t("pathReplacement"), controller.signal);
        if (controller.signal.aborted) return;
        if ("issue" in result) rejected.push({ name: displayName(file.name), issue: result.issue });
        else accepted.push({ id: ++sequence.current, file: result.file });
      }
      setSelection((current) => [...current, ...accepted]);
      setProblems(rejected);
    } finally {
      finish(controller);
    }
  }

  function generate() {
    if (operation.current || !open || blockedImages || !requirement.trim()) return;
    setDraft(formatBrief(requirement, selection.map(({ file }) => file), {
      goal: t("goal"), constraints: t("constraints"), constraintsPlaceholder: t("constraintsPlaceholder"),
      acceptance: t("acceptance"), acceptancePlaceholder: t("acceptancePlaceholder"), references: t("references"),
      images: t("images"), excerpt: t("excerpt"), truncated: t("truncated"), pathReplacement: t("pathReplacement"),
    }));
    editor.current?.focus({ preventScroll: true });
  }

  async function insert() {
    if (operation.current || !open || blockedImages || !draft?.trim() || chatKey === null || tab === null) return;
    const text = draft.trim();
    const images = selection.map(({ file }) => file).filter((file): file is BriefImage => file.kind === "image");
    const controller = start("saving");
    editor.current?.focus({ preventScroll: true });

    function target() {
      const state = useChatStore.getState();
      const current = live.current;
      const active = state.active;
      const sameActive = activeAtRender === null ? active === null : active !== null &&
        sameTab(active, activeAtRender.engine, activeAtRender.sessionId, activeAtRender.workspacePath);
      // A move or retirement during the save invalidates this panel. Its
      // parent will reopen with a callback for the new conversation.
      return !controller.signal.aborted && sameActive && current.chatKey === chatKey &&
        current.workspace === workspace && current.account === profile.email &&
        (!images.length || current.supportsImages) && isOpenTarget(state, tab, chatKey, moveSeq) ? state : null;
    }

    try {
      if (!target()) {
        setInsertError("unavailable");
        return;
      }
      const added: ComposerAttachments = { images: [], previews: {}, error: null };
      for (const file of images) {
        let path = savedImages.current.get(file);
        if (!path) {
          path = await ipc.savePastedImage(file.url.slice(file.url.indexOf(",") + 1), file.extension);
          if (!path) throw new Error("No attachment path returned");
          savedImages.current.set(file, path);
        }
        if (controller.signal.aborted) return;
        if (!target()) {
          setInsertError("unavailable");
          return;
        }
        added.images.push(path);
        added.previews[path] = { url: file.url, name: file.name, size: file.size };
      }

      const state = target();
      if (!state) {
        if (!controller.signal.aborted) setInsertError("unavailable");
        return;
      }
      if (added.images.length) {
        state.setComposerAttachments(chatKey, mergeAttachments(state.composerAttachments[chatKey] ?? EMPTY_ATTACHMENTS, added));
      }
      live.current.onInsert(text);
    } catch {
      if (!controller.signal.aborted) setInsertError("saveFailed");
    } finally {
      finish(controller);
    }
  }

  function close() {
    operation.current?.abort();
    onClose();
  }

  const shownImages = attachments.images.slice(0, MAX_FILES);
  return (
    <div className="vand-brief">
      <section className="brief-files" aria-labelledby={id + "-files"}>
        <div className="brief-heading">
          <h3 id={id + "-files"}>{t("attachments")}</h3>
          {!reviewing && <button type="button" disabled={!open || Boolean(busy) || selection.length >= MAX_FILES}
            onClick={() => input.current?.click()}>{t("pick")}</button>}
        </div>
        <input ref={input} type="file" multiple accept={FILE_ACCEPT} hidden onChange={(event) => void choose(event)} />
        {!reviewing && <p className="brief-note">{t("formats")}</p>}
        {(hasImages || attachments.images.length > 0 || !supportsImages) &&
          <p className="brief-note">{t(supportsImages ? "readyImages" : "unsupportedImages")}</p>}
        {selection.length > 0 && <ul className="brief-file-list">
          {selection.map(({ id, file }) => <li key={id} className="brief-file">
            <div className="brief-file-heading">
              <bdi>{file.name}</bdi>
              {!reviewing && <button className="brief-remove" type="button" disabled={Boolean(busy)}
                onClick={() => {
                  setSelection((current) => current.filter((item) => item.id !== id));
                  setOverLimit(false);
                }}>{t("remove", { name: file.name })}</button>}
            </div>
            {file.kind === "image" ? <img src={file.url} alt={file.name} /> : <details>
              <summary>{t("previewExcerpt")}</summary>
              <pre>{file.text}</pre>
              {file.truncated && <p className="brief-note">{t("truncated")}</p>}
            </details>}
          </li>)}
        </ul>}
        {shownImages.length > 0 && <details>
          <summary>{t("existing", { count: attachments.images.length })}</summary>
          <div className="brief-existing">
            {shownImages.map((path) => {
              const preview = attachments.previews[path];
              const name = displayName(preview?.name || path);
              return <figure key={path}>
                {preview && isRasterPreview(preview.url) && <img src={preview.url} alt="" />}
                <figcaption><bdi>{name}</bdi></figcaption>
              </figure>;
            })}
          </div>
          {attachments.images.length > shownImages.length && <p className="brief-note">
            {t("extraImages", { count: attachments.images.length - shownImages.length })}
          </p>}
        </details>}
        {(overLimit || problems.length > 0) && <div role="alert" className="brief-problem">
          {overLimit && <p>{t("limit")}</p>}
          {problems.map(({ name, issue }, index) => <p key={index}><bdi>{name}</bdi>{name && " · "}{t(issue)}</p>)}
        </div>}
      </section>

      <div className="brief-editor">
        <label htmlFor={id}>{t(reviewing ? "draft" : "requirement")}</label>
        {reviewing && <p id={id + "-help"} className="brief-note">{t("draftHelp")}</p>}
        <textarea ref={editor} id={id} value={draft ?? requirement} rows={reviewing ? 9 : 4}
          aria-describedby={reviewing ? id + "-help" : undefined} readOnly={busy === "saving"}
          maxLength={reviewing ? undefined : 6_000} placeholder={reviewing ? undefined : t("requirementPlaceholder")}
          onChange={(event) => reviewing ? setDraft(event.currentTarget.value) : setRequirement(event.currentTarget.value)} />
        <p className="brief-note">{t("draftOnly")}</p>
        {busy && <p className="brief-note" role="status">{t(busy)}</p>}
        {(!open || insertError) && <p role="alert" className="brief-problem">{t(!open ? "unavailable" : insertError!)}</p>}
      </div>
      <div className="brief-actions">
        <button type="button" onClick={close}>{t("cancel")}</button>
        {reviewing ? <>
          <button type="button" disabled={Boolean(busy)} onClick={() => {
            setDraft(null);
            setInsertError(undefined);
            editor.current?.focus({ preventScroll: true });
          }}>{t("back")}</button>
          <button className="brief-primary" type="button" disabled={!open || Boolean(busy) || blockedImages || !draft.trim()}
            onClick={() => void insert()}>{t("insert")}</button>
        </> : <button className="brief-primary" type="button" disabled={!open || Boolean(busy) || blockedImages || !requirement.trim()}
          onClick={generate}>{t("generate")}</button>}
      </div>
    </div>
  );
}

