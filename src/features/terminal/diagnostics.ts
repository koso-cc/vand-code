import { parseLocation } from "@/features/vand/navigate/navigation";

export type DiagnosticSeverity = "error" | "warning";

export interface TerminalDiagnostic {
  key: string;
  severity: DiagnosticSeverity;
  relative: string;
  line: number;
  column?: number;
  message: string;
}

type DiagnosticText = Pick<TerminalDiagnostic, "severity" | "message">;

const MAX_ROWS = 100;
const MAX_LINE_LENGTH = 4096;
const MAX_MESSAGE_LENGTH = 320;
const EMPTY: readonly TerminalDiagnostic[] = [];
const CONTROL = /[\x00-\x1f\x7f-\x9f]/g;
const INLINE = /^((?:[a-z]:[\\/])?[^:]+):(\d+)(?::(\d+))?(?::[ \t]*|[ \t]+-[ \t]+)(?:(fatal error|error|warning)(?:\s+[\w-]+)?:\s*)?(.+)$/i;
const PARENTHESIZED = /^(?:\d+>)?(.+?)\((\d+)(?:,\s*(\d+))?\):\s*(fatal error|error|warning)(?:\s+[\w-]+)?:\s*(.+)$/i;
const RUST_HEADER = /^(error|warning)(?:\[[A-Z0-9_-]+\])?:\s*(.+)$/i;
const RUST_LOCATION = /^-->\s+((?:[a-z]:[\\/])?[^:]+):(\d+):(\d+)$/i;

function diagnosticText(level: string, message: string): DiagnosticText {
  const text = message.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return {
    severity: level.toLowerCase() === "warning" ? "warning" : "error",
    message: text.length > MAX_MESSAGE_LENGTH ? text.slice(0, MAX_MESSAGE_LENGTH) + "…" : text,
  };
}

function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

/** One in-memory diagnostic feed per PTY, independent of the mounted xterm. */
export class TerminalDiagnostics {
  private readonly rows = new Map<string, TerminalDiagnostic>();
  private readonly listeners = new Set<() => void>();
  private snapshot = EMPTY;
  private line = "";
  private discardLine = false;
  private afterCarriageReturn = false;
  private escape: "text" | "esc" | "intermediate" | "csi" | "string" | "stringEsc" = "text";
  private stringAllowsBell = false;
  private rustHeader: DiagnosticText | undefined;

  constructor(private readonly workspace: string) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  publish(): void {
    this.snapshot = this.rows.size ? Array.from(this.rows.values()).reverse() : EMPTY;
    for (const listener of this.listeners) listener();
  }

  clear(): void {
    // Do not interpret the tail of the pre-clear line as a fresh diagnostic.
    this.discardLine ||= this.line.length > 0 || this.escape !== "text" || this.afterCarriageReturn;
    this.line = "";
    this.rustHeader = undefined;
    this.rows.clear();
    this.publish();
  }

  resetStream(): void {
    this.line = "";
    this.discardLine = false;
    this.afterCarriageReturn = false;
    this.escape = "text";
    this.rustHeader = undefined;
  }

  append(data: string): boolean {
    let changed = false;
    let offset = 0;
    while (offset < data.length) {
      if (this.escape !== "text") {
        this.consumeEscape(data.charCodeAt(offset++));
        continue;
      }
      // Skip ordinary text in spans, including long non-diagnostic lines.
      CONTROL.lastIndex = offset;
      const control = CONTROL.exec(data);
      const end = control?.index ?? data.length;
      this.appendText(data, offset, end);
      if (!control) break;
      offset = end + 1;
      switch (data.charCodeAt(end)) {
        case 10:
          changed = this.finishLine() || changed;
          break;
        case 13:
          this.afterCarriageReturn = true;
          break;
        case 9:
          this.appendText(data, end, offset);
          break;
        case 27:
          this.escape = "esc";
          break;
        case 0x9b:
          this.escape = "csi";
          break;
        case 0x90: case 0x98: case 0x9d: case 0x9e: case 0x9f:
          this.stringAllowsBell = data.charCodeAt(end) === 0x9d;
          this.escape = "string";
          break;
        case 7:
          break;
        default:
          this.discardLine = true;
      }
    }
    return changed;
  }

  private appendText(data: string, start: number, end: number): void {
    if (start === end || this.discardLine) return;
    if (this.afterCarriageReturn) {
      this.line = "";
      this.afterCarriageReturn = false;
    }
    if (this.line.length + end - start > MAX_LINE_LENGTH) {
      this.line = "";
      this.discardLine = true;
      return;
    }
    this.line += data.slice(start, end);
  }

  private consumeEscape(code: number): void {
    switch (this.escape) {
      case "esc":
        if (code === 91) this.escape = "csi"; // ESC [
        else if (code === 93 || code === 80 || code === 88 || code === 94 || code === 95) {
          this.stringAllowsBell = code === 93; // BEL closes OSC; the other control strings need ST.
          this.escape = "string";
        }
        else if (code >= 0x20 && code <= 0x2f) this.escape = "intermediate";
        else this.escape = "text";
        break;
      case "intermediate":
        if (code < 0x20 || code > 0x2f) this.escape = "text";
        break;
      case "csi":
        if (code >= 0x40 && code <= 0x7e) this.escape = "text";
        else if (code === 27) this.escape = "esc";
        break;
      case "string":
      case "stringEsc":
        if ((this.stringAllowsBell && code === 7) || code === 0x9c || (this.escape === "stringEsc" && code === 92)) this.escape = "text";
        else this.escape = code === 27 ? "stringEsc" : "string";
        break;
    }
  }

  private finishLine(): boolean {
    const line = this.discardLine ? "" : this.line.trim();
    const previousHeader = this.rustHeader;
    this.line = "";
    this.discardLine = false;
    this.afterCarriageReturn = false;
    this.rustHeader = undefined;
    if (!line.includes(":")) return false;

    const rustLocation = previousHeader && RUST_LOCATION.exec(line);
    if (rustLocation && previousHeader) {
      return this.add(rustLocation[1], rustLocation[2], rustLocation[3], previousHeader);
    }
    const header = RUST_HEADER.exec(line);
    if (header) {
      this.rustHeader = diagnosticText(header[1], header[2]);
      return false;
    }
    const match = INLINE.exec(line) ?? PARENTHESIZED.exec(line);
    if (!match) return false;
    const [, path, row, column, level, message] = match;
    // Go compiler diagnostics have a location and message but no severity label.
    if (!level && !(column && path.endsWith(".go"))) return false;
    return this.add(path, row, column, diagnosticText(level ?? "error", message));
  }

  private add(path: string, row: string, rawColumn: string | undefined, text: DiagnosticText): boolean {
    const column = positiveInteger(rawColumn);
    if (rawColumn !== undefined && column === undefined) return false;
    const { location } = parseLocation(this.workspace, path + ":" + row);
    if (!location?.line || !text.message) return false;
    const { relative, line } = location;
    const key = JSON.stringify([relative, line, column, text.severity, text.message]);
    if (this.rows.has(key)) return false;
    this.rows.set(key, { ...text, key, relative, line, column });
    if (this.rows.size > MAX_ROWS) {
      const oldest = this.rows.keys().next().value;
      if (oldest !== undefined) this.rows.delete(oldest);
    }
    return true;
  }
}

export const emptyTerminalDiagnostics = () => EMPTY;
export const subscribeToNoTerminalDiagnostics = () => () => {};
