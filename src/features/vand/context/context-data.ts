import { stripAgentBlock } from "@/features/chat/components/agent-block";
import { occupancyUsageOf, parseUsage, reportedContextWindow } from "@/features/chat/usage";
import type { Message } from "@/lib/ipc";

export function contextTokens(usage: unknown) {
  const occupancy = occupancyUsageOf(usage);
  const parsed = parseUsage(occupancy);
  const snapshot = occupancy as { info?: unknown; last_token_usage?: unknown } | null;
  const info = snapshot?.info ?? snapshot;
  const counters = ((info as typeof snapshot)?.last_token_usage ?? info) as {
    total_tokens?: unknown; totalTokens?: unknown;
  } | null;
  // parseUsage omits zero-token reports. A reported zero still differs from missing data.
  const total = counters?.total_tokens ?? counters?.totalTokens ?? parsed?.total;
  const used = typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : undefined;
  const window = reportedContextWindow(occupancy);
  const remaining = used !== undefined && window !== undefined ? Math.max(0, window - used) : undefined;
  return { used, window, remaining };
}

function mentionPaths(text: string) {
  // Match the absolute @path syntax that the composer serializes, including quotes for spaces.
  return Array.from(text.matchAll(/@(?:"(\/[^"]+)"|(\/[^\s@]+))/g), ([, quoted, plain]) => {
    const path = quoted ?? plain;
    return /^\/[a-z]:\//i.test(path) ? path.slice(1) : path;
  });
}

export function explicitContextPaths(messages: readonly Message[], draft: string) {
  const paths = new Set<string>();
  for (const message of messages) {
    if (message.role !== "user") continue;
    for (const path of mentionPaths(stripAgentBlock(message.text).text)) paths.add(path);
  }
  return { historyPaths: [...paths], draftPaths: [...new Set(mentionPaths(draft))] };
}
