import { lazy, Suspense, useEffect, useState } from "react";
import { useStore } from "zustand";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useVandProfile } from "../VandAccount";
import type { Profile } from "../billing";
import { createStudio, pending, tile, type Asset } from "./studio";
import "./copy";

const Canvas = lazy(() => import("./Canvas"));

export function StudioHost() {
  const profile = useVandProfile();
  return profile ? <Session key={profile.email} profile={profile} /> : null;
}

function Session({ profile }: { profile: Profile }) {
  const { t } = useTranslation("vandCanvas");
  const [studio] = useState(() => createStudio(profile.email, t("untitled")));
  const location = useLocation();
  const navigate = useNavigate();
  const hasPending = useStore(studio.state, (s) => !s.damaged && s.lib.jobs.some(pending));

  useEffect(() => {
    void studio.hydrate();
    const onHide = () => { void studio.flushSave(); };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      void studio.flushSave();
    };
  }, [studio]);

  useEffect(() => {
    if (!hasPending) return;
    studio.tick();
    const id = window.setInterval(studio.tick, 1500);
    return () => window.clearInterval(id);
  }, [studio, hasPending]);

  useEffect(() => {
    const onImportWorkspaceAsset = (event: Event) => {
      const asset = (event as CustomEvent<Asset | undefined>).detail;
      if (!asset?.id || !asset.mime) return;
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
    return () => window.removeEventListener("vand:canvas-import-asset", onImportWorkspaceAsset);
  }, [studio, navigate]);

  if (location.pathname !== "/canvas") return null;
  return (
    <Suspense fallback={null}>
      <Canvas studio={studio} profile={profile} close={() => navigate("/", { replace: true })} />
    </Suspense>
  );
}
