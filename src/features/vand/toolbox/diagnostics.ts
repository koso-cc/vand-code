import type { Message } from "@/lib/ipc";

const runners = [
  ["Vitest", /\bvitest\b/i], ["Jest", /\bjest\b/i], ["Playwright", /\bplaywright\s+test\b/i],
  ["pytest", /\bpytest\b/i], ["unittest", /\bunittest\b/i], ["Cargo", /\bcargo\s+(?:test|check|clippy|build)\b/i],
  ["Go", /\bgo\s+(?:test|build|vet)\b/i], [".NET", /\bdotnet\s+(?:test|build)\b/i],
  ["TypeScript", /\btsc\b/i], ["Node", /\bnode\s+--test\b/i],
  ["npm", /\bnpm\s+(?:run\s+)?(?:test|lint|build|typecheck)\b/i],
  ["pnpm", /\bpnpm\s+(?:run\s+)?(?:test|lint|build|typecheck)\b/i],
  ["Yarn", /\byarn\s+(?:run\s+)?(?:test|lint|build|typecheck)\b/i],
  ["Bun", /\bbun\s+(?:run\s+)?(?:test|lint|build|typecheck)\b/i],
] as const;

export const MAX_EVIDENCE = 1800;
export function excerpt(source: string) {
  // Omit whole suspect lines. The excerpt remains editable and is never
  // forwarded on open. Avoid splitting a key or a line at the sample edge.
  if (/-----BEGIN [^-\n]*PRIVATE KEY-----/i.test(source)) return "";
  const lines = source.slice(-16000).split(/\r?\n/);
  if (source.length > 16000) lines.shift();
  const clean = lines.map(s => s.replace(/\x1b\[[\d;]*m/g, "").trim())
    .filter(s => s && s.length <= 420 && !/passw(?:or)?d|password|secret|cookie|api.?key|credential|auth(?:orization)?\s*[:=]|bearer\s|token|private.?key|sk-[\w-]{8}|gh[pousr]_|https?:\/\/|[a-z0-9_+/=-]{36}|\.env\b|[^\s@]+@[^\s@]+|密钥|密码|令牌/i.test(s))
    .map(s => s.replace(/(?:[A-Za-z]:[\\/]|\/)(?:Users|home)[\\/][^\\/\s]+/gi, "~"));
  const highlight = clean.findIndex(line => /\b(?:FAIL|error|panic|exception|expected|assertionerror)\b|失败|错误/i.test(line));
  const start = Math.max(0, highlight < 0 ? clean.length - 10 : highlight - 1);
  return Array.from(clean.slice(start, start + 12).join("\n")).slice(0, MAX_EVIDENCE).join("");
}

export function lastFailure(messages: readonly Message[]) {
  // Only use an actual result receipt. A shell search with no matches exits
  // with code 1 too, so require a recognizable test/build invocation.
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i];
    if (row.live || row.role !== "tool" || !row.result || !row.args) continue;
    const args = row.args as Record<string, unknown>;
    const command = args.command ?? args.cmd;
    if (typeof command !== "string") continue;
    const runner = runners.find(([, re]) => re.test(command))?.[0];
    if (!runner || /^\s*(?:echo|rg|grep|cat|type|write-output)\b/i.test(command)) continue;
    const result = row.result as Record<string, unknown>;
    const code = result.exitCode ?? result.exit_code;
    if (typeof code !== "number" || !Number.isSafeInteger(code)) continue;
    if (code === 0) continue;
    const output = result.aggregatedOutput ?? result.stderr ?? result.output ?? result.stdout;
    return { runner, code, seq: row.seq, output: typeof output === "string" ? excerpt(output) : "" };
  }
  return null;
}

export function diagnosis(text: string) {
  if (/not found|cannot find module|modulenotfounderror|enoent|找不到/i.test(text)) return "missing";
  if (/error TS\d{3,5}|type mismatch|mismatched types|类型错误/i.test(text)) return "type";
  if (/assertionerror|\bexpected\b|assert_eq|断言/i.test(text)) return "assert";
  if (/timeout|timed out|超时/i.test(text)) return "timeout";
  return "unknown";
}
