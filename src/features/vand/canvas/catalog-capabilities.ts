import type { MediaKind, MediaModel } from "./catalog";

type Capabilities = Omit<MediaModel, "id" | "note" | "pricing">;

const nativeReferenceLimit = 4;
const videoRatios = ["16:9", "9:16", "1:1", "3:2", "2:3"];

function seconds(min: number, max: number) {
  return Array.from({ length: max - min + 1 }, (_, index) => min + index);
}

function image(maxRefs: number, sizes: string[] = []): Capabilities {
  return {
    kind: "image", sizes, resolutions: [], durations: [], aspectRatios: [],
    maxRefs: Math.min(maxRefs, nativeReferenceLimit), minRefs: 0,
  };
}

function video(resolutions: string[], min: number, max: number, maxRefs: number): Capabilities {
  return {
    kind: "video", sizes: [], resolutions, durations: seconds(min, max), aspectRatios: [],
    maxRefs: Math.min(maxRefs, nativeReferenceLimit), minRefs: 0,
  };
}

/** Confirmed request fields from vand.app's mediaCatalog.ts and apiGuideData.ts. */
export function mediaCapabilities(id: string): Capabilities | undefined {
  const name = id.toLowerCase();
  const fixedImage = /^(gpt-image-2(?:\.[56](?:-(?:flare|sunburst))?)?|nano-banana-pro|nano-banana2)-(1k|2k|4k)$/.exec(name);
  const undocumentedFixedSize = /^(?:gpt-image-2\.5-1k|gpt-image-2\.6-[12]k)$/.test(name);
  if (fixedImage && !undocumentedFixedSize) {
    const refs = fixedImage[1] === "gpt-image-2" || name.startsWith("nano-banana") ? 9 : 16;
    return image(refs, [fixedImage[2].toUpperCase()]);
  }
  if (/^gpt-image-2(?:\.[56](?:-(?:flare|sunburst))?)?$/.test(name)) {
    return image(name === "gpt-image-2.6" ? 9 : 16, ["1024x1024", "2048x2048"]);
  }
  switch (name) {
    case "gemini-3-pro-image":
    case "gemini-3-pro-image-preview":
    case "gemini-3.1-flash-image":
    case "gemini-3.1-flash-image-preview":
    case "gemini-3.1-flash-lite-image":
      return image(9, ["1K", "2K", "4K"]);
    case "gemini-2.5-flash-image":
      return image(9);
    case "gemini-nano-banana-2.1":
      return image(14);
    case "gemini-nano-banana-3":
      return { ...image(14, ["1K", "2K", "4K", "8K"]), aspectRatios: ["1:1"] };
    case "doubao-seedream-5-5":
      return { ...image(10), resolutions: ["1k", "2k"] };
    case "doubao-seedream-5-0-pro":
    case "flux-3-image":
      return image(10);
    case "doubao-seedream-5-5-261028":
      return { ...image(10), canGenerate: false };
    case "grok-imagine-image":
      // The gateway's Grok edits adapter accepts at most five source images.
      return image(5, ["1024x1024", "1792x1024", "1024x1792"]);
    case "grok-imagine-image-2.0":
    case "grok-imagine-image-quality":
      return image(5);
    case "muse-image-2.0":
      return { ...image(10), canGenerate: false };
    case "grok-imagine-video":
    case "grok-imagine-video-1.5":
      return {
        ...video(["480p", "720p", "1080p"], 1, 15, name.endsWith("1.5") ? 7 : 1),
        aspectRatios: [...videoRatios], minRefs: name.endsWith("1.5") ? 1 : 0,
      };
    case "seedance-2.0":
    case "seedance-2.0-fast":
    case "seedance-2.0-mini":
      // The OpenAI video relay normalizes duration/resolution/aspect_ratio.
      // Its Seedance reference-image schema is not established by the native images field.
      return { ...video(["480p", "720p"], 4, 15, 0), aspectRatios: ["16:9", "9:16", "1:1"] };
    case "seedance-2.5":
      return { ...video(["480p", "720p"], 4, 30, 0), aspectRatios: ["16:9", "9:16", "1:1"] };
    case "sd14-seedance-2.0":
    case "sd14-seedance-2.0-fast":
    case "sd17-seedance-2.0":
    case "sd23-seedance-2.0":
      // sd aliases bypass the relay's aspect_ratio normalization. Only expose
      // the documented duration/resolution fields for text-to-video requests.
      return video(["480p", "720p"], 4, 15, 0);
    case "sd23-seedance-2.0-fast":
    case "sd27-seedance-2.0":
    case "sd27-seedance-2.0-fast":
      return video(["720p"], 4, 15, 0);
    case "sd14-seedance-2.5":
      return video(["480p", "720p", "1080p"], 5, 30, 0);
    case "sd14-seedance-2.5-flash":
      return video(["480p", "720p"], 5, 30, 0);
    case "sd16-seedance-2.5":
    case "sd23-seedance-2.5-flash":
      return video(["720p"], 4, 30, 0);
    case "sd8-seedance-2.5":
    case "sd23-seedance-2.5":
    case "sd26-seedance-2.5-flash":
      return video(["720p"], 5, 30, 0);
    case "sd23-seedance-2.0-mini-s":
      return video(["480p", "720p"], 4, 15, 0);
    case "sd17-seedance-2.5-s":
      // The catalogue only establishes this default combination for this alias.
      return video(["480p"], 5, 5, 0);
    case "muse-video":
      return { ...video([], 10, 10, 0), canGenerate: false };
    case "muse-video-2.0":
      return { ...video(["720p"], 4, 30, 20), canGenerate: false };
    case "muse-video-60s":
      return { ...video(["720p"], 31, 60, 4), canGenerate: false };
    case "omni-fast":
    case "omni-fast-no-water":
      return { ...video(["720p"], 10, 10, 5), canGenerate: false };
    case "omni-v2v":
    case "omni-v2v-no-water":
      return { ...video(["720p"], 10, 10, 5), canGenerate: false };
    case "gemini-omni-1.2-flash":
    case "gf1-gemini-omni-1.2-flash":
      return { ...video(["360p", "720p", "1080p", "4K"], 3, 15, 10), canGenerate: false };
    case "happywan-te":
      return { ...video(["480p", "720p", "1080p"], 3, 45, 50), canGenerate: false };
    case "happywan-te-s":
      return { ...video(["480p", "720p", "1080p"], 2, 45, 50), canGenerate: false };
    case "kling-3.0":
    case "kling-3.0-pro":
    case "happyhorse-1.1":
      return { ...video([], 3, 15, 0), canGenerate: false };
    case "mm3-minimax-h3-2k":
      return { ...video(["2K"], 4, 15, 0), canGenerate: false };
    case "mm4-minimax-h3":
      return { ...video(["2K", "768p"], 5, 15, 9), canGenerate: false };
    case "mm5-minimax-h3":
      return { ...video(["768p", "2K"], 4, 15, 9), canGenerate: false };
    case "seedance-2.0-t":
    case "seedance-2.5-t":
      return { ...video(["720p"], 5, 15, 9), canGenerate: false };
    case "seedance-2.5-s":
      return { ...video(["480p", "720p", "1080p", "4K"], 4, 30, 0), aspectRatios: ["16:9", "9:16", "1:1"] };
    case "sd8-seedance-2.5-s":
    case "sd23-seedance-2.5-s":
      return video(["480p", "720p", "1080p", "4K"], 4, 30, 0);
    case "seedance-2.5-flash":
      return { ...video(["480p", "720p"], 4, 30, 0), aspectRatios: ["16:9", "9:16", "1:1"] };
    case "seedance-2.5-flash-s":
      return { ...video(["720p"], 4, 30, 0), aspectRatios: ["16:9", "9:16", "1:1"] };
    case "seedance-2.6":
    case "seedance-2.6-s":
      return {
        ...video(["720p", "1080p", "4K"], 4, 30, 0),
        aspectRatios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
      };
    case "seedance-2.6-flash":
      return {
        ...video(["720p", "1080p"], 4, 15, 0),
        aspectRatios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
      };
    case "seedance-2.6-flash-s":
      return {
        ...video(["720p", "1080p"], 4, 30, 0),
        aspectRatios: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
      };
    case "wan-3.0":
      return video(["480p", "720p", "1080p"], 4, 15, 0);
    case "wan-3.0-prime":
      return video(["720p", "1080p"], 4, 15, 0);
    default:
      return undefined;
  }
}

