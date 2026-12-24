import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cx } from "@/utils/cx";
import { CHANGELOG_DATA, changelogEntryFor, type ChangelogEntry } from "@/version/changelog";
import { useReleaseNotesTabStore } from "./notes-tab";

type ChangelogPart = { lang: "zh" | "en" | "ko"; text: string };

/**
 * Resolve content to display in the active UI language order.
 */
function resolveChangelogContent(
  entry: ChangelogEntry,
  language?: string,
): ChangelogPart[] {
  const primary = language?.toLowerCase().split("-")[0];
  const order: ChangelogPart["lang"][] = primary === "zh" ? ["zh", "en"]
    : primary === "ko" ? ["ko", "en", "zh"] : ["en", "zh"];
  return order.flatMap((lang) => {
    const text = entry.content[lang];
    return text ? [{ lang, text }] : [];
  });
}

function ChangelogMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        h1: ({ children }) => (
          <h4 className="pt-1 pb-1 text-body-medium text-text-primary">{children}</h4>
        ),
        p: ({ children }) => <p className="py-0.5 text-body-regular text-text-primary">{children}</p>,
        ul: ({ children }) => (
          <ul className="flex list-disc flex-col gap-1 py-1 pl-5 text-body-regular text-text-primary marker:text-text-tertiary">
            {children}
          </ul>
        ),
        li: ({ children }) => <li className="pl-0.5">{children}</li>,
        strong: ({ children }) => (
          <strong className="font-semibold text-text-primary">{children}</strong>
        ),
        code: ({ children }) => (
          <code className="rounded-sm bg-background-tertiary-default px-1 py-0.5 font-mono text-[0.85em] text-text-primary">
            {children}
          </code>
        ),
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

function localEntryFor(version?: string): ChangelogEntry | undefined {
  return version ? changelogEntryFor(version) : CHANGELOG_DATA[0];
}

function ReleaseBody({ parts }: { parts: ChangelogPart[] }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto flex w-full max-w-[52rem] flex-col gap-4">
        {parts.length === 0 ? (
          <p className="text-body-regular text-text-secondary">{t("settings.updateNotesEmpty")}</p>
        ) : (
          parts.map((part, index) => (
            <div
              key={part.lang}
              lang={part.lang === "zh" ? "zh-CN" : part.lang}
              className={cx(index > 0 && "border-t border-separator-border pt-3")}
            >
              <ChangelogMarkdown text={part.text} />
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function ReleaseNotesPane() {
  const { i18n, t } = useTranslation();
  const unreadVersion = useReleaseNotesTabStore((state) => state.unreadVersion);
  const local = useMemo(() => localEntryFor(unreadVersion), [unreadVersion]);
  const parts = local ? resolveChangelogContent(local, i18n.language) : [];

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background-primary-default">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-separator-border px-4">
        <h1 className="text-title-3-medium text-text-primary">
          {local ? t("changelog.releaseTitle", { version: local.version }) : t("commands.openReleaseNotes")}
        </h1>
        {local && unreadVersion && <span>{t("changelog.newVersion")}</span>}
      </div>
      <ReleaseBody parts={parts} />
    </div>
  );
}
