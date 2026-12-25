import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { useTranslation } from "react-i18next";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check";
import { Collapsible } from "@/components/application/collapsible/collapsible";
import {
  SettingsCard,
  SettingsRow,
  SettingsSectionLabel,
  useSettingsAnchorFlash,
} from "@/components/application/settings/settings-rows";
import { Button } from "@/components/base/buttons/button";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { TextArea } from "@/components/base/input/textarea";
import { Select, SelectItem } from "@/components/base/select/select";
import { Switch } from "@/components/base/switch/switch";
import { ConfirmDialog } from "@/components/dialogs";
import { cx } from "@/utils/cx";
import {
  getBugEntries,
  subscribeBugs,
  clearBugEntries,
  type BugEntry,
} from "./journal";
import {
  sendFeedback,
  getConsent,
  setConsent,
  subscribeConsent,
  useFeedbackAccount,
} from "./service";
import "./feedback.copy";
import "./feedback.css";

type Category = "bug" | "suggestion" | "other";
type SendError = "auth" | "invalid" | "limited" | "network";
const categories: readonly Category[] = ["bug", "suggestion", "other"];
const messageLimit = 2000;

function entryKey(entry: BugEntry): string {
  return JSON.stringify([entry.source, entry.kind, entry.location, entry.version, entry.platform]);
}

