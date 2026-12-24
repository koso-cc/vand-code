import { describe, expect, it } from "vitest";
import { projectHits, validSearchQuery } from "./project-search";

describe("workspace search results", () => {
  it("accepts indexed native Windows locations and discards invalid, duplicate, and sensitive locations", () => {
    const index = ["src/main.ts", "src/credentials.json", "private/cert.pem", ".config/settings.ts", "src/folder"]
      .map((rel) => ({ rel, isDir: rel === "src/folder" }));
    const hits = [
      { path: "\\\\?\\D:\\repo\\src\\main.ts", line: 2 },
      { path: "D:/repo/src/main.ts", line: 2 },
      { path: "D:/repo/src/main.ts", line: 0 },
      { path: "D:/repo/src/main.ts", line: 1.5 },
      { path: "D:/repo/src/main.ts", line: Number.MAX_SAFE_INTEGER + 1 },
      { path: "D:/repo/src/main.ts:5", line: 2 },
      { path: "D:/repo/src/../src/main.ts", line: 2 },
      { path: "src/main.ts", line: 3 },
      { path: "D:/repo-other/src/main.ts", line: 2 },
      { path: "D:/repo/src/unindexed.ts", line: 2 },
      { path: "D:/repo/src/credentials.json", line: 2 },
      { path: "D:/repo/private/cert.pem", line: 2 },
      { path: "D:/repo/.config/settings.ts", line: 2 },
      { path: "D:/repo/src/folder", line: 2 },
    ].map((hit) => ({ ...hit, text: "needle" }));
    expect(projectHits("D:/repo", index, hits, "content", "needle")).toEqual({
      results: [{ relative: "src/main.ts", line: 2, kind: "match" }], total: 1, nativeLimitReached: false,
    });
  });

  it("accepts verbatim UNC hits for the canonical network workspace", () => {
    const result = projectHits("\\\\host\\share\\repo", [{ rel: "main.ts", isDir: false }], [
      { path: "\\\\?\\UNC\\host\\share\\repo\\main.ts", line: 1, text: "needle" },
    ], "content", "needle");
    expect(result.results[0]).toEqual({ relative: "main.ts", line: 1, kind: "match" });
  });

  it("uses whole case-sensitive identifiers and puts likely declarations ahead of other matches", () => {
    const index = [{ rel: "file.ts", isDir: false }];
    const lines = ["some.$变量()", "export function*$变量() {", "some.pre$变量()", "some.$变量2()", "// $变量", "x".repeat(196) + " $变量"];
    const hits = lines.map((text, i) => ({ path: "/repo/file.ts", line: i + 1, text }));
    hits.push({ path: "/repo/file.ts", line: 7, text: "const $Variable = 1" });
    expect(projectHits("/repo", index, hits, "symbol", "$变量").results.map(({ line, kind }) => [line, kind])).toEqual([
      [2, "definition"], [1, "referenceCandidate"], [5, "referenceCandidate"],
    ]);
    const caseHits = ["readFile()", "ReadFile()"].map((text, i) => ({ path: "/repo/file.ts", line: i + 1, text }));
    expect(projectHits("/repo", index, caseHits, "symbol", "readFile").results.map(({ line }) => line)).toEqual([1]);
  });

  it("bounds query input and rejects expressions in symbol mode", () => {
    expect(validSearchQuery("symbol", "read_file")).toBe(true);
    expect(validSearchQuery("symbol", "$变量")).toBe(true);
    expect(validSearchQuery("symbol", "obj.method")).toBe(false);
    expect(validSearchQuery("symbol", "123")).toBe(false);
    expect(validSearchQuery("content", "[] literal query")).toBe(true);
    expect(validSearchQuery("content", "a\u0000b")).toBe(false);
    expect(validSearchQuery("content", "a".repeat(161))).toBe(false);
  });
});
