import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useVandProfile } from "../VandAccount";
import type { Profile } from "../billing";
import { createStudio, pending, tile, type Asset, type Studio } from "./studio";
import "./copy";

const Canvas = lazy(() => import("./Canvas"));
const MAX_INACTIVE_STUDIOS = 3;
const INACTIVE_STUDIO_TTL_MS = 5 * 60_000;
type StudioCache = Map<string, { studio: Studio; expiresAt: number; timer: ReturnType<typeof setTimeout> }>;

function removeCachedStudio(cache: StudioCache, email: string) {
  const entry = cache.get(email);
  if (!entry) return;
  clearTimeout(entry.timer);
  cache.delete(email);
}

function cacheStudio(cache: StudioCache, email: string, studio: Studio, authorizationExpiry: string) {
  const now = Date.now();
  const expiresAt = Math.min(now + INACTIVE_STUDIO_TTL_MS, Date.parse(authorizationExpiry));
  if (!(expiresAt > now)) return;
  const timer = setTimeout(() => removeCachedStudio(cache, email), expiresAt - now);
  cache.set(email, { studio, expiresAt, timer });
  const oldest = cache.keys().next().value;
  if (cache.size > MAX_INACTIVE_STUDIOS && oldest !== undefined) removeCachedStudio(cache, oldest);
}

export function StudioHost() {
  const profile = useVandProfile();
  const [cache] = useState<StudioCache>(() => new Map());
  useEffect(() => () => {
    for (const email of cache.keys()) removeCachedStudio(cache, email);
  }, [cache]);
  return profile ? <Session key={profile.email} profile={profile} cache={cache} /> : null;
}

function Session({ profile, cache }: { profile: Profile; cache: StudioCache }) {
  const { t } = useTranslation("vandCanvas");
  const { email, expires_at } = profile;
  const [studio] = useState(() => {
    const entry = cache.get(email);
    return entry && Math.min(entry.expiresAt, Date.parse(expires_at)) > Date.now()
      ? entry.studio : createStudio(email, t("untitled"));
  });
  const authorizationExpiry = useRef(expires_at);
  const location = useLocation();
  const navigate = useNavigate();
  const hasPending = useStore(studio.state, (s) => s.loadStatus === "ready" && s.lib.jobs.some(j => !!j.taskId && pending(j)));

  useLayoutEffect(() => { authorizationExpiry.current = expires_at; }, [expires_at]);
  useLayoutEffect(() => {
    removeCachedStudio(cache, email);
    void studio.hydrate();
    return () => {
      studio.invalidateScope();
      void studio.flushSave();
      // A quick return can recover a failed write or an accepted task from memory.
      cacheStudio(cache, email, studio, authorizationExpiry.current);
    };
  }, [cache, email, studio]);

  useLayoutEffect(() => {
    if (location.pathname !== "/canvas") return;
    return () => {
      studio.invalidateScope();
      void studio.flushSave();
    };
  }, [location.pathname, studio]);

  useEffect(() => {
    const onHide = () => { void studio.flushSave(); };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [studio]);

  useEffect(() => {
    if (!hasPending) return;
    studio.tick();
    const id = window.setInterval(studio.tick, 1500);
    return () => window.clearInterval(id);
  }, [studio, hasPending]);

  useEffect(() => {
    let active = true;
    const onImportWorkspaceAsset = async (event: Event) => {
      const asset = (event as CustomEvent<Asset | undefined>).detail;
      if (!asset?.id || !asset.mime) return;
      if (studio.state.getState().loadStatus === "loading") await studio.hydrate();
      if (!active) return;
      if (studio.state.getState().loadStatus !== "ready") {
        navigate("/canvas");
        return;
      }
      const lib = studio.lib();
      const board = lib.boards.find((b) => b.id === lib.current) ?? lib.boards[0];
      if (!board) return;
      const x = board.nodes.reduce((max, n) => Math.max(max, n.position.x), 0) + 310;
      const node = tile("asset", { x, y: 72 }, { asset });
      studio.save({
        ...lib,
        imported: [asset, ...lib.imported.filter((a) => a.id !== asset.id)],
        boards: lib.boards.map((b) =>
          b.id === board.id
            ? { ...b, nodes: [...b.nodes.map((n) => ({ ...n, selected: false })), { ...node, selected: true }] }
            : b,
        ),
      }, true);
      navigate("/canvas");
    };
    window.addEventListener("vand:canvas-import-asset", onImportWorkspaceAsset);
    return () => {
      active = false;
      window.removeEventListener("vand:canvas-import-asset", onImportWorkspaceAsset);
    };
  }, [studio, navigate]);

  if (location.pathname !== "/canvas") return null;
  return (
    <Suspense fallback={null}>
      <Canvas studio={studio} profile={profile} close={() => {
        studio.invalidateScope();
        navigate("/", { replace: true });
      }} />
    </Suspense>
  );
}
