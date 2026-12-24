import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFilesStore } from "@/features/files/store";
import { resolveFile } from "@/features/vand/navigate/navigation";
import { cx } from "@/utils/cx";
import type { TerminalDiagnostic } from "./diagnostics";
import { useTerminalStore } from "./store";
import "./diagnostics.copy";

type OpenError = "outsideWorkspace" | "notFile" | "fileError";

export function TerminalDiagnosticsPanel({ id, sessionId, workspace, rows, onClear }: {
  id: string;
  sessionId: string;
  workspace: string;
  rows: readonly TerminalDiagnostic[];
  onClear: () => void;
}) {
  const { t } = useTranslation("terminalDiagnostics");
  const requestRef = useRef<object | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<OpenError | null>(null);
  useLayoutEffect(() => () => { requestRef.current = null; }, []);

  async function openDiagnostic(row: TerminalDiagnostic) {
    if (requestRef.current) return;
    const request = {};
    requestRef.current = request;
    const current = () => {
      const terminal = useTerminalStore.getState();
      return requestRef.current === request && terminal.open && terminal.activeByWorkspace[workspace] === sessionId;
    };
    setChecking(true);
    setError(null);
    try {
      const file = await resolveFile(workspace, { relative: row.relative, line: row.line });
      if (!current()) return;
      if (file.error) {
        setError(file.error);
        return;
      }
      await useFilesStore.getState().openFile(file.path, { from: row.line, to: row.line });
    } catch {
      if (current()) setError("fileError");
    } finally {
      if (requestRef.current === request) {
        requestRef.current = null;
        setChecking(false);
      }
    }
  }

  function clear() {
    requestRef.current = null;
    setChecking(false);
    setError(null);
    onClear();
  }

  return (
    <section
      id={id}
      aria-labelledby={id + "-title"}
      className="flex min-h-0 max-h-[45%] shrink-0 flex-col border-t border-separator-border bg-background-full text-caption-1-regular"
    >
      <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-separator-border px-3">
        <h2 id={id + "-title"} className="truncate text-caption-1-medium text-text-primary">{t("title")}</h2>
        <button
          type="button"
          aria-disabled={!rows.length}
          onClick={rows.length ? clear : undefined}
          className="shrink-0 rounded px-1.5 text-text-secondary outline-none hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring aria-disabled:opacity-50"
        >
          {t("clear")}
        </button>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {checking && <p role="status" className="px-3 py-1 text-text-secondary">{t("checking")}</p>}
        {error && <p role="alert" className="px-3 py-1 text-text-error-primary">{t(error)}</p>}
        {!rows.length ? (
          <p className="px-3 py-1 text-text-secondary">{t("empty")}</p>
        ) : (
          <ul>
            {rows.map((row) => {
              const location = row.relative + ":" + row.line + (row.column === undefined ? "" : ":" + row.column);
              return (
                <li key={row.key}>
                  <button
                    type="button"
                    aria-disabled={checking}
                    onClick={() => void openDiagnostic(row)}
                    className="flex w-full flex-col gap-0.5 px-3 py-1 text-left outline-none hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-border-focus-ring"
                  >
                    <span className="flex w-full min-w-0 items-baseline gap-2">
                      <span className={cx("shrink-0", row.severity === "error" ? "text-text-error-primary" : "text-text-warning-primary")}>
                        {t(row.severity)}
                      </span>
                      <span className="truncate font-mono text-text-primary" title={location}>{location}</span>
                    </span>
                    <span dir="auto" className="w-full truncate text-text-secondary" title={row.message}>{row.message}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
