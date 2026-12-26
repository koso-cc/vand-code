import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { invoke } from "@tauri-apps/api/core";
import {
  blueprintCategories, blueprintTemplateIds, blueprintTemplates, buildBlueprint, filterBlueprints,
  MAX_BLUEPRINT_BRIEF_LENGTH, MAX_BLUEPRINT_NODES, MAX_BLUEPRINT_ROWS, planBlueprint,
  type BlueprintTemplate,
} from "./blueprints-core";
import { blueprintCopy, type BlueprintLanguage } from "./blueprints.copy";
import { inputs, mayConnect } from "./studio";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ notifyTurnComplete: vi.fn(), notifyTurnError: vi.fn() }));

const languages: BlueprintLanguage[] = ["zh", "en", "ko"];
const native = vi.mocked(invoke);

function plan(brief: string, language: BlueprintLanguage = "en", template?: BlueprintTemplate) {
  const result = planBlueprint(brief, language, template);
  if (!result) throw new Error("Expected a blueprint plan");
  return result;
}

function validateBoard(board: ReturnType<typeof buildBlueprint>) {
  expect(board.id).toBeTruthy();
  expect(board.name.length).toBeLessThanOrEqual(60);
  expect(board.nodes.length).toBeGreaterThan(0);
  expect(board.nodes.length).toBeLessThanOrEqual(MAX_BLUEPRINT_NODES);
  expect(new Set(board.nodes.map(node => node.id)).size).toBe(board.nodes.length);
  expect(new Set(board.edges.map(edge => edge.id)).size).toBe(board.edges.length);
  const graph = { ...board, edges: [] as typeof board.edges };
  for (const edge of board.edges) {
    expect(mayConnect(graph, edge.source, edge.target)).toBe(true);
    graph.edges.push(edge);
  }
  for (const node of board.nodes) {
    expect(node.type).toBe("creative");
    if (node.data.kind !== "audio") expect(node.data.text.trim()).not.toBe("");
    expect(node.data).not.toHaveProperty("group");
    expect(node.data).not.toHaveProperty("model");
    expect(node.data).not.toHaveProperty("asset");
    expect(node.data).not.toHaveProperty("run");
    expect(Number.isFinite(node.position.x) && Number.isFinite(node.position.y)).toBe(true);
    if (node.data.kind === "prompt") continue;
    const upstream = board.edges.filter(edge => edge.target === node.id)
      .map(edge => board.nodes.find(source => source.id === edge.source)!);
    expect(upstream.some(source => source.data.kind === "prompt")).toBe(true);
    const combined = inputs(board, node, []);
    expect(combined.prompt.trim()).not.toBe("");
    const limit = node.data.kind === "audio" ? 1000 : node.data.kind === "music" ? 3000 : 4000;
    expect(combined.prompt.length).toBeLessThanOrEqual(limit);
    if (node.data.kind === "audio" || node.data.kind === "music") {
      expect(upstream.every(source => source.data.kind === "prompt")).toBe(true);
      expect(combined.references).toEqual([]);
      expect(combined.missing).toBe(false);
    }
  }
}

