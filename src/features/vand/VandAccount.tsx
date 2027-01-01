import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, ArrowUpRight, LoaderCircle } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { invoke as transportInvoke } from "@/lib/transport";
import { isWeb, openExternal } from "@/lib/platform";
import { APP_VERSION } from "@/version/app-version";
import type { Profile } from "./billing";
import { AccountCenter } from "./AccountCenter";
import { VAND_HOME_URL } from "./links";
import { connectFeedback } from "./feedback/service";
import "./copy";
import "./vand.css";

type AccountSession = {
  profile: Profile;
  updateProfile: (profile: Profile | null) => void;
};

const Account = createContext<AccountSession | null>(null);

export function useVandProfile() {
  return useContext(Account)?.profile ?? null;
}

function LoginArt() {
  return <aside className="vc-art" aria-hidden="true">
    <div className="vc-brand"><img src="/app-icon.png" alt="" />V& Code</div>
    <svg viewBox="0 0 720 960" preserveAspectRatio="xMidYMid slice" focusable="false">
      <defs>
        <linearGradient id="strand" x1="0" x2="1" y1="0.3" y2="0.2">
          <stop stopColor="#5467bd"/><stop offset=".32" stopColor="#89acff"/><stop offset=".56" stopColor="#e6f9ff"/>
          <stop offset=".78" stopColor="#76b4ff"/><stop offset="1" stopColor="#867bff"/>
        </linearGradient>
      </defs>
      {Array.from({length: 94}, (_, i) => {
        const n = i / 93;
        return <path key={i} stroke="url(#strand)" fill="none" opacity={0.27 + n * 0.57}
          strokeWidth={0.85 + n * 0.4} d={`M -120 ${264+n*316} C 166 ${-55+720*n}, 238 ${1038-566*n}, ${405+148*n} ${614-328*n} S ${688+40*n} ${45+715*n}, 918 ${280+n*132}`}/>;
      })}
    </svg>
    <div className="vc-edition"><span>VAND.APP</span><span>v{APP_VERSION}</span></div>
  </aside>;
}

function loginError(error: unknown) {
  const code = String(error).replace(/^Error: /, "").split(":")[0];
  switch (code) {
    case "VandTimeout": return "loginTimedOut";
    case "VandBrowserError": return "browserFailed";
    case "VandCallbackError": return "callbackFailed";
    case "VandCredentialError": return "credentialFailed";
    case "VandNetworkError": return "networkFailed";
    case "VandUnauthorized": return "invalid";
    default: return "problem";
  }
}

function AuthorizationTimer({ deadline }: { deadline: number }) {
  const { t } = useTranslation("vand");
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  useEffect(() => {
    const id = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= deadline) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
  }, [deadline]);
  const time = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  return <div role="timer" className="vc-time">{seconds ? t("remainingTime", { time }) : t("finishing")}</div>;
}

