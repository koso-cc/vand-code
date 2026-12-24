export const MAX_FILES = 4;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_TEXT_BYTES = 8 * 1024;
export const MAX_EXCERPT_CHARS = 2_000;

const imageTypes = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
} as const;
type ImageExtension = keyof typeof imageTypes;
const textExtensions = ["txt", "md", "markdown", "csv", "tsv"];
export const FILE_ACCEPT = [...Object.keys(imageTypes), ...textExtensions].map((ext) => "." + ext).join(",");

export type BriefImage = {
  kind: "image";
  name: string;
  extension: ImageExtension;
  url: string;
  size: number;
};

type BriefExcerpt = { kind: "text"; name: string; text: string; truncated: boolean };
export type BriefFile = BriefImage | BriefExcerpt;
export type FileIssue = "unsupportedFile" | "sensitiveFile" | "largeImage" | "invalidImage" | "invalidText" | "readFailed";
type FileResult = { file: BriefFile } | { issue: FileIssue };

const unsafeName = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;

export function displayName(name: string) {
  return (name.split(/[\\/]/).pop() ?? "").replace(unsafeName, "").trim().slice(0, 180);
}

export function isRasterPreview(url: string) {
  return /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(url);
}

function isSensitiveName(name: string) {
  return /^\.|^(?:auth|config|settings|appsettings|wp-config)\.[^.]+$/i.test(name) ||
    /(?:^|[.\s_-])(?:env|credentials?|secrets?|passwords?|passwd|tokens?|private[-_ ]?keys?|api[-_ ]?keys?|id_rsa|id_ed25519)(?=$|[.\s_-])/i.test(name);
}

function hasCredential(text: string) {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:sk-(?:proj-)?|gh[pousr]_)[A-Za-z0-9_-]{16,}\b/i.test(text) ||
    /\bbearer[ \t]+[\w.~+/=-]{12,}/i.test(text) ||
    /(?:^|[^a-z0-9_])(?:[a-z0-9]+[_.-])*(?:api[_.-]?key|access[_.-]?token|refresh[_.-]?token|client[_.-]?secret|password|passwd|secret|token)["']?[ \t]*[:=][ \t]*["']?[^\s"'`,}]{4,}/i.test(text);
}

function redactPaths(text: string, replacement: string) {
  // Quoted paths and Windows paths may contain spaces. Stop at a closing quote
  // or the end of the line. Preserve URLs with a non-file scheme.
  return text.replace(
    /(?<![\p{L}\p{N}_:/\\])(?:file:\/{1,3}|\/?[a-z]:[\\/]|\\\\|\/{2}(?=[^/\s]+\/)|\/(?=(?:Users|home|root|tmp|private|var|etc|usr|opt|mnt|Volumes|workspace|workspaces)\b))[^\n\r"'`<>|]*/giu,
    () => replacement,
  );
}

function matchesImageHeader(bytes: Uint8Array, extension: ImageExtension) {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  switch (extension) {
    case "png": return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte);
    case "jpg":
    case "jpeg": return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "gif": return ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a";
    case "webp": return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
  }
}

function readBlob(blob: Blob, format: "bytes", signal: AbortSignal): Promise<ArrayBuffer>;
function readBlob(blob: Blob, format: "dataUrl", signal: AbortSignal): Promise<string>;
function readBlob(blob: Blob, format: "bytes" | "dataUrl", signal: AbortSignal) {
  return new Promise<ArrayBuffer | string>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal.addEventListener("abort", abort, { once: true });
    reader.onloadend = () => signal.removeEventListener("abort", abort);
    reader.onload = () => reader.result === null ? reject() : resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(signal.reason);
    if (format === "bytes") reader.readAsArrayBuffer(blob);
    else reader.readAsDataURL(blob);
  });
}

export async function readBriefFile(file: File, pathReplacement: string, signal: AbortSignal): Promise<FileResult> {
  const base = file.name.split(/[\\/]/).pop() ?? "";
  const name = displayName(base);
  if (isSensitiveName(base.replace(unsafeName, "").trim())) return { issue: "sensitiveFile" };
  const extension = /\.([a-z]+)$/i.exec(base)?.[1].toLowerCase() ?? "";
  try {
    if (Object.prototype.hasOwnProperty.call(imageTypes, extension)) {
      const ext = extension as ImageExtension;
      if (file.size > MAX_IMAGE_BYTES) return { issue: "largeImage" };
      const header = new Uint8Array(await readBlob(file.slice(0, 12), "bytes", signal));
      if (!matchesImageHeader(header, ext)) return { issue: "invalidImage" };
      const url = await readBlob(file.slice(0, file.size, imageTypes[ext]), "dataUrl", signal);
      return { file: { kind: "image", name, extension: ext, url, size: file.size } };
    }
    if (!textExtensions.includes(extension)) return { issue: "unsupportedFile" };

    const bytes = await readBlob(file.slice(0, MAX_TEXT_BYTES), "bytes", signal);
    const partial = file.size > bytes.byteLength;
    let text: string;
    try {
      // A capped prefix may end in the middle of a UTF-8 code point.
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: partial });
    } catch {
      return { issue: "invalidText" };
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) || !text.trim()) return { issue: "invalidText" };
    const clean = text.replace(unsafeName, (char) => /[\t\r\n]/.test(char) ? char : "");
    if (hasCredential(clean)) return { issue: "sensitiveFile" };

    const chars = Array.from(redactPaths(clean, pathReplacement));
    const excerpt = chars.slice(0, MAX_EXCERPT_CHARS).join("").trim();
    if (!excerpt) return { issue: "invalidText" };
    return { file: { kind: "text", name, text: excerpt, truncated: partial || chars.length > MAX_EXCERPT_CHARS } };
  } catch {
    return { issue: "readFailed" };
  }
}

type BriefLabels = {
  goal: string;
  constraints: string;
  constraintsPlaceholder: string;
  acceptance: string;
  acceptancePlaceholder: string;
  references: string;
  images: string;
  excerpt: string;
  truncated: string;
  pathReplacement: string;
};

export function formatBrief(requirement: string, files: readonly BriefFile[], labels: BriefLabels) {
  const sections = [
    `## ${labels.goal}\n${redactPaths(requirement.trim(), labels.pathReplacement)}`,
    `## ${labels.constraints}\n- ${labels.constraintsPlaceholder}`,
    `## ${labels.acceptance}\n- [ ] ${labels.acceptancePlaceholder}`,
  ];
  const references: string[] = [];
  if (files.some((file) => file.kind === "image")) references.push(`- ${labels.images}`);
  for (const file of files) {
    if (file.kind !== "text") continue;
    const name = file.name.replace(/[\\`*_{}\[\]()#+!<>|~]/g, "\\$&");
    const quoted = file.text.split(/\r\n?|\n/).map((line) => "> " + line).join("\n");
    references.push(`${labels.excerpt} · ${name}\n${quoted}${file.truncated ? "\n> " + labels.truncated : ""}`);
  }
  if (references.length) sections.push(`## ${labels.references}\n${references.join("\n\n")}`);
  return sections.join("\n\n");
}

