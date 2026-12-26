export type VideoWorkflow = "extend" | "first_last_frame";

export type VideoOptions =
  | { mode: "extend"; previousVideoUrl: string }
  | { mode: "first_last_frame"; firstFrameUrl: string; lastFrameUrl?: string };

export type VideoRequestFields = { videoOptions?: VideoOptions };

// vand_plaza advertises this per group offer after its video route supports the workflow.
export function videoWorkflow(model: string, platform: string, billing: string | undefined, advertised: unknown): VideoWorkflow | undefined {
  if (platform !== "openai" || !Array.isArray(advertised)) return;
  if (model === "muse-video-2.0" && billing === "video" && advertised.includes("extend")) return "extend";
  if (model === "sd14-seedance-2.0-fast" && billing === "per_request" && advertised.includes("first_last_frame")) return "first_last_frame";
}

function publicHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 8192 || /[\s\\#\u0000-\u001f\u007f]/.test(value)) return false;
  const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes("@") || new TextEncoder().encode(value).length > 8192) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.port && url.hostname.includes(".") && !url.hostname.endsWith(".") &&
      !url.hostname.startsWith("[") && !/^(?:\d+\.){3}\d+$/.test(url.hostname);
  } catch {
    return false;
  }
}

export function videoInputIssue(options: VideoOptions | undefined, workflow: VideoWorkflow | undefined, references: number) {
  if (!options) return workflow === "extend" ? "videoSourceRequired" : undefined;
  if (!workflow || workflow !== options.mode) return "videoUnavailable";
  if (references) return "videoDisconnectRefs";
  if (options.mode === "extend") return publicHttpsUrl(options.previousVideoUrl) ? undefined : "videoSourceRequired";
  if (!publicHttpsUrl(options.firstFrameUrl)) return "videoFirstRequired";
  if (options.lastFrameUrl !== undefined && !publicHttpsUrl(options.lastFrameUrl)) return "videoLastInvalid";
}