export function VandGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation("vand");
  const [account, setAccount] = useState<Profile | null>(null);
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState<"idle" | "login" | "restore">("idle");
  const [failure, setFailure] = useState("");
  const [deadline, setDeadline] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const sequence = useRef(0);
  const connecting = useRef(false);

  const [webChecked, setWebChecked] = useState(!isWeb);
  const [webLocked, setWebLocked] = useState(false);

  const loadWebProfile = useCallback(async () => {
    if (!isWeb) return;
    setWebChecked(false);
    try {
      const profile = await transportInvoke<Profile | null>("vand_profile");
      if (profile) {
        setAccount(profile);
        setWebLocked(false);
      } else {
        setAccount(null);
        setWebLocked(true);
      }
    } catch {
      setAccount(null);
      setWebLocked(true);
    } finally {
      setWebChecked(true);
    }
  }, []);

  useEffect(() => {
    if (!isWeb) return;
    void loadWebProfile();
  }, [loadWebProfile]);

  useEffect(() => {
    if (account && !isWeb) return connectFeedback();
  }, [account?.email, account?.expires_at]);

  useEffect(() => {
    if (isWeb) return;
    let mounted = true;
    void invoke<Profile | null>("vand_profile").then((profile) => {
      if (mounted && profile && !sequence.current) setAccount(profile);
    }).catch(() => {});
    void invoke<boolean>("vand_can_restore").then((canRestore) => {
      if (mounted && !sequence.current) setSaved(canRestore);
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  const connect = useCallback(async (mode: "login" | "restore") => {
    if (connecting.current) return;
    connecting.current = true;
    const turn = ++sequence.current;
    setStatus(mode);
    setFailure("");
    if (mode === "login") setDeadline(Date.now() + 180_000);
    try {
      const profile = await invoke<Profile | null>(`vand_${mode}`);
      if (turn !== sequence.current) return;
      if (!profile) throw new Error(mode === "restore" ? "VandUnauthorized" : "empty profile");
      setAccount(profile);
    } catch (error) {
      if (turn === sequence.current) {
        setFailure(loginError(error));
        if (mode === "restore") setSaved(false);
      }
    } finally {
      if (turn === sequence.current) {
        connecting.current = false;
        setStatus("idle");
      }
    }
  }, []);

  const updateProfile = useCallback((profile: Profile | null) => {
    ++sequence.current;
    setAccount(profile);
    setSaved(false);
  }, []);

  const cancel = async () => {
    if (cancelling) return;
    const turn = ++sequence.current;
    setCancelling(true);
    try {
      await invoke("vand_cancel_login");
      // The browser callback may have completed immediately before cancellation.
      const committed = await invoke<Profile | null>("vand_profile");
      if (turn === sequence.current && committed) setAccount(committed);
    } catch {
      if (turn === sequence.current) setFailure("cancelFailed");
    } finally {
      if (turn === sequence.current) {
        connecting.current = false;
        setCancelling(false);
        setStatus("idle");
      }
    }
  };

  if (isWeb) {
    if (account) {
      return <Account.Provider value={{ profile: account, updateProfile }}>{children}</Account.Provider>;
    }
    if (!webChecked) {
      return <main className="vc-login"><section className="vc-entry"><div className="vc-form">
        <LoaderCircle className="animate-spin" size={24}/>
        <p>{t("loading")}</p>
      </div></section></main>;
    }
    if (webLocked) {
      return <main className="vc-login"><section className="vc-entry"><div className="vc-form">
        <img className="vc-mark" alt="" src="/app-icon.png"/>
        <h1>{t("webLockedTitle")}</h1>
        <p aria-live="polite">{t("webLockedDesc")}</p>
        <button className="vc-action" type="button" onClick={() => void loadWebProfile()}>
          {t("retry")}
          <ArrowRight size={17}/>
        </button>
      </div></section></main>;
    }
    return children;
  }
  if (account) return <Account.Provider value={{ profile: account, updateProfile }}>{children}</Account.Provider>;

  const waiting = status === "login";
  return <main className="vc-login">
    <LoginArt />
    <section className="vc-entry">
      <div className="vc-titlestrip" data-tauri-drag-region />
      <div className="vc-form">
        <img className="vc-mark" alt="" src="/app-icon.png"/>
        <h1>{t(waiting ? "pending" : "intro")}</h1>
        <p aria-live="polite">{t(waiting ? "wait" : "info")}</p>
        <button className="vc-action" type="button" disabled={status !== "idle"}
          onClick={() => void connect(saved ? "restore" : "login")}>
          {status !== "idle" ? <LoaderCircle className="animate-spin" size={17}/> : null}
          {t(status !== "idle" ? (waiting ? "pending" : "loading") : saved ? "restore" : "login")}
          {status === "idle" && <ArrowRight size={17}/>}
        </button>
        {waiting && <AuthorizationTimer deadline={deadline}/>}
        {failure && <div role="alert" className="vc-error">{t(failure)}</div>}
        <div className="vc-secondary">
          {waiting ? <button disabled={cancelling} onClick={() => void cancel()}>{t("cancel")}</button> :
          saved ? <button disabled={status !== "idle"} onClick={() => void connect("login")}>{t("change")}</button> :
          <button type="button" onClick={() => openExternal(VAND_HOME_URL + "/register")}>{t("register")} <ArrowUpRight size={14}/></button>}
          {status === "idle" && <button type="button" onClick={() => openExternal(VAND_HOME_URL)}>{t("home")} <ArrowUpRight size={14}/></button>}
        </div>
      </div>
      <div className="vc-privacy">{t("privacy")}</div>
    </section>
  </main>;
}

export function VandAccount() {
  const { t } = useTranslation("vand");
  const session = useContext(Account);
  if (!session) return null;
  if (isWeb) {
    return <div className="rounded-2lg px-2 py-1.5 text-caption-1-regular text-text-tertiary" title={t("webReadOnlyBadge")}>
      <div className="truncate font-medium text-text-secondary">{session.profile.email}</div>
      <div className="truncate">{session.profile.group_name}</div>
    </div>;
  }
  return <AccountCenter profile={session.profile} onProfileChange={session.updateProfile}/>;
}
