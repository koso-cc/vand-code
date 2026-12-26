import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { mentionToken } from "@/components/application/ai-chat/file-tags";
import { useMentionIndexStore, type MentionEntry } from "@/components/application/ai-chat/mention-files";
import { dismissCenterSurfaces } from "@/features/chat/center-surfaces";
import { searchEntries } from "@/features/files/file-search";
import { useFilesStore } from "@/features/files/store";
import { useGitStore } from "@/features/git/store";
import { ipc, type FileIndexEntry } from "@/lib/ipc";
import type { Profile } from "../billing";
import { parseLocation, resolveFile, type Location } from "./navigation";
import { MAX_SEARCH_QUERY, projectHits, validSearchQuery, type ProjectHit, type SearchMode } from "./project-search";
import "./navigate.copy";
import "./navigate.css";

type NavigatePanelProps = {
  workspace: string;
  sessionId: string | null;
  profile: Profile;
  supportsImages: boolean;
  onInsert: (text: string) => void;
  onClose: () => void;
};

type Action = "open" | "reference" | "diff";
type ActionError = "outsideWorkspace" | "notFile" | "fileError" | "diffUnavailable" | "noDiff" | "diffError";
const modes = ["file", "content", "symbol"] as const;
type Mode = typeof modes[number];
type SearchState = { status: "loading" | "error" } | ({ status: "ready" } & ReturnType<typeof projectHits>);

export function NavigatePanel({ workspace, sessionId, onInsert, onClose }: NavigatePanelProps) {
  return <WorkspaceNavigatePanel key={JSON.stringify([workspace, sessionId])}
    workspace={workspace} onInsert={onInsert} onClose={onClose} />;
}

function toMentionEntry({ rel, isDir }: FileIndexEntry): MentionEntry {
  const nameStart = rel.lastIndexOf("/") + 1;
  return { rel, isDir, name: rel.slice(nameStart), depth: rel.split("/").length - 1, key: rel.toLowerCase(), nameStart };
}