beforeEach(() => {
  native.mockReset();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe("blueprint catalog", () => {
  it("offers six distinct templates across four categories with complete trilingual copy", () => {
    expect(blueprintTemplateIds).toHaveLength(6);
    expect(new Set(Object.values(blueprintTemplates))).toEqual(new Set(blueprintCategories));
    for (const language of languages) {
      expect(Object.keys(blueprintCopy[language].ui)).toEqual(Object.keys(blueprintCopy.en.ui));
      for (const id of blueprintTemplateIds) {
        const copy = blueprintCopy[language].templates[id];
        expect(copy.title && copy.description && copy.example && copy.instruction).toBeTruthy();
        validateBoard(buildBlueprint(plan("", language, id)));
      }
    }
  });

  it("searches normalized keywords across languages and combines search with category", () => {
    expect(filterBlueprints("  ＰＯＳＴＥＲ  ", "all", "en")).toEqual(["poster"]);
    expect(filterBlueprints("shot list", "image", "zh")).toEqual(["storyboard"]);
    expect(filterBlueprints("이미지 변형", "all", "ko")).toEqual(["variations"]);
    expect(filterBlueprints("配乐", "music", "en")).toEqual(["music"]);
    expect(filterBlueprints("poster", "music", "en")).toEqual([]);
    expect(filterBlueprints("no-such-template", "all", "zh")).toEqual([]);
  });
});

describe("local intent planning", () => {
  it("keeps empty smart requests empty and supports each template's example", () => {
    expect(planBlueprint(" \n ", "zh")).toBeNull();
    for (const id of blueprintTemplateIds) expect(plan("", "en", id).template).toBe(id);
  });

  it.each([
    ["给陶杯做商品海报", "poster"],
    ["Plan a storyboard in four shots for a hiking story", "storyboard"],
    ["고양이 숏폼 동영상을 세 컷으로 구성", "shortVideo"],
    ["Three image variations of a green bottle", "variations"],
    ["给咖啡馆的开业活动做配音", "voiceover"],
    ["Warm background music for a café", "music"],
    ["A soundtrack for a product video", "music"],
    ["Voiceover for a short film", "voiceover"],
    ["为视频做一段背景音乐", "music"],
    ["给短片准备中文配音", "voiceover"],
    ["视频配乐，温暖的器乐", "music"],
    ["동영상용 배경 음악", "music"],
    ["영상에 쓸 내레이션", "voiceover"],
  ] as const)("recognizes %s", (brief, expected) => {
    expect(plan(brief).template).toBe(expected);
  });

  it.each([
    ["中文", "做 3 个镜头的短视频，不要背景音乐和配音"],
    ["English", "A 3-shot video without voiceover or background music"],
    ["한국어", "3컷 동영상. 배경 음악 없이, 내레이션 없이"],
  ])("respects negated tracks in %s", (_, brief) => {
    const result = plan(brief);
    expect(result.template).toBe("shortVideo");
    expect(result.rows).toHaveLength(3);
    expect(result.rows.flatMap(row => row.media).some(media => media.kind === "audio" || media.kind === "music")).toBe(false);
  });

  it("keeps each supplied shot note on its own row and preserves requested voiceover text", () => {
    const result = plan("咖啡馆 3 个镜头短视频，配音和背景音乐。\n镜头 1：晨雾中的木门。\n镜头 2：咖啡倒入陶杯。\n镜头 3：客人在窗边举杯。\n配音：周六来喝一杯。", "zh");
    expect(result.template).toBe("shortVideo");
    expect(result.rows).toHaveLength(5);
    expect(result.rows[0].prompt).toContain("晨雾中的木门");
    expect(result.rows[0].prompt).not.toContain("咖啡倒入陶杯");
    expect(result.rows[1].prompt).toContain("咖啡倒入陶杯");
    expect(result.rows[1].prompt).not.toContain("客人在窗边举杯");
    expect(result.rows[2].prompt).toContain("客人在窗边举杯");
    expect(result.rows[2].prompt).not.toContain("周六来喝一杯");
    expect(result.rows[3].media[0].kind).toBe("audio");
    expect(result.rows[3].prompt).toBe("周六来喝一杯。");
    expect(result.rows[4].media[0].kind).toBe("music");
  });

  it("extracts a separate spoken line without adding narration instructions to the exact text", () => {
    const board = buildBlueprint(plan("A short video in 2 shots.\nShot 1: A cup.\nShot 2: A window.\nVoiceover: Good morning, come on in.\nBackground music: Soft jazz at a slow tempo."));
    const voice = board.nodes.find(node => node.data.kind === "audio")!;
    const music = board.nodes.find(node => node.data.kind === "music")!;
    expect(inputs(board, voice, []).prompt).toBe("Good morning, come on in.");
    expect(inputs(board, music, []).prompt).toContain("Soft jazz at a slow tempo.");
    expect(inputs(board, music, []).prompt).not.toContain("Good morning");
    const video = board.nodes.findLast(node => node.data.kind === "video")!;
    expect(inputs(board, video, []).prompt).not.toContain("Good morning");
  });

  it.each([
    "Shot 1: A lighthouse.\nShot 2: A harbor.",
    "镜头一：一座灯塔。镜头二：一处港口。",
    "컷 1: 등대.\n컷 2: 항구.",
    "1. A lighthouse.\n2. A harbor.",
    "Shot １：A lighthouse.\nShot ２：A harbor.",
  ])("recognizes explicit shot notes and uses their actual count", brief => {
    const result = plan(brief);
    expect(result.template).toBe("storyboard");
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].prompt).not.toContain(result.rows[1].prompt.split(" — ").at(-1));
  });

  it("honors a selected template and gives variations different direction prompts", () => {
    const selected = plan("A coffee video with music", "en", "poster");
    expect(selected.template).toBe("poster");
    expect(selected.rows).toHaveLength(1);
    const variations = plan("A glazed cup in 4 variations", "en", "variations");
    expect(variations.rows).toHaveLength(4);
    expect(new Set(variations.rows.map(row => row.prompt)).size).toBe(4);
  });
});

