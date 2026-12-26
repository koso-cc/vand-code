import type { FileIndexEntry, SearchHit } from "@/lib/ipc";
import { searchHitLocation } from "./navigation";

export const MAX_SEARCH_QUERY = 160;
export const SEARCH_DISPLAY_LIMIT = 30;
// The current native walker stops after 200 raw hits and sends at most
// 200 Unicode characters per matching line.
const NATIVE_HIT_LIMIT = 200;
const NATIVE_LINE_LIMIT = 200;
const IDENTIFIER = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu;
const DECLARATION_MODIFIERS = /^(?:(?:export|default|declare|async|pub(?:\((?:crate|super|self)\))?|unsafe|abstract|public|private|protected|static|readonly|final|sealed)\s+)+/u;
const DECLARATION = /^(?:function(?:\s*\*\s*|\s+)|(?:const|let|var|class|interface|type|enum|namespace|struct|trait|mod|def|func|fn)\s+(?:r#)?)$/u;
const SENSITIVE_FILE_NAME = /^(?:\.env(?:\..*)?|auth\.json|(?:credentials?|secrets?)(?:[._-].*)?\.(?:json|ya?ml|toml|ini)|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?)$|\.(?:pem|key|pkcs8|p12|pfx|jks|kdbx)$/i;

export type SearchMode = "content" | "symbol";
type HitKind = "match" | "definition" | "referenceCandidate";
export type ProjectHit = { relative: string; line: number; kind: HitKind; preview?: string };

export function validSearchQuery(mode: SearchMode, query: string) {
  if (!query || query.length > MAX_SEARCH_QUERY || /[\u0000-\u001f\u007f]/.test(query)) return false;
  return mode === "content" || query.match(IDENTIFIER)?.[0] === query;
}

function symbolKind(text: string, query: string): HitKind | undefined {
  let kind: HitKind | undefined;
  for (const match of text.matchAll(IDENTIFIER)) {
    if (match[0] !== query) continue;
    // A token touching the snippet cap could continue on the rest of the line.
    if (match.index + query.length === text.length && [...text].length >= NATIVE_LINE_LIMIT) continue;
    const prefix = text.slice(0, match.index).trimStart().replace(DECLARATION_MODIFIERS, "");
    if (DECLARATION.test(prefix)) return "definition";
    kind = "referenceCandidate";
  }
  return kind;
}

export function projectHits(
  workspace: string,
  index: readonly FileIndexEntry[],
  hits: readonly SearchHit[],
  mode: SearchMode,
  query: string,
) {
  const indexedFiles = new Set<string>();
  for (const entry of index) {
    if (!entry.isDir) indexedFiles.add(entry.rel);
  }
  const seen = new Set<string>();
  const definitions: ProjectHit[] = [];
  const matches: ProjectHit[] = [];
  for (const hit of hits.slice(0, NATIVE_HIT_LIMIT)) {
    const location = searchHitLocation(workspace, hit.path, hit.line);
    if (!location || !indexedFiles.has(location.relative)) continue;
    const segments = location.relative.split("/");
    if (segments.some((part) => part.startsWith(".")) || SENSITIVE_FILE_NAME.test(segments.at(-1)!)) continue;
    const key = location.relative + ":" + location.line;
    if (seen.has(key)) continue;
    const kind = mode === "content" ? "match" : symbolKind(hit.text, query);
    if (!kind) continue;
    seen.add(key);
    (kind === "definition" ? definitions : matches).push({ ...location, kind });
  }
  const total = definitions.length + matches.length;
  return {
    results: definitions.concat(matches).slice(0, SEARCH_DISPLAY_LIMIT),
    total,
    nativeLimitReached: hits.length >= NATIVE_HIT_LIMIT,
  };
}
