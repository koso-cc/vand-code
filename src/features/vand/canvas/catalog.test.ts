import { describe, expect, it } from "vitest";
import type { Profile } from "../billing";
import { estimate, mediaGroups, publicMediaGroups, type MediaModel } from "./catalog";

const profile: Profile = {
  email: "canvas@example.test", group_id: 35, group_name: "多分组（2）",
  group_ids: [35, 15], group_names: ["国模系列", "多媒体-特价"], expires_at: "2099-01-01T00:00:00Z",
};

function model(name = "gpt-image-2-1k", pricing: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return { name, platform: "openai", pricing: { billing_mode: "image", per_request_price: 2, intervals: [], ...pricing }, ...extra };
}

function group(id = 15, models: unknown[] = [model()], extra: Record<string, unknown> = {}) {
  return { id, name: id === 15 ? "多媒体-特价" : `Media ${id}`, models, rate_multiplier: 1,
    image_rate_independent: false, video_rate_independent: false, peak_rate_enabled: false, ...extra };
}

function offer(pricing: Record<string, unknown> = {}, options: Record<string, unknown> = {}, name = "gpt-image-2-1k") {
  return mediaGroups({ groups: [group(15, [model(name, pricing)], options)] }, profile)[0].models[0];
}

const noReferences = { references: [] as string[] };
const noMoney = (value: string) => expect(value).not.toMatch(/CNY|USD|[¥$]/);

describe("Canvas group authorization", () => {
  it("intersects the public plaza with explicit device groups and puts 15 first", () => {
    const result = mediaGroups({ groups: [group(35), group(60), group(15), group(12)] }, {
      ...profile, group_ids: [35, 12, 15], group_names: ["CN", "Grok", "Media"],
    });
    expect(result.map(({ id }) => id)).toEqual([15, 35, 12]);
    expect(result[0].name).toBe("多媒体-特价");
  });

  it("keeps offers in their own groups with their own prices", () => {
    const result = mediaGroups({ groups: [group(15), group(35, [model(undefined, { per_request_price: 7 })])] }, profile);
    expect(estimate(result[0].models[0], noReferences, "zh")).toContain("CNY 2.00");
    expect(estimate(result[1].models[0], noReferences, "zh")).toContain("CNY 7.00");
  });

  it("does not synthesize group 15 or its models when missing or unauthorized", () => {
    expect(mediaGroups({ groups: [group(15)] }, { ...profile, group_ids: [35] })).toEqual([]);
    expect(mediaGroups({ groups: [group(35)] }, profile).map(({ id }) => id)).toEqual([35]);
    expect(mediaGroups({ groups: [group(15, [])] }, profile)).toEqual([]);
    expect(mediaGroups({ groups: [group(15, [model("grok-imagine-video")])] }, profile)[0].models.map(({ id }) => id))
      .toEqual(["grok-imagine-video"]);
  });

  it("supports an explicit groups list and gives it authority over legacy summaries", () => {
    expect(mediaGroups({ groups: [group(15), group(35)] }, { ...profile, groups: [{ id: 15, name: "Media" }] } as Profile)
      .map(({ id }) => id)).toEqual([15]);
    expect(mediaGroups({ groups: [group(15)] }, { ...profile, groups: [] } as Profile)).toEqual([]);
    expect(mediaGroups({ groups: [group(15)] }, { ...profile, groups: [15] } as Profile)).toHaveLength(1);
  });

  it.each([null, [], {}, { data: { groups: [group()] } }, { groups: "bad" }])("rejects malformed unwrapped plaza data %j", (plaza) => {
    expect(mediaGroups(plaza, profile)).toEqual([]);
  });

  it.each([
    { ids: [15, 15] }, { ids: [0] }, { ids: [-15] }, { ids: [1.5] },
    { ids: ["15"] }, { ids: [Number.MAX_SAFE_INTEGER + 1] },
  ])("rejects malformed authorization $ids", ({ ids }) => {
    expect(mediaGroups({ groups: [group()] }, { ...profile, group_ids: ids } as unknown as Profile)).toEqual([]);
  });

  it("handles malformed profile arrays, expired sessions and invalid timestamps", () => {
    for (const patch of [
      { group_ids: "15" }, { group_names: "Media" }, { groups: [{ id: "15" }] },
      { expires_at: "2000-01-01" }, { expires_at: "invalid" }, { email: "" },
    ]) expect(mediaGroups({ groups: [group()] }, { ...profile, ...patch } as Profile)).toEqual([]);
    expect(mediaGroups({ groups: [group()] }, null as unknown as Profile)).toEqual([]);
  });

  it("retains explicit legacy single-group authorization and rejects ambiguous multi-group summaries", () => {
    const legacy = { email: profile.email, group_id: 15, group_name: "Media", expires_at: profile.expires_at };
    expect(mediaGroups({ groups: [group()] }, legacy)).toHaveLength(1);
    expect(mediaGroups({ groups: [group()] }, { ...legacy, group_name: "多分组（7）" })).toEqual([]);
  });

  it("disables duplicate model IDs that the native request cannot disambiguate", () => {
    const result = mediaGroups({ groups: [group(15, [model(), model(undefined, {}, { platform: "gemini" })])] }, profile);
    expect(result[0].models).toHaveLength(1);
    expect(result[0].models[0]).toMatchObject({ canGenerate: false, pricing: undefined });
  });
});

