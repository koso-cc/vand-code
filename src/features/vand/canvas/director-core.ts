import { authorizationInvalid, type Profile } from "../billing";
import {
  formatModelPrice, modelAuthorization, paidModelPrice, parseModelCatalog, parseModelPlaza,
  resolvedModelPrices, type ModelOffer,
} from "../modelPicker";
import type { Board } from "./studio";
import { catalogKind } from "./catalog-capabilities";
import { buildBlueprint, MAX_BLUEPRINT_ROWS } from "./blueprints-core";

export const DIRECTOR_LIMITS = { title: 60, shotTitle: 72, imagePrompt: 1200, videoPrompt: 1200 } as const;
export const MAX_DIRECTOR_SHOTS = MAX_BLUEPRINT_ROWS;

export type DirectorShot = { title: string; imagePrompt: string; videoPrompt: string };
export type DirectorDraft = { title: string; shots: DirectorShot[] };
export type DirectorOffer = { group: number; groupName: string; model: string; pricing?: ModelOffer };

export function directorGroups(profile: Profile) {
  if (!profile.email.trim() || authorizationInvalid(profile)) return [];
  return modelAuthorization(profile).groups;
}

export function directorOffers(profile: Profile, modelCatalog: unknown, plaza: unknown): DirectorOffer[] {
  const groups = new Map(directorGroups(profile).map(group => [group.id, group.name]));
  const catalog = parseModelCatalog(modelCatalog);
  return parseModelPlaza(plaza).flatMap(group => {
    const groupName = groups.get(group.id);
    if (groupName === undefined) return [];
    const offers = new Map<string, DirectorOffer>();
    for (const model of group.models) {
      const id = model.name;
      const info = catalog.get(id);
      const mode = model.pricing?.billing_mode ?? "";
      if (!info || !/^[A-Za-z0-9_./:@+\-]{1,200}$/u.test(id) ||
          (info.modalities.length > 0 && !info.modalities.includes("text")) ||
          catalogKind(id, mode, false) || /(?:embed(?:ding)?|rerank|moderation|whisper)/iu.test(id)) continue;
      offers.set(id, { group: group.id, groupName, model: id, pricing: offers.has(id) ? undefined : { group, model } });
    }
    return [...offers.values()];
  });
}

export function directorPrice(offer: DirectorOffer) {
  const pricing = offer.pricing;
  if (!pricing) return;
  const rows = resolvedModelPrices(pricing.model);
  const price = (field: "input_price" | "output_price" | "per_request_price") =>
    formatModelPrice(rows.map(row => paidModelPrice(pricing, row[field])));
  if (pricing.model.pricing?.billing_mode === "token") {
    const input = price("input_price");
    const output = price("output_price");
    if (input !== "—" && output !== "—") return { input, output };
  }
  if (pricing.model.pricing?.billing_mode === "per_request") {
    const perRequest = price("per_request_price");
    if (perRequest !== "—") return { perRequest };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isDirectorText(value: unknown, limit: number, optional = false): value is string {
  return typeof value === "string" && value.length <= limit && (optional || !!value.trim()) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff\u202a-\u202e\u2066-\u2069]/u.test(value);
}

export function parseDirectorDraft(value: unknown, shotCount?: number): DirectorDraft | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 2 ||
      !isDirectorText(value.title, DIRECTOR_LIMITS.title) || !Array.isArray(value.shots) ||
      value.shots.length < 1 || value.shots.length > MAX_DIRECTOR_SHOTS ||
      (shotCount !== undefined && value.shots.length !== shotCount)) return;
  const shots = [];
  for (const shot of value.shots) {
    if (!isRecord(shot) || Object.keys(shot).length !== 3 ||
        !isDirectorText(shot.title, DIRECTOR_LIMITS.shotTitle) ||
        !isDirectorText(shot.imagePrompt, DIRECTOR_LIMITS.imagePrompt) ||
        !isDirectorText(shot.videoPrompt, DIRECTOR_LIMITS.videoPrompt, true)) return;
    shots.push({ title: shot.title.trim(), imagePrompt: shot.imagePrompt.trim(), videoPrompt: shot.videoPrompt.trim() });
  }
  return { title: value.title.trim(), shots };
}

export function buildDirectorBoard(draft: DirectorDraft): Board {
  return buildBlueprint({
    template: "storyboard",
    name: draft.title,
    limited: false,
    voiceoverLimited: false,
    rows: draft.shots.map(shot => ({
      label: shot.title,
      prompt: `${shot.title}\n${shot.imagePrompt}`,
      media: shot.videoPrompt
        ? [{ kind: "image", text: "" }, { kind: "video", text: shot.videoPrompt }]
        : [{ kind: "image", text: "" }],
    })),
  });
}
