import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";
import { findCompletionSuffix, type CompletionSample } from "./editor-completion";

function complete(
  marked: string,
  peers: () => Iterable<CompletionSample> = () => [],
  index: () => { name: string; isDir: boolean }[] = () => [],
) {
  const pos = marked.indexOf("|");
  const state = EditorState.create({ doc: marked.replace("|", "") });
  return findCompletionSuffix(state.doc, pos, peers, index);
}

const sample = (text: string, truncated = false) => ({ text, truncated });
const file = (name: string) => ({ name, isDir: false });

describe("local completion candidates", () => {
  it("prefers the nearest document match without consulting lower-priority sources", () => {
    const peers = vi.fn(() => [sample("renderPeer")]);
    const index = vi.fn(() => [file("renderFile.ts")]);
    expect(complete("renderFarAway\n" + " ".repeat(200) + "renderNear\nren|", peers, index)).toBe("derNear");
    expect(peers).not.toHaveBeenCalled();
    expect(index).not.toHaveBeenCalled();
  });

  it("prefers an open buffer over an index match and supports case-sensitive Unicode identifiers", () => {
    const index = vi.fn(() => [file("工作入口.ts")]);
    expect(complete("工作|", () => [sample("工作草稿")], index)).toBe("草稿");
    expect(index).not.toHaveBeenCalled();
    expect(complete("RenderValue\nren|")).toBeNull();
    expect(complete("const $définitif = 1\n$dé|!")).toBe("finitif");
  });

  it("derives complete identifiers from existing file names, skipping dirs and hidden files", () => {
    const entries = [
      { name: "useBad", isDir: true }, file(".useAnother"), file("use.ts"), file("useDialog.test.ts"),
      file("apply-usePreview.ts"), file("123useFake.ts"),
    ];
    expect(complete("use|", () => [], () => entries)).toBe("Dialog");
    expect(complete("useP|", () => [], () => entries)).toBe("review");
    expect(complete("useB|", () => [], () => entries)).toBeNull();
  });

  it.each(["ren|derMore", "r|", "99ren|", "a".repeat(100) + "ren|"])(
    "rejects an incomplete or oversized prefix at %s", (input) => {
      const peers = vi.fn(() => [sample("renderMore")]);
      expect(complete(input, peers)).toBeNull();
      expect(peers).not.toHaveBeenCalled();
    },
  );

  it("skips clipped identifiers and stops scanning outside the document window", () => {
    const far = "renderRemote " + " ".repeat(12_001) + "ren|";
    expect(complete(far, () => [sample("renderClip", true)], () => [file("renderFallback.ts")])).toBe("derFallback");
    expect(complete("ren|\n" + " ".repeat(11_990) + "renderBoundaryLong")).toBeNull();
  });
});