describe("Canvas media capabilities", () => {
  it("classifies four media kinds and keeps text/vision-only chat out of the catalogue", () => {
    const result = mediaGroups({ groups: [group(15, [
      model("gpt-image-2-1k"), model("sd16-seedance-2.0-x1"), model("su2-suno-v6-mini"),
      model("mu1-muse-asr"), model("qwen4-max", { billing_mode: "token" }),
      model("gpt-chat-vision", { billing_mode: "token", image_input_price: 0.01 }),
    ])] }, profile)[0].models;
    expect(result.map(({ kind }) => kind)).toEqual(["image", "video", "music", "audio"]);
    expect(result.slice(1).every((item) => item.canGenerate === false)).toBe(true);
  });

  it("caps image references at four while preserving narrower model limits", () => {
    const result = mediaGroups({ groups: [group(15, [
      model(), model("gemini-nano-banana-3"), model("grok-imagine-video"), model("grok-imagine-video-1.5"),
    ])] }, profile)[0].models;
    expect(result.map(({ maxRefs }) => maxRefs)).toEqual([4, 4, 1, 4]);
    expect(result.map(({ minRefs }) => minRefs)).toEqual([0, 0, 0, 1]);
  });

  it("keeps Grok 1.5 image-to-video only and provides a text-to-video model in group 15", () => {
    const models = mediaGroups({ groups: [group(15, [
      model("grok-imagine-video-1.5", { billing_mode: "video" }),
      model("grok-imagine-video", { billing_mode: "video" }),
    ])] }, profile)[0].models;
    expect(models.find((item) => item.canGenerate !== false && item.minRefs === 0)?.id).toBe("grok-imagine-video");
    expect(models.find((item) => item.canGenerate !== false && item.minRefs === 1)?.id).toBe("grok-imagine-video-1.5");
    expect(models[1].durations).toEqual(Array.from({ length: 15 }, (_, index) => index + 1));
    expect(models[1].resolutions).toEqual(["480p", "720p", "1080p"]);
    expect(models[1].aspectRatios).toContain("16:9");
  });

  it.each([
    ["sd14-seedance-2.0", 4, 15], ["sd14-seedance-2.0-fast", 4, 15],
    ["sd14-seedance-2.5", 5, 30], ["sd14-seedance-2.5-flash", 5, 30],
    ["sd16-seedance-2.5", 4, 30], ["sd17-seedance-2.0", 4, 15],
    ["sd17-seedance-2.5-s", 5, 5], ["sd23-seedance-2.0", 4, 15],
    ["sd23-seedance-2.0-fast", 4, 15], ["sd23-seedance-2.0-mini-s", 4, 15],
    ["sd23-seedance-2.5", 5, 30], ["sd23-seedance-2.5-flash", 4, 30],
    ["sd23-seedance-2.5-s", 4, 30], ["sd26-seedance-2.5-flash", 5, 30],
    ["sd27-seedance-2.0", 4, 15], ["sd27-seedance-2.0-fast", 4, 15],
    ["sd8-seedance-2.5", 5, 30], ["sd8-seedance-2.5-s", 4, 30],
  ])("supports the documented text-to-video fields of %s", (id, min, max) => {
    const item = offer({ billing_mode: "per_request" }, {}, id as string);
    expect(item.canGenerate).toBe(true);
    expect(item.kind).toBe("video");
    expect(item.durations[0]).toBe(min);
    expect(item.durations.at(-1)).toBe(max);
    expect(item.resolutions.length).toBeGreaterThan(0);
    expect(item).toMatchObject({ minRefs: 0, maxRefs: 0, sizes: [], aspectRatios: [] });
  });

  it("exposes Seedance normalization fields without claiming unconfirmed reference support", () => {
    const item = offer({ billing_mode: "per_request" }, {}, "seedance-2.5");
    expect(item).toMatchObject({ canGenerate: true, minRefs: 0, maxRefs: 0 });
    expect(item.aspectRatios).toEqual(["16:9", "9:16", "1:1"]);
  });

  it("keeps dedicated native Seedance groups display-only for their different polling/download contract", () => {
    const item = offer({ billing_mode: "video" }, { seedance_pricing: {
      currency: "CNY", second_tiers: [{ model_id: "seedance-2.5", resolution: "1080p", sale_price_cny_per_second: 1.62 }],
    } }, "seedance-2.5");
    expect(item.canGenerate).toBe(false);
    expect(item.resolutions).toEqual(["1080p"]);
  });

  it("enables only documented per-request sound models in authorized group 15",()=>{
    const pricing={billing_mode:"per_request",per_request_price:0.5};
    for(const name of ["muse-tts","suno-v6","suno-v6-wild","suno-v6-mini"]){
      const item=offer(pricing,{},name);
      expect(item.canGenerate).toBe(true);
      expect(estimate(item,noReferences,"zh")).toContain("CNY");
      const other=mediaGroups({groups:[group(35,[model(name,pricing)])]},profile);
      expect(other[0].models[0].canGenerate).toBe(false);
    }
    for(const id of ["minimax-audio-voice-clone","lyria-3.5","su2-suno-v6"]){
      expect(offer(pricing,{},id).canGenerate).toBe(false);
    }
  });
  it("does not enable unknown aliases, special workflows, unsupported platforms or mispriced audio/music", () => {
    for (const id of ["sd99-seedance-2.5", "sora-99", "omni-v2v", "muse-video-2.0", "suno-v6", "muse-tts"]) {
      expect(offer({}, {}, id).canGenerate).toBe(false);
    }
    const result = mediaGroups({ groups: [group(15, [model("grok-imagine-video", {}, { platform: "anthropic" })])] }, profile);
    expect(result[0].models[0].canGenerate).toBe(false);
  });
});