describe("board graph and boundaries", () => {
  it("links each shot's prompt to both media nodes and its image only to the corresponding video", () => {
    const result = plan("A 3-shot short video with voiceover and music");
    const board = buildBlueprint(result);
    expect(board.nodes).toHaveLength(13);
    expect(board.edges).toHaveLength(11);
    validateBoard(board);
    const images = board.nodes.filter(node => node.data.kind === "image");
    const videos = board.nodes.filter(node => node.data.kind === "video");
    for (const [index, video] of videos.entries()) {
      expect(inputs(board, video, []).missing).toBe(true);
      images[index].data.asset = { id: "fixture-" + index, bytes: 1, mime: "image/png" };
      const combined = inputs(board, video, []);
      expect(combined.references).toEqual(["fixture-" + index]);
      expect(combined.missing).toBe(false);
      expect(combined.prompt).toContain(result.rows[index].prompt);
      expect(combined.prompt).toContain(result.rows[index].media[1].text);
      if (index) expect(video.position.y - videos[index - 1].position.y).toBeGreaterThanOrEqual(500);
    }
    for (const edge of board.edges) {
      const from = board.nodes.find(node => node.id === edge.source)!;
      const to = board.nodes.find(node => node.id === edge.target)!;
      if (from.data.kind === "image") expect(to.position.y).toBeLessThan(from.position.y);
    }
  });

  it.each(["999999999999 shots", "一百个镜头", "twelve shots", "99999999999999999999999999999999999999999999999 scenes"])(
    "bounds oversized requests containing %s",
    quantity => {
      const result = plan("A short video with " + quantity + ", voiceover and music");
      expect(result.limited).toBe(true);
      validateBoard(buildBlueprint(result));
    },
  );

  it("caps six shots and two sound rows, and reports a clipped explicit shot", () => {
    const result = plan("99 shots of a video with voiceover and background music");
    expect(result.limited).toBe(true);
    expect(result.rows).toHaveLength(MAX_BLUEPRINT_ROWS + 2);
    const board = buildBlueprint(result);
    expect(board.nodes).toHaveLength(MAX_BLUEPRINT_NODES);
    expect(board.edges).toHaveLength(20);
    const notes = plan("镜头一：灯塔。\n镜头七：港口。", "zh");
    expect(notes.rows).toHaveLength(MAX_BLUEPRINT_ROWS);
    expect(notes.limited).toBe(true);
  });

  it("bounds merged prompts and board names without broken emoji at the character boundary", () => {
    const result = plan("x".repeat(MAX_BLUEPRINT_BRIEF_LENGTH - 1) + "🌊tail", "en", "shortVideo");
    const board = buildBlueprint(result);
    validateBoard(board);
    expect(JSON.stringify(board)).not.toMatch(/\\ud83c/u);
    expect(board.nodes.filter(node => node.data.kind === "prompt").every(node => node.data.text.length < 2100)).toBe(true);
    const voiceover = plan("🌊".repeat(MAX_BLUEPRINT_BRIEF_LENGTH), "en", "voiceover");
    expect(voiceover.voiceoverLimited).toBe(true);
    validateBoard(buildBlueprint(voiceover));
    expect(plan("0 shots for a video").rows).toHaveLength(1);
  });

  it("creates independent boards without changing the plan, local storage, network or billing", () => {
    const result = plan("A 2-shot film with narration and music");
    const snapshot = JSON.stringify(result);
    const storage = JSON.stringify(localStorage);
    const first = buildBlueprint(result), second = buildBlueprint(result);
    expect(first.id).not.toBe(second.id);
    expect(first.nodes.some(node => second.nodes.some(other => node.id === other.id))).toBe(false);
    first.nodes[0].data.text = "Edited";
    first.edges.pop();
    expect(JSON.stringify(result)).toBe(snapshot);
    expect(second.nodes[0].data.text).not.toBe("Edited");
    expect(JSON.stringify(localStorage)).toBe(storage);
    expect(native).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves graph invariants across arbitrary briefs, locales and templates", () => {
    fc.assert(fc.property(
      fc.string({ minLength: 1, maxLength: 2600 }),
      fc.constantFrom(...languages),
      fc.constantFrom(...blueprintTemplateIds),
      (brief, language, template) => validateBoard(buildBlueprint(plan(brief, language, template))),
    ), { numRuns: 80 });
  });
});
