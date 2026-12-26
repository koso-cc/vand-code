import { useState } from "react";
import { useTranslation } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import Eye from "lucide-react/dist/esm/icons/eye";
import Palette from "lucide-react/dist/esm/icons/palette";
import PencilLine from "lucide-react/dist/esm/icons/pencil-line";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw";
import Save from "lucide-react/dist/esm/icons/save";
import Search from "lucide-react/dist/esm/icons/search";
import { Select, SelectItem } from "@/components/base/select/select";
import TextCursorInput from "lucide-react/dist/esm/icons/text-cursor-input";
import WrapText from "lucide-react/dist/esm/icons/wrap-text";
import { ActionFeedbackIcon, type ActionFeedback } from "@/components/base/action-feedback";
import { Button } from "@/components/base/buttons/button";
import { isWeb } from "@/lib/platform";
import { useVandProfile } from "@/features/vand/VandAccount";
import type { Asset } from "@/features/vand/canvas/studio";
import type { EditorViewMode } from "./editor-view-mode";
import { cx } from "@/utils/cx";
import "./editor-completion.copy";
import "@/features/vand/canvas/studio-copy";

const CANVAS_MEDIA_EXT = /\.(?:png|jpe?g|webp|mp4|mp3|wav)$/i;

export function FileEditorHeader({
  path,
  name,
  encoding,
  decodeError,
  truncated,
  encodingChangeDisabled,
  onEncodingChange,
  dirty,
  readOnly,
  canPreview,
  isMarkdown,
  isHtml,
  viewMode,
  onViewModeChange,
  reloadFeedback,
  onReloadPreview,
  saving,
  onSave,
  searchOpen,
  onToggleSearch,
  wordWrap,
  onToggleWordWrap,
  completionEnabled,
  onToggleCompletion,
  onQuoteSelection,
  quoteBlockedReason,
}: {
  path: string;
  name: string;
  encoding: "utf-8" | "gbk";
  decodeError: boolean;
  truncated: boolean;
  encodingChangeDisabled: boolean;
  onEncodingChange: (encoding: "utf-8" | "gbk") => void;
  dirty: boolean;
  readOnly: boolean;
  /** File kinds with a rendered preview (Markdown anywhere, HTML on desktop)
   *  get the 编辑 / 预览 toggle. */
  canPreview: boolean;
  /** Markdown preview additionally owns the find-bar toggle (⌘F). */
  isMarkdown: boolean;
  /** HTML preview owns the reload button. */
  isHtml: boolean;
  viewMode: EditorViewMode;
  onViewModeChange: (mode: EditorViewMode) => void;
  reloadFeedback: ActionFeedback;
  onReloadPreview: () => void;
  saving: boolean;
  onSave: () => void;
  /** Markdown preview find bar visibility / toggle (⌘F). */
  searchOpen: boolean;
  onToggleSearch: () => void;
  wordWrap: boolean;
  onToggleWordWrap: () => void;
  completionEnabled?: boolean;
  onToggleCompletion?: () => void;
  onQuoteSelection?: () => void;
  /** Why quoting is unavailable right now; the button stays hoverable to show it. */
  quoteBlockedReason?: string;
}) {
  const { t } = useTranslation();
  const { t: completionText } = useTranslation("vandEditorCompletion");
  const { t: canvasText } = useTranslation("vandCanvas");
  const vandProfile = useVandProfile();
  const [sendingToCanvas, setSendingToCanvas] = useState(false);
  const canSendToCanvas = !isWeb && Boolean(vandProfile) && CANVAS_MEDIA_EXT.test(name);

  const handleSendToCanvas = async () => {
    if (!vandProfile || sendingToCanvas) return;
    setSendingToCanvas(true);
    try {
      const asset = await invoke<Asset>("vand_media_import_workspace_file", {
        email: vandProfile.email,
        path,
      });
      window.dispatchEvent(new CustomEvent<Asset>("vand:canvas-import-asset", { detail: asset }));
    } catch {
      // Non-fatal: unsupported/invalid media files stay in the editor.
    } finally {
      setSendingToCanvas(false);
    }
  };

  return (
    <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-button-default px-3 py-1">
      <span className="min-w-0 flex-[1_1_8rem] truncate text-body-medium text-text-primary" title={path}>
        {name}
      </span>
      {decodeError && (
        <span className="shrink-0 text-caption-1-regular text-text-error-primary">
          {t("files.encodingDecodeError")}
        </span>
      )}
      {dirty && (
        <span className="shrink-0 rounded-sm bg-badge-neutral-background px-1.5 py-0.5 text-caption-1-medium text-text-secondary">
          {t("files.unsavedChanges")}
        </span>
      )}
      {truncated && (
        <span className="shrink-0 text-caption-1-regular text-text-tertiary">
          {t("files.fileTruncated")}
        </span>
      )}
      <Select
        aria-label={t("files.encoding")}
        selectedKey={encoding}
        onSelectionChange={(key) => {
          if (key === "utf-8" || key === "gbk") onEncodingChange(key);
        }}
        isDisabled={encodingChangeDisabled}
        size="sm"
        className="w-[100px] shrink-0"
        triggerClassName="h-6 rounded-md px-2 py-0 text-caption-1-medium shadow-none"
        popoverClassName="w-[140px]"
      >
        <SelectItem id="utf-8">UTF-8</SelectItem>
        <SelectItem id="gbk">GBK</SelectItem>
      </Select>
      {onQuoteSelection && (
        <button
          type="button"
          onClick={quoteBlockedReason ? undefined : onQuoteSelection}
          aria-disabled={quoteBlockedReason ? true : undefined}
          title={quoteBlockedReason}
          className="shrink-0 rounded-lg border border-border-button-default px-2 py-0.5 text-caption-1-regular text-text-secondary hover:text-text-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:text-text-secondary"
        >
          {t("files.quoteSelection")}
        </button>
      )}
      {isHtml && viewMode === "preview" && (
        <button
          type="button"
          onClick={onReloadPreview}
          disabled={reloadFeedback === "running"}
          aria-label={t("common.refresh")}
          title={t("common.refresh")}
          className="flex h-6 shrink-0 items-center justify-center rounded-lg border border-border-button-default px-2 text-text-tertiary transition-colors duration-150 ease hover:text-text-primary"
        >
          <ActionFeedbackIcon
            icon={RefreshCw}
            feedback={reloadFeedback}
            spin
            iconClassName="size-3.5"
          />
        </button>
      )}
      {isMarkdown && viewMode === "preview" && (
        <button
          type="button"
          onClick={onToggleSearch}
          aria-label={t("files.markdown.searchToggle")}
          title={t("files.markdown.searchToggle")}
          aria-pressed={searchOpen}
          className={cx(
            "flex h-6 shrink-0 items-center justify-center rounded-lg border border-border-button-default px-2 transition-colors duration-150 ease",
            searchOpen
              ? "bg-background-tertiary-default text-text-primary"
              : "text-text-tertiary hover:text-text-primary",
          )}
        >
          <Search className="size-3.5" aria-hidden />
        </button>
      )}
      {canPreview && (
        <div className="flex shrink-0 items-center rounded-lg border border-border-button-default">
          <button
            type="button"
            onClick={() => onViewModeChange("edit")}
            className={cx(
              "flex h-6 items-center gap-1 rounded-l-lg px-2 text-caption-1-medium",
              viewMode === "edit"
                ? "bg-background-tertiary-default text-text-primary"
                : "text-text-tertiary hover:text-text-primary",
            )}
          >
            <PencilLine className="size-3" aria-hidden />
            {t("files.editMode")}
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange("preview")}
            className={cx(
              "flex h-6 items-center gap-1 rounded-r-lg px-2 text-caption-1-medium",
              viewMode === "preview"
                ? "bg-background-tertiary-default text-text-primary"
                : "text-text-tertiary hover:text-text-primary",
            )}
          >
            <Eye className="size-3" aria-hidden />
            {t("files.preview")}
          </button>
        </div>
      )}
      {viewMode === "edit" && (
        <Button
          variant="secondary"
          size="xs"
          iconOnly
          leadingIcon={WrapText}
          aria-label={t("files.wordWrap")}
          title={t("files.wordWrap")}
          aria-pressed={wordWrap}
          className={wordWrap ? "bg-background-tertiary-default text-text-primary" : "text-text-tertiary"}
          onClick={onToggleWordWrap}
        />
      )}
      {viewMode === "edit" && !readOnly && onToggleCompletion && (
        <Button
          variant="secondary"
          size="xs"
          iconOnly
          leadingIcon={TextCursorInput}
          aria-label={completionText("label")}
          title={completionText(completionEnabled ? "enabled" : "disabled")}
          aria-pressed={completionEnabled}
          className={completionEnabled ? "bg-background-tertiary-default text-text-primary" : "text-text-tertiary"}
          onClick={onToggleCompletion}
        />
      )}
      {canSendToCanvas && (
        <Button
          variant="secondary"
          size="xs"
          leadingIcon={Palette}
          disabled={sendingToCanvas}
          onClick={() => void handleSendToCanvas()}
        >
          {canvasText("sendToCanvas")}
        </Button>
      )}
      {!readOnly && (
        <Button
          variant="secondary"
          size="xs"
          leadingIcon={Save}
          disabled={!dirty || saving}
          onClick={() => void onSave()}
        >
          {t("files.saveFile")}
        </Button>
      )}
    </div>
  );
}