describe("Canvas cost estimates", () => {
  it("uses plaza fixed image prices and explicit CNY display units", () => {
    expect(estimate(offer({}, { rate_multiplier: 0.5 }), noReferences, "zh"))
      .toBe("预计 CNY 1.00，按实际结算");
    expect(estimate(offer(), noReferences, "en")).toBe("Estimated CNY 2.00. Subject to actual settlement");
  });

  it("applies independent media rates, user rates and explicit zero rates", () => {
    expect(estimate(offer({}, { rate_multiplier: 9, user_rate_multiplier: 7, image_rate_independent: true, image_rate_multiplier: 0.25 }), noReferences, "zh"))
      .toContain("CNY 0.50");
    expect(estimate(offer({}, { user_rate_multiplier: 0 }), noReferences, "en")).toContain("CNY 0.00");
    expect(estimate(offer({ per_request_price: 0 }), noReferences, "en")).toContain("CNY 0.00");
  });

  it("requires a unique selected image tier and never substitutes base or official prices", () => {
    const item = offer({ per_request_price: 99, intervals: [
      { tier_label: "1K", per_request_price: 1 }, { tier_label: "2K", per_request_price: 3 },
    ] }, {}, "gpt-image-2");
    expect(estimate(item, { size: "1024x1024", ...noReferences }, "zh")).toContain("CNY 1.00");
    expect(estimate(item, { size: "2048x2048", ...noReferences }, "en")).toContain("CNY 3.00");
    noMoney(estimate(item, noReferences, "zh"));
    noMoney(estimate(offer({ per_request_price: null, intervals: [{ tier_label: "1K", per_request_price: null }] }), noReferences, "zh"));
    noMoney(estimate(offer({ intervals: [{ tier_label: "1K", per_request_price: 1 }, { tier_label: "1k", per_request_price: 2 }] }), noReferences, "zh"));
  });

  it("uses per-second resolution tiers, duration and independent video multiplier", () => {
    const item = offer({ billing_mode: "video", per_request_price: 99, intervals: [
      { tier_label: "480p", per_request_price: 0.1 }, { tier_label: "720p", per_request_price: 0.3 },
    ] }, { user_rate_multiplier: 9, video_rate_independent: true, video_rate_multiplier: 0.5 }, "grok-imagine-video");
    expect(estimate(item, { resolution: "720p", duration: 10, ...noReferences }, "zh")).toContain("CNY 1.50");
    noMoney(estimate(item, { duration: 10, ...noReferences }, "en"));
    noMoney(estimate(item, { resolution: "720p", ...noReferences }, "en"));
    noMoney(estimate(offer({ billing_mode: "video" }, {}, "grok-imagine-video"), { resolution: "720p", duration: 10, ...noReferences }, "en"));
  });

  it("keeps per-request video billing independent of duration", () => {
    const item = offer({ billing_mode: "per_request", per_request_price: 6.75 }, {}, "sd17-seedance-2.0");
    expect(estimate(item, { duration: 15, resolution: "720p", ...noReferences }, "zh")).toContain("CNY 6.75");
  });

  it("requires a reference for Grok 1.5 and honors the native maximum of four", () => {
    const item = offer({ billing_mode: "video", intervals: [{ tier_label: "720p", per_request_price: 0.3 }] }, {}, "grok-imagine-video-1.5");
    const params = { duration: 5, resolution: "720p", references: ["image-1"] };
    expect(estimate(item, params, "zh")).toContain("CNY 1.50");
    noMoney(estimate(item, { ...params, references: [] }, "zh"));
    noMoney(estimate(item, { ...params, references: ["1", "2", "3", "4", "5"] }, "zh"));
  });

  it("shows rules for token billing, incomplete prices and display-only media", () => {
    const token = estimate(offer({ billing_mode: "token", image_output_price: 0.1 }), noReferences, "zh");
    expect(token).toContain("Token");
    noMoney(token);
    for (const item of [offer({ per_request_price: null }), offer({}, {}, "suno-v6"), offer({}, {}, "muse-tts")]) {
      const value = estimate(item, noReferences, "en");
      expect(value).toContain("actual settlement");
      noMoney(value);
    }
  });

  it("declines money when rates, currencies, schedules or parameters are uncertain", () => {
    for (const options of [
      { rate_multiplier: null }, { user_rate_multiplier: -1 }, { user_rate_multiplier: NaN },
      { image_rate_independent: true }, { image_rate_independent: "true" }, { peak_rate_enabled: true },
    ]) noMoney(estimate(offer({}, options), noReferences, "zh"));
    const timed = mediaGroups({ groups: [group(15, [model(undefined, {}, {
      time_pricing: { timezone: "Asia/Shanghai", periods: [{ start_time: "09:00", end_time: "18:00", multiplier: 2 }] },
    })])] }, profile)[0].models[0];
    expect(estimate(timed, noReferences, "zh")).toContain("分时");
    noMoney(estimate(timed, noReferences, "zh"));
    for (const params of [{ size: "8K" }, { duration: 5 }, { references: [""] }]) {
      noMoney(estimate(offer(), { ...noReferences, ...params }, "en"));
    }
    const missingCurrency: MediaModel = { ...offer(), pricing: { ...offer().pricing!, currency: undefined } };
    noMoney(estimate(missingCurrency, noReferences, "en"));
  });

  it("rejects invalid money and avoids rounding tiny nonzero costs to free", () => {
    for (const price of [NaN, Infinity, -1, "2"]) noMoney(estimate(offer({ per_request_price: price }), noReferences, "zh"));
    expect(estimate(offer({ per_request_price: 0.000001 }), noReferences, "en")).toContain("< CNY 0.0001");
  });

  it("does not quote a conflicting size and resolution tier", () => {
    const item: MediaModel = { ...offer(), resolutions: ["2K"] };
    noMoney(estimate(item, { size: "1K", resolution: "2K", ...noReferences }, "zh"));
  });
});