function WorkspaceNavigatePanel({ workspace, onInsert, onClose }: Pick<NavigatePanelProps, "workspace" | "onInsert" | "onClose">) {
  const { t } = useTranslation("vandNavigate");
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<Mode>("file");
  const [query, setQuery] = useState("");
  const [working, setWorking] = useState<Action | null>(null);
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const [search, setSearch] = useState<SearchState | null>(null);
  const [selected, setSelected] = useState<ProjectHit | null>(null);
  const [localIndex, setLocalIndex] = useState<MentionEntry[] | null>(null);
  const [indexStatus, setIndexStatus] = useState<"loading" | "ready" | "error" | null>(null);
  const requestRef = useRef<object | null>(null);
  const searchRequest = useRef<object | null>(null);
  const indexRequest = useRef<Promise<MentionEntry[]> | null>(null);

  const fileMode = mode === "file";
  const parsed = parseLocation(workspace, fileMode ? query : "");
  const inputError = parsed.error;
  const noWorkspace = inputError === "noWorkspace";
  const location: Location | undefined = fileMode ? parsed.location : selected ?? undefined;
  const fileQuery = fileMode && location?.line === undefined ? location?.relative : undefined;
  const term = query.trim();
  const canSearch = mode !== "file" && !noWorkspace && validSearchQuery(mode, term);
  const sharedIndex = useMentionIndexStore((state) => state.byRoot[workspace]);
  const entries = localIndex ?? sharedIndex?.entries;
  const indexLoading = indexStatus === "loading" || (!localIndex && (!sharedIndex || sharedIndex.status === "loading"));
  const indexFailed = indexStatus === "error" || (!indexStatus && sharedIndex?.status === "error");

  useLayoutEffect(() => () => {
    requestRef.current = null;
    searchRequest.current = null;
    indexRequest.current = null;
  }, []);
  useEffect(() => { inputRef.current?.focus(); }, []);
  useLayoutEffect(() => { if (selected) openRef.current?.focus(); }, [selected]);
  const shouldLoadIndex = Boolean(fileQuery) && !localIndex && !indexStatus;
  useEffect(() => {
    if (shouldLoadIndex) useMentionIndexStore.getState().ensure(workspace);
  }, [shouldLoadIndex, workspace]);

  const { results, exact } = useMemo(() => {
    if (!fileQuery || !entries) return { results: [], exact: false };
    const files = entries.filter((entry) => !entry.isDir);
    const exact = files.some((entry) => entry.rel === fileQuery);
    const results = exact ? [] : searchEntries(files, workspace, workspace, fileQuery).slice(0, 8);
    return { results, exact };
  }, [entries, fileQuery, workspace]);
  const error = actionError ?? inputError;

  function clearSearch() {
    searchRequest.current = null;
    setSearch(null);
    setSelected(null);
    setActionError(null);
  }

  function changeMode(next: Mode) {
    if (next === mode) return;
    requestRef.current = null;
    setWorking(null);
    clearSearch();
    setMode(next);
    setQuery("");
    inputRef.current?.focus();
  }

  function selectPath(path: string) {
    setQuery(path);
    setActionError(null);
    inputRef.current?.focus();
  }

  function fetchIndex() {
    if (indexRequest.current) return indexRequest.current;
    setIndexStatus("loading");
    const pending = ipc.listFileIndex(workspace).then(
      (raw) => {
        const next = raw.map(toMentionEntry);
        if (indexRequest.current === pending) {
          indexRequest.current = null;
          setLocalIndex(next);
          setIndexStatus("ready");
        }
        return next;
      },
      (error: unknown) => {
        if (indexRequest.current === pending) {
          indexRequest.current = null;
          setIndexStatus("error");
        }
        throw error;
      },
    );
    indexRequest.current = pending;
    return pending;
  }

  async function runSearch(searchMode: SearchMode, refresh = false) {
    if (!canSearch || searchRequest.current || requestRef.current) return;
    const request = {};
    searchRequest.current = request;
    setSearch({ status: "loading" });
    setSelected(null);
    setActionError(null);
    try {
      if (typeof ipc.vandSearchCode === "function") {
        const nativeResult = await ipc.vandSearchCode(workspace, term, searchMode, 100);
        if (searchRequest.current === request) {
          setSearch({
            status: "ready",
            results: nativeResult.results.map((hit) => ({
              relative: hit.relative,
              line: hit.line,
              kind: hit.kind,
              preview: hit.preview,
            })),
            total: nativeResult.total,
            nativeLimitReached: nativeResult.limitReached,
          });
        }
        return;
      }
      const cached = localIndex ?? (sharedIndex?.status === "ready" ? sharedIndex.entries : null);
      const [canonicalRoot, index] = await Promise.all([
        ipc.grantScope(workspace),
        refresh || !cached ? fetchIndex() : cached,
      ]);
      if (searchRequest.current !== request) return;
      // Only explicit submission or refresh starts a native content search.
      const hits = await ipc.searchText(workspace, term);
      if (searchRequest.current === request) {
        setSearch({ status: "ready", ...projectHits(canonicalRoot, index, hits, searchMode, term) });
      }
    } catch {
      if (searchRequest.current === request) setSearch({ status: "error" });
    } finally {
      if (searchRequest.current === request) searchRequest.current = null;
    }
  }

  async function run(action: Action) {
    if (!location || requestRef.current) return;
    const request = {};
    requestRef.current = request;
    const current = () => requestRef.current === request;
    setWorking(action);
    setActionError(null);
    let failure: ActionError = "fileError";
    try {
      const file = await resolveFile(workspace, location);
      if (!current()) return;
      if (file.error) {
        setActionError(file.error);
        return;
      }
      switch (action) {
        case "open": {
          // The normal file-store entry point activates the center editor,
          // dismisses its competitors, and switches previews to source mode.
          const line = location.line ?? 1;
          void useFilesStore.getState().openFile(file.path, { from: line, to: line });
          onClose();
          return;
        }
        case "reference": {
          const token = mentionToken(file.path);
          const reference = !token.startsWith('@"') && token.slice(1).includes("@")
            ? '@"' + token.slice(1) + '"' : token;
          onInsert(location.line === undefined ? reference : t("lineReference", { reference, line: location.line }));
          return;
        }
        case "diff": {
          failure = "diffError";
          // Git status paths are relative to the repository, which may be
          // above the workspace. Only use a repository rooted here.
          const repositories = await ipc.gitRepositorySummaries([file.root]);
          if (!current()) return;
          if (!repositories.some((repository) => repository.path === file.root)) {
            setActionError("diffUnavailable");
            return;
          }
          const status = await ipc.gitStatus(file.root);
          if (!current()) return;
          const matches = (entry: { path: string }) => entry.path === file.relative;
          const unstaged = status.unstaged.some(matches) || status.untracked.some(matches);
          if (!unstaged && !status.staged.some(matches)) {
            setActionError("noDiff");
            return;
          }
          dismissCenterSurfaces();
          useGitStore.getState().openDiff(file.root, { file: file.relative, staged: !unstaged });
          onClose();
        }
      }
    } catch {
      if (current()) setActionError(failure);
    } finally {
      if (current()) {
        requestRef.current = null;
        setWorking(null);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mode === "file") void run("open");
    else void runSearch(mode);
  }

  return (
    <form className="vand-navigate" onSubmit={submit}>
      <div className="vand-navigate-modes" role="group" aria-label={t("searchMode")}>
        {modes.map((value) => (
          <button key={value} type="button" aria-pressed={mode === value} onClick={() => changeMode(value)}>
            {t(value)}
          </button>
        ))}
      </div>
      <label htmlFor={inputId}>{t(fileMode ? "location" : mode === "content" ? "contentQuery" : "symbolQuery")}</label>
      <input
        id={inputId}
        ref={inputRef}
        value={query}
        placeholder={t(fileMode ? "placeholder" : mode === "symbol" ? "symbolExample" : "contentExample")}
        aria-describedby={inputId + "-hint"}
        aria-invalid={!noWorkspace && (inputError !== undefined || !fileMode && !!term && !canSearch)}
        spellCheck={false}
        autoComplete="off"
        readOnly={working !== null}
        disabled={noWorkspace}
        maxLength={fileMode ? undefined : MAX_SEARCH_QUERY}
        onChange={(event) => {
          setQuery(event.target.value);
          clearSearch();
        }}
      />
      <p id={inputId + "-hint"} className="vand-navigate-hint">{t(fileMode ? "hint" : "searchReadHint")}</p>
      {mode === "symbol" && <p className="vand-navigate-hint">{t("symbolHint")}</p>}
      {mode === "symbol" && term && !canSearch && !noWorkspace && (
        <p className="vand-navigate-error" role="alert">{t("invalidSymbol")}</p>
      )}
      <div className="vand-navigate-actions">
        {fileMode ? (
          <button type="button" disabled={noWorkspace || indexStatus === "loading" || working !== null}
            onClick={() => void fetchIndex().catch(() => {})}>{t("refreshIndex")}</button>
        ) : <>
          <button type="submit" className="vand-navigate-open"
            disabled={!canSearch || search?.status === "loading" || working !== null}>{t("search")}</button>
          {search && <button type="button" disabled={search.status === "loading" || working !== null}
            onClick={() => void runSearch(mode, true)}>{t("refreshSearch")}</button>}
        </>}
      </div>
      {results.length > 0 && (
        <ul className="vand-navigate-results" aria-label={t("results")}>
          {results.map((entry) => (
            <li key={entry.rel}>
              <button type="button" title={entry.rel} disabled={working !== null} onClick={() => selectPath(entry.rel)}>
                {entry.rel}
              </button>
            </li>
          ))}
        </ul>
      )}
      {fileMode && (fileQuery || indexStatus === "loading") && indexLoading && !indexFailed && (
        <p className="vand-navigate-hint" role="status">{t("indexing")}</p>
      )}
      {fileQuery && !indexLoading && !indexFailed && !exact && !results.length && (
        <p className="vand-navigate-hint" role="status">{t("noMatches")}</p>
      )}
      {fileMode && indexFailed && (
        <p className="vand-navigate-hint" role="status">{t("indexError")}</p>
      )}
      {fileMode && indexStatus === "ready" && (
        <p className="vand-navigate-hint" role="status">{t("indexRefreshed")}</p>
      )}
      {search?.status === "loading" && <p className="vand-navigate-hint" role="status">{t("searching")}</p>}
      {search?.status === "error" && <p className="vand-navigate-error" role="alert">{t("searchError")}</p>}
      {search?.status === "ready" && <>
        <p className="vand-navigate-hint" role="status">
          {search.total ? t("resultCount", { shown: search.results.length, total: search.total }) : t("noSearchMatches")}
          {" "}{search.nativeLimitReached && t("nativeLimit")}
        </p>
        {search.results.length > 0 && (
          <ul className="vand-navigate-results vand-navigate-hits" aria-label={t("searchResults")}>
            {search.results.map((hit) => {
              const path = hit.relative + ":" + hit.line;
              return <li key={path}>
                <button type="button" title={hit.preview ? `${path} — ${hit.preview}` : path} aria-pressed={selected === hit} disabled={working !== null}
                  onClick={() => { setSelected(hit); setActionError(null); }}>
                  <span>{path}</span>
                  {hit.kind !== "match" && <small>{t(hit.kind)}</small>}
                </button>
              </li>;
            })}
          </ul>
        )}
      </>}
      {(fileMode || search?.status === "ready" && search.total > 0) && <div className="vand-navigate-actions">
        <button ref={openRef} type={fileMode ? "submit" : "button"} className="vand-navigate-open" disabled={!location || working !== null}
          onClick={fileMode ? undefined : () => void run("open")}>{t("open")}</button>
        <button type="button" disabled={!location || working !== null} onClick={() => void run("reference")}>{t("reference")}</button>
        <button type="button" disabled={!location || working !== null} onClick={() => void run("diff")}>{t("diff")}</button>
      </div>}
      {working && <p className="vand-navigate-hint" role="status">{t("checking")}</p>}
      {error && <p className="vand-navigate-error" role="alert">{t(error)}</p>}
    </form>
  );
}

