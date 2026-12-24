import { describe, expect, it, vi } from "vitest";
import { TerminalDiagnostics } from "./diagnostics";

const workspace = "D:\\Projects\\Vand Code";

function collect(feed: TerminalDiagnostics, ...chunks: string[]) {
  let changed = false;
  for (const chunk of chunks) changed = feed.append(chunk) || changed;
  if (changed) feed.publish();
  return feed.getSnapshot();
}

describe("terminal diagnostics", () => {
  it.each([
    ["src/main.ts:25:7 - error TS2322: Type mismatch", "src/main.ts", 25, 7, "error", "Type mismatch"],
    ["./src/main.ts(4, 2): warning TS1234: Check type", "src/main.ts", 4, 2, "warning", "Check type"],
    ["src/main.cc:7:3: fatal error: header not found", "src/main.cc", 7, 3, "error", "header not found"],
    ["d:\\projects\\vand code\\src\\有 空格.c:11: warning: unused", "src/有 空格.c", 11, undefined, "warning", "unused"],
    ["1>D:\\Projects\\Vand Code\\src\\build.cs(9,2): error CS1002: ; expected", "src/build.cs", 9, 2, "error", "; expected"],
    ["pkg/app.go:13:4: undefined: helper", "pkg/app.go", 13, 4, "error", "undefined: helper"],
    ["error[E0308]: mismatched types\n --> src/lib.rs:17:8", "src/lib.rs", 17, 8, "error", "mismatched types"],
  ])("parses %s", (output, relative, line, column, severity, message) => {
    const feed = new TerminalDiagnostics(workspace);
    expect(collect(feed, output + "\r\n")).toEqual([
      expect.objectContaining({ relative, line, column, severity, message }),
    ]);
  });

  it("assembles split rows and colors while ignoring overwritten text and opaque control strings", () => {
    const output = "old.c:1: warning: overwritten\r\x1b[2K" +
      "\x1b]0;bad.c:1: error: title\nspoof.c:9: error: hidden\n\x1b\\" +
      "\x1bPopaque\x07\nstill-hidden.c:5: error: control payload\n\x1b\\" +
      "\x1b[31msrc/a.cc\x1b[0m:5:4: \x1b[31merror:\x1b[0m broken\r\n";
    const feed = new TerminalDiagnostics("/projects/vand");
    const expected = collect(feed, output);
    expect(expected).toEqual([expect.objectContaining({ relative: "src/a.cc", message: "broken" })]);
    for (let split = 0; split <= output.length; split++) {
      expect(collect(new TerminalDiagnostics("/projects/vand"), output.slice(0, split), output.slice(split))).toEqual(expected);
    }
  });

  it("rejects external, traversal, ambiguous and invalid locations", () => {
    const feed = new TerminalDiagnostics(workspace);
    const invalid = [
      "../other/a.ts:2: error: parent traversal",
      "src/../a.ts:2: error: ambiguous location",
      "D:\\Projects\\Vand Code Other\\a.ts:2: error: different workspace",
      "E:\\Projects\\Vand Code\\a.ts:2: error: different drive",
      "\\\\server\\share\\a.ts:2: error: remote path",
      "https://fake.invalid/a.ts:2: error: URL",
      "D:a.ts:2: error: drive-relative path",
      "src/AUX.ts:2: error: device",
      "src/a.ts:0: error: invalid line",
      "src/a.ts:9007199254740992: error: unsafe line",
      "src/a.ts:2:0: error: invalid column",
      "src/a.ts:2:4: ordinary output",
      "error: missing source location",
      "ordinary output",
      "--> no-header.rs:9:1",
    ];
    expect(collect(feed, invalid.join("\n") + "\n")).toEqual([]);
    const unix = new TerminalDiagnostics("/projects/vand");
    expect(collect(unix, "/projects/Vand/a.c:2: error: wrong case\n/projects/vand/x.c:3: error: valid\n"))
      .toEqual([expect.objectContaining({ relative: "x.c", line: 3 })]);
  });

  it("discards long lines, bounds display text, and limits the newest distinct rows", () => {
    const feed = new TerminalDiagnostics(workspace);
    const listener = vi.fn();
    const unsubscribe = feed.subscribe(listener);
    const oversize = "x".repeat(100_000);
    expect(collect(feed, oversize, "spoof.c:1: error: suffix\n")).toEqual([]);
    const rows = Array.from({ length: 110 }, (_, index) => "src/main.ts:" + (index + 1) + ": error: bad type\n");
    const snapshot = collect(feed, rows.join(""), "msg.c:7: error: \u202es" + "x".repeat(500) + "\n");
    expect(snapshot).toHaveLength(100);
    expect(snapshot[0].message).toBe("s" + "x".repeat(319) + "…");
    expect(snapshot[1].line).toBe(110);
    expect(snapshot.at(-1)?.line).toBe(12);
    expect(collect(feed, rows[109])).toBe(snapshot);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    feed.clear();
    expect(feed.getSnapshot()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("clears pending diagnostics and drops partial rows from a previous shell", () => {
    const feed = new TerminalDiagnostics(workspace);
    collect(feed, "src/old.c:2: error: old\nerror: forgotten Rust header\n");
    feed.clear();
    expect(collect(feed, " --> src/forgotten.rs:4:5\n")).toEqual([]);
    collect(feed, "partial pre-clear line ");
    feed.clear();
    expect(collect(feed, "spoof.c:2: error: leftover\n")).toEqual([]);
    expect(collect(feed, "src/old.c:2: error: old\n")).toHaveLength(1);
    collect(feed, "\x1b]0;unfinished sequence");
    feed.resetStream();
    expect(collect(feed, "fresh.c:8: error: new shell\n")).toHaveLength(2);
  });
});
