import type { Message, SessionPage } from "@/lib/ipc";
import { isCredentialLike } from "../memory/memory-data";

export const maxBytes = 4 * 1024 * 1024;
export const maxDraft = 32000;
const maxRows = 5000;
const format = "vand-code.transcript.v1";
export type Row = { role: "user" | "assistant"; text: string };
export type Transcript = { rows: Row[]; omitted: number };

export function unsafeText(text: string) {
  return isCredentialLike(text) || /data:[^,\s]{0,120};base64,|[\0\u202a-\u202e\u2066-\u2069]/i.test(text);
}

// Extract only text. Never serialize a CLI record, tool argument, attachment or session identifier.
export async function collectTranscript(latest: readonly Message[], before: number | null,
  read: (cursor: number) => Promise<SessionPage>, signal: AbortSignal): Promise<Transcript> {
  const pages: Row[][] = [];
  let omitted = 0;
  let chars = 0;
  let count = 0;
  let messages = latest;
  for (;;) {
    signal.throwIfAborted();
    const rows: Row[] = [];
    for (const { role, text, live } of messages) {
      if (role !== "user" && role !== "assistant") continue;
      if (live || !text.trim()) { omitted++; continue; }
      if (text.length > maxBytes) throw new Error("large");
      if (unsafeText(text)) { omitted++; continue; }
      chars += text.length;
      if (++count > maxRows || chars > maxBytes) throw new Error("large");
      rows.push({ role, text });
    }
    pages.push(rows);
    if (before == null) break;
    if (pages.length >= 200) throw new Error("large");
    const page = await read(before);
    if (page.nextBefore != null && (!Number.isSafeInteger(page.nextBefore) || page.nextBefore >= before)) {
      throw new Error("history");
    }
    before = page.nextBefore;
    messages = page.messages;
  }
  const rows = pages.reverse().flat();
  if (rows.length) encodeTranscript(rows, "json");
  return { rows, omitted };
}

function validRow(value: unknown): value is Row {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2) return false;
  const row = value as Partial<Row>;
  return (row.role === "user" || row.role === "assistant") &&
    typeof row.text === "string" && !!row.text.trim() && !unsafeText(row.text);
}

export function parseBackup(raw: string): Transcript {
  if (new TextEncoder().encode(raw).length > maxBytes) throw new Error("large");
  const value = JSON.parse(raw);
  if (!value || value.format !== format || Object.keys(value).length !== 2 ||
      !Array.isArray(value.rows) || !value.rows.length || value.rows.length > maxRows ||
      !value.rows.every(validRow)) throw new Error("invalid");
  return { rows: value.rows, omitted: 0 };
}

export function encodeTranscript(rows: Row[], kind: "md" | "json") {
  if (!rows.length || rows.length > maxRows || !rows.every(validRow)) throw new Error("invalid");
  // Indented text prevents links, HTML or code fences in the conversation from becoming active Markdown.
  const body = kind === "json" ? JSON.stringify({ format, rows }) :
    "# V& Code\n\n" + rows.map(({ role, text }) =>
      "## " + (role === "user" ? "User" : "Assistant") + "\n\n    " +
      text.replace(/\r\n?|\n/g, "\n    ")).join("\n\n") + "\n";
  if (new TextEncoder().encode(body).length > maxBytes) throw new Error("large");
  return body;
}

export function draftText(rows: Row[]) {
  let text = "";
  for (const row of rows) {
    text += (text ? "\n\n" : "") + (row.role === "user" ? "User" : "Assistant") + " · " + row.text;
    if (text.length > maxDraft) return null;
  }
  return text;
}