describe("Live 2027 media capabilities and public catalog preview", () => {
  it("supports GA Gemini image models and OpenAI-mode Seedance/Wan video models", () => {
    const geminiProfile: Profile = {
      ...profile, group_id: 63, group_ids: [63, 60], group_names: ["Gemini-VT生图", "Seedance-生视频"],
    };
    const plaza = {
      groups: [
        group(63, [
          model("gemini-3.1-flash-image", { billing_mode: "token" }, { platform: "gemini" }),
          model("gemini-3.1-flash-lite-image", { billing_mode: "token" }, { platform: "gemini" }),
          model("gemini-3-pro-image", { billing_mode: "token" }, { platform: "gemini" }),
          model("gemini-2.5-flash-image", { billing_mode: "token" }, { platform: "gemini" }),
        ]),
        group(60, [
          model("seedance-2.6", { billing_mode: "video", intervals: [{ tier_label: "720p", per_request_price: 0.49 }, { tier_label: "1080p", per_request_price: 2.06 }, { tier_label: "4k", per_request_price: 2.94 }] }),
          model("seedance-2.6-flash", { billing_mode: "video", intervals: [{ tier_label: "720p", per_request_price: 0.23 }, { tier_label: "1080p", per_request_price: 0.59 }] }),
          model("seedance-2.5-flash", { billing_mode: "video", intervals: [{ tier_label: "480p", per_request_price: 0.28 }, { tier_label: "720p", per_request_price: 0.46 }] }),
          model("wan-3.0", { billing_mode: "video", intervals: [{ tier_label: "720p", per_request_price: 0.31 }] }),
          model("wan-3.0-prime", { billing_mode: "video", intervals: [{ tier_label: "1080p", per_request_price: 1.45 }] }),
        ]),
      ],
    };
    const result = mediaGroups(plaza, geminiProfile);
    expect(result.map((item) => item.id)).toEqual([63, 60]);
    expect(result[0].models.every((item) => item.kind === "image" && item.canGenerate === true)).toBe(true);
    expect(result[1].models.every((item) => item.kind === "video" && item.canGenerate === true)).toBe(true);
    expect(estimate(result[1].models[0], { resolution: "720p", duration: 10, ...noReferences }, "zh")).toContain("CNY 4.90");
    expect(estimate(result[1].models[3], { resolution: "720p", duration: 5, ...noReferences }, "en")).toContain("CNY 1.55");
  });

  it("keeps dedicated seedance_pricing groups display-only even for newly added Seedance/Wan models", () => {
    const item = offer({ billing_mode: "video" }, { seedance_pricing: {
      currency: "CNY", second_tiers: [{ model_id: "seedance-2.6", resolution: "720p", sale_price_cny_per_second: 0.49 }],
    } }, "seedance-2.6");
    expect(item.canGenerate).toBe(false);
    expect(item.resolutions).toEqual(["720p"]);
  });

  it("builds read-only public catalog previews with group 15 first and rejects malformed input", () => {
    const preview = publicMediaGroups({
      groups: [
        group(63, [model("gemini-3.1-flash-image", { billing_mode: "token" }, { platform: "gemini" })]),
        group(15, [model("gpt-image-2-1k"), model("sd14-seedance-2.0-fast", { billing_mode: "per_request" }, { video_workflows: ["first_last_frame"] })]),
        group(35, [model("qwen4-max", { billing_mode: "token" })]),
      ],
    });
    expect(preview.map((item) => item.id)).toEqual([15, 63]);
    expect(preview.flatMap((item) => item.models).every((item) => item.canGenerate === false && item.videoWorkflow === undefined)).toBe(true);
    expect(publicMediaGroups(null)).toEqual([]);
    expect(publicMediaGroups({ groups: "bad" })).toEqual([]);
  });
});