function BugSummary({ entry }: { entry: BugEntry }) {
  const { t, i18n } = useTranslation("vandFeedback");
  const fields = [
    ["source", t(`sources.${entry.source}`)],
    ["kind", entry.kind],
    ["location", entry.location],
    ["version", entry.version],
    ["platform", t(`platforms.${entry.platform}`)],
    ["count", String(entry.count)],
  ];
  return (
    <dl className="vand-feedback__summary text-body-2-regular">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>{value || "—"}</dd>
        </div>
      ))}
      {(["firstAt", "lastAt"] as const).map((field) => {
        const date = new Date(entry[field]);
        return (
          <div key={field}>
            <dt>{t(field)}</dt>
            <dd>
              {Number.isFinite(date.getTime()) ? (
                <time dateTime={entry[field]}>{date.toLocaleString(i18n.language)}</time>
              ) : t("unknownTime")}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function FeedbackSection() {
  const { t } = useTranslation("vandFeedback");
  const loggedIn = useFeedbackAccount();
  const consent = useSyncExternalStore(subscribeConsent, getConsent);
  const snapshot = useSyncExternalStore(subscribeBugs, getBugEntries);
  const entries = useMemo(() => [...snapshot].sort((a, b) => (
    (Date.parse(b.lastAt) || 0) - (Date.parse(a.lastAt) || 0)
  )), [snapshot]);
  const [category, setCategory] = useState<Category>("bug");
  const [message, setMessage] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selectedEntry = entries.find((entry) => entryKey(entry) === selectedKey);
  const previewEntry = selectedEntry ?? entries[0];
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState<number | null>(null);
  const [sendError, setSendError] = useState<SendError | null>(null);
  const [consentFailed, setConsentFailed] = useState(false);
  const [clearNotice, setClearNotice] = useState<"cleared" | "clearFailed" | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const messageFlashing = useSettingsAnchorFlash("message");
  const diagnosticFlashing = useSettingsAnchorFlash("diagnostic");
  const messageLength = Array.from(message).length;
  const validMessage = message.trim().length > 0 && messageLength <= messageLimit;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    // A removed record must require a new opt-in if the same error occurs again.
    if (selectedKey !== null && !selectedEntry) setSelectedKey(null);
  }, [selectedKey, selectedEntry]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!loggedIn) {
      setSendError("auth");
      return;
    }
    if (!validMessage) {
      setSendError("invalid");
      return;
    }
    inFlight.current = true;
    setSending(true);
    setReceipt(null);
    setSendError(null);
    try {
      const id = await sendFeedback({
        category,
        message: message.trim(),
        ...(selectedEntry ? { diagnostic: { ...selectedEntry } } : {}),
      });
      if (!mounted.current) return;
      setReceipt(id);
      setMessage("");
      setSelectedKey(null);
    } catch (error) {
      if (!mounted.current) return;
      const code = error instanceof Error ? error.message : "network";
      setSendError(code === "auth" || code === "invalid" || code === "limited" ? code : "network");
    } finally {
      inFlight.current = false;
      if (mounted.current) setSending(false);
    }
  }

  function changeConsent(value: boolean) {
    if (value && !loggedIn) return;
    setConsentFailed(!setConsent(value));
  }

  function clear() {
    try {
      clearBugEntries();
      setSelectedKey(null);
      setClearNotice("cleared");
    } catch {
      setClearNotice("clearFailed");
    } finally {
      setConfirmClear(false);
    }
  }

  return (
    <div className="vand-feedback text-body-regular">
      <div className="vand-feedback__privacy">
        <ShieldCheck className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
        <div>
          <p className="text-body-medium">{t("privacy")}</p>
          <p className="text-body-2-regular text-text-warning-primary">{t("sensitive")}</p>
        </div>
      </div>
      {!loggedIn && (
        <p role="status" className="text-body-2-regular text-text-secondary">
          {t("loginRequired")}
        </p>
      )}

      <form aria-label={t("formTitle")} aria-busy={sending} noValidate onSubmit={(event) => void submit(event)}>
        <SettingsCard>
          <SettingsRow anchor="category" label={t("category")}>
            <Select
              aria-label={t("category")}
              size="sm"
              selectedKey={category}
              isDisabled={sending}
              onSelectionChange={(key) => {
                if (categories.includes(key as Category)) setCategory(key as Category);
              }}
            >
              {categories.map((value) => (
                <SelectItem key={value} id={value}>{t(value)}</SelectItem>
              ))}
            </Select>
          </SettingsRow>
          <div
            data-setting-anchor="message"
            className={cx("vand-feedback__field", messageFlashing && "rounded-2lg ring-2 ring-inset ring-border-focus-ring")}
          >
            <TextArea
              label={t("message")}
              value={message}
              onChange={(value) => {
                setMessage(value);
                setSendError(null);
                setReceipt(null);
              }}
              isRequired
              isReadOnly={sending}
              validationBehavior="aria"
              isInvalid={messageLength > messageLimit || (message.length > 0 && !message.trim()) || sendError === "invalid"}
              placeholder={t("placeholder")}
              hint={t("messageHint")}
            />
            <p className="vand-feedback__count text-caption-1-regular">
              {t("characterCount", { count: messageLength })}
            </p>
            {message.length > 0 && !validMessage && (
              <p role="alert" className="vand-feedback__error text-body-2-regular">
                {t("invalidMessage")}
              </p>
            )}
          </div>
          <div
            data-setting-anchor="diagnostic"
            className={cx("vand-feedback__field", diagnosticFlashing && "rounded-2lg ring-2 ring-inset ring-border-focus-ring")}
          >
            <Checkbox
              isSelected={!!selectedEntry}
              isDisabled={entries.length === 0 || sending}
              onChange={(value) => {
                setSelectedKey(value && entries[0] ? entryKey(entries[0]) : null);
              }}
              hint={t(entries.length > 0 ? "attachHint" : "noDiagnostic")}
            >
              {t("attach")}
            </Checkbox>
            <Collapsible open={!!selectedEntry} seconds={0.2}>
              {previewEntry && (
                <section aria-label={t("preview")} className="vand-feedback__preview">
                  <h3 className="text-body-medium">{t("preview")}</h3>
                  <Select
                    aria-label={t("chooseDiagnostic")}
                    size="sm"
                    selectedKey={entryKey(previewEntry)}
                    isDisabled={sending || !selectedEntry}
                    onSelectionChange={(key) => setSelectedKey(String(key))}
                  >
                    {entries.map((entry) => (
                      <SelectItem key={entryKey(entry)} id={entryKey(entry)} textValue={entry.kind}>
                        {t("diagnosticOption", {
                          kind: entry.kind,
                          source: t(`sources.${entry.source}`),
                          time: entry.lastAt,
                          location: entry.location,
                        })}
                      </SelectItem>
                    ))}
                  </Select>
                  <BugSummary entry={previewEntry} />
                </section>
              )}
            </Collapsible>
          </div>
        </SettingsCard>
        <div className="vand-feedback__actions">
          <Button type="submit" disabled={sending || !loggedIn || !validMessage}>
            {t(sending ? "sending" : "send")}
          </Button>
        </div>
        <div role="status" className="text-body-2-medium text-text-primary">
          {receipt !== null && t("receipt", { id: receipt })}
        </div>
        {sendError && (
          <p role="alert" className="vand-feedback__error text-body-2-regular">
            {t(`errors.${sendError}`)}
          </p>
        )}
      </form>

      <section aria-label={t("autoSend")} className="vand-feedback__group">
        <SettingsCard>
          <SettingsRow anchor="autoSend" label={t("autoSend")}>
            <Switch
              aria-label={t("autoSend")}
              isSelected={consent}
              isDisabled={!loggedIn && !consent}
              onChange={changeConsent}
            />
          </SettingsRow>
          <div className="vand-feedback__field text-body-2-regular text-text-secondary">
            <p>{t("autoSendHint")}</p>
            <p>{t("statisticsScope")}</p>
            <p role="status">{t(consent ? "autoSendOn" : "autoSendOff")}</p>
            {consentFailed && <p role="alert" className="vand-feedback__error">{t("consentFailed")}</p>}
          </div>
        </SettingsCard>
      </section>

      <section aria-label={t("journal")} className="vand-feedback__group">
        <div className="vand-feedback__journal-header">
          <SettingsSectionLabel anchor="journal">{t("journal")}</SettingsSectionLabel>
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={entries.length === 0 || sending}
            onClick={() => setConfirmClear(true)}
          >
            {t("clear")}
          </Button>
        </div>
        <p className="text-body-2-regular text-text-secondary">{t("journalHint")}</p>
        {entries.length === 0 ? <p className="text-body-2-regular text-text-secondary">{t("emptyJournal")}</p> : (
          <ol className="vand-feedback__entries">
            {entries.map((entry) => (
              <li key={entryKey(entry)}><BugSummary entry={entry} /></li>
            ))}
          </ol>
        )}
        {clearNotice && (
          <p
            role={clearNotice === "clearFailed" ? "alert" : "status"}
            className={cx("text-body-2-regular", clearNotice === "clearFailed" && "vand-feedback__error")}
          >
            {t(clearNotice)}
          </p>
        )}
      </section>
      {confirmClear && (
        <ConfirmDialog
          danger
          message={t("clearConfirm")}
          confirmLabel={t("clear")}
          onConfirm={clear}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
