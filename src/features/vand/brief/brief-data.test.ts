import { describe, expect, it, vi } from "vitest";
import { MAX_EXCERPT_CHARS, MAX_IMAGE_BYTES, MAX_TEXT_BYTES, readBriefFile } from "./brief-data";

const hidden = "[local path hidden]";
const read = (file: File) => readBriefFile(file, hidden, new AbortController().signal);

describe("brief file previews", () => {
  it("reads a bounded UTF-8 prefix and reports a clipped excerpt", async () => {
    const file = new File(["界".repeat(MAX_TEXT_BYTES)], "D:/Private/mockup.md");
    const slice = vi.spyOn(file, "slice");
    expect(await read(file)).toEqual({ file: {
      kind: "text", name: "mockup.md", text: "界".repeat(MAX_EXCERPT_CHARS), truncated: true,
    } });
    expect(slice).toHaveBeenCalledExactlyOnceWith(0, MAX_TEXT_BYTES);
  });

  it("redacts common absolute paths while preserving web URLs and text", async () => {
    const source = String.raw`Image at "C:\Users\example\hero shot.png".
Backup at \\test-host\share\hero.png
Local copy file:///D:/work/hero.png
Review /home/example/hero.png
URL https://example.org/review/hero.png`;
    const result = await read(new File([source], "note.txt"));
    expect(result).toEqual({ file: {
      kind: "text", name: "note.txt", truncated: false,
      text: `Image at "${hidden}".\nBackup at ${hidden}\nLocal copy ${hidden}\nReview ${hidden}\nURL https://example.org/review/hero.png`,
    } });
  });

  it("rejects common credential filenames before reading", async () => {
    const file = new File(["hello"], ".env.txt");
    const slice = vi.spyOn(file, "slice");
    expect(await read(file)).toEqual({ issue: "sensitiveFile" });
    expect(slice).not.toHaveBeenCalled();
  });

  it("rejects likely secrets from the inspected prefix", async () => {
    const file = new File(["design handoff\nservice_password: sample-value"], "handoff.md");
    expect(await read(file)).toEqual({ issue: "sensitiveFile" });
  });

  it("rejects binary text, unsupported documents and spoofed images", async () => {
    expect(await read(new File([new Uint8Array([0xff, 0xfe])], "binary.txt"))).toEqual({ issue: "invalidText" });
    expect(await read(new File(["<svg/>"], "mockup.svg"))).toEqual({ issue: "unsupportedFile" });
    expect(await read(new File(["<svg/>"], "mockup.png"))).toEqual({ issue: "invalidImage" });
  });

  it("checks image size before reading bytes", async () => {
    const file = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], "large.png");
    const slice = vi.spyOn(file, "slice");
    expect(await read(file)).toEqual({ issue: "largeImage" });
    expect(slice).not.toHaveBeenCalled();
  });
});

