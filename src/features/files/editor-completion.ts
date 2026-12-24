import type { Text } from "@codemirror/state";

const MAX_IDENTIFIER_LENGTH = 80;
const DOCUMENT_RADIUS = 12_000;
export const COMPLETION_PEER_TEXT_LIMIT = 8_000;
const INDEX_ENTRY_LIMIT = 20_000;
const IDENTIFIER_START = /^[$_\p{L}\p{Nl}]/u;
const IDENTIFIER_CHAR = /^[$_\p{L}\p{N}\p{M}]/u;
const IDENTIFIERS = /[$_\p{L}\p{N}\p{M}]+/gu;

export interface CompletionSample {
  text: string;
  truncated: boolean;
}

type IndexedName = { name: string; isDir: boolean };
const indexIdentifiers = new WeakMap<readonly IndexedName[], readonly string[]>();

function isIdentifier(word: string): boolean {
  return word.length <= MAX_IDENTIFIER_LENGTH && IDENTIFIER_START.test(word);
}

function prefixAt(doc: Text, pos: number): string | null {
  if (IDENTIFIER_CHAR.test(doc.sliceString(pos, pos + 2))) return null;
  const before = doc.sliceString(Math.max(0, pos - MAX_IDENTIFIER_LENGTH - 2), pos);
  const word = /[$_\p{L}\p{N}\p{M}]+$/u.exec(before)?.[0];
  return word && word.length >= 2 && isIdentifier(word) ? word : null;
}

function nearestIdentifier(
  text: string,
  prefix: string,
  cursor: number,
  clippedStart: boolean,
  clippedEnd: boolean,
): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const match of text.matchAll(IDENTIFIERS)) {
    const word = match[0];
    const start = match.index;
    const end = start + word.length;
    if (word.length <= prefix.length || !word.startsWith(prefix) || !isIdentifier(word)) continue;
    // A sample boundary can bisect a token or a surrogate pair.
    if ((clippedStart && start <= 1) || (clippedEnd && end >= text.length - 1)) continue;
    const distance = Math.min(Math.abs(start - cursor), Math.abs(end - cursor));
    if (distance < bestDistance) {
      best = word;
      bestDistance = distance;
    }
  }
  return best;
}

function indexedIdentifier(entries: readonly IndexedName[], prefix: string): string | undefined {
  let words = indexIdentifiers.get(entries);
  if (!words) {
    const unique = new Set<string>();
    for (let i = 0; i < Math.min(entries.length, INDEX_ENTRY_LIMIT); i += 1) {
      const { name, isDir } = entries[i];
      if (isDir || name.startsWith(".") || name.length > 2 * MAX_IDENTIFIER_LENGTH) continue;
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      for (const match of stem.matchAll(IDENTIFIERS)) {
        if (isIdentifier(match[0])) unique.add(match[0]);
      }
    }
    words = [...unique].sort();
    indexIdentifiers.set(entries, words);
  }
  let low = 0;
  let high = words.length;
  // First entry strictly above the prefix. Exact matches have no suffix.
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (words[mid] <= prefix) low = mid + 1;
    else high = mid;
  }
  return words[low]?.startsWith(prefix) ? words[low] : undefined;
}

export function findCompletionSuffix(
  doc: Text,
  pos: number,
  peers: () => Iterable<CompletionSample>,
  index: () => readonly IndexedName[] | undefined,
): string | null {
  const prefix = prefixAt(doc, pos);
  if (!prefix) return null;

  const start = Math.max(0, pos - DOCUMENT_RADIUS);
  const end = Math.min(doc.length, pos + DOCUMENT_RADIUS);
  const local = nearestIdentifier(doc.sliceString(start, end), prefix, pos - start, start > 0, end < doc.length);
  if (local) return local.slice(prefix.length);

  for (const sample of peers()) {
    const match = nearestIdentifier(sample.text, prefix, 0, false, sample.truncated);
    if (match) return match.slice(prefix.length);
  }

  const entries = index();
  return entries ? indexedIdentifier(entries, prefix)?.slice(prefix.length) ?? null : null;
}