/** Unrecognized text models never acquire media capabilities from group names. */
export function catalogKind(id: string, billingMode: string, hasImagePricing: boolean): MediaKind | undefined {
  const name = id.toLowerCase();
  if (/seedance|kling|omni|(?:mm\d+-)?minimax-h3|muse-(?:director|podcast)|happy(?:horse|wan)|pixverse/.test(name) ||
      /(?:^|[-./])(?:video|veo|sora|wan|cogvideo)(?=$|[-.]|\d)/.test(name) || billingMode === "video") return "video";
  if (/music|suno|lyria|sound-effects/.test(name)) return "music";
  if (/audio|tts|speech/.test(name) || /(?:^|[-./])(?:asr|stt)(?=$|[-.])/.test(name)) return "audio";
  if (billingMode === "image" || hasImagePricing ||
      /seedream|gpt-image|arts-image|nano-banana|cogview|imagen|midjourney|recraft|ideogram|kolors/.test(name) ||
      /(?:^|[-./])(?:image|flux)(?=$|[-.]|\d)/.test(name)) return "image";
  return undefined;
}

/** Native Seedance second-mode aliases have an explicit parser and live sale tiers. */
export function seedanceCapabilities(id: string, resolutions: string[]): Capabilities | undefined {
  if (!/^(?:seedance-2\.[056](?:-fast|-mini|-flash)?|wan-3\.0(?:-prime)?)$/.test(id)) return undefined;
  const maxDuration = id === "seedance-2.5" || id === "seedance-2.6" ? 30 : 15;
  const maxRefs = mediaCapabilities(id)?.maxRefs ?? 0;
  // Dedicated Seedance groups route /videos to token mode and reject /content.
  // Their second-mode route and download contract need a native adapter.
  return { ...video(resolutions, 4, maxDuration, maxRefs), canGenerate: false };
}
