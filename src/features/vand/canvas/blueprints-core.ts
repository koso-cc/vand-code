import type { Board, Tile } from "./studio";
import { blueprintCopy, type BlueprintLanguage } from "./blueprints.copy";

export const MAX_BLUEPRINT_BRIEF_LENGTH = 1800;
export const MAX_BLUEPRINT_ROWS = 6;
export const MAX_BLUEPRINT_NODES = MAX_BLUEPRINT_ROWS * 3 + 4;
export const MAX_BLUEPRINT_VOICEOVER_LENGTH = 1000;

export const blueprintCategories = ["image", "video", "audio", "music"] as const;
type MediaKind = (typeof blueprintCategories)[number];

export const blueprintTemplates = {
  poster: "image",
  storyboard: "image",
  shortVideo: "video",
  variations: "image",
  voiceover: "audio",
  music: "music",
} as const satisfies Record<keyof typeof blueprintCopy.en.templates, MediaKind>;

export type BlueprintTemplate = keyof typeof blueprintTemplates;
export const blueprintTemplateIds = Object.keys(blueprintTemplates) as BlueprintTemplate[];

type BlueprintRow = {
  label: string;
  prompt: string;
  media: { kind: MediaKind; text: string }[];
};

type BlueprintPlan = {
  template: BlueprintTemplate;
  name: string;
  rows: BlueprintRow[];
  limited: boolean;
  voiceoverLimited: boolean;
};

export function filterBlueprints(query: string, category: MediaKind | "all", language: BlueprintLanguage) {
  const words = query.normalize("NFKC").toLowerCase().split(/\s+/u).filter(Boolean);
  return blueprintTemplateIds.filter(id => {
    if (category !== "all" && blueprintTemplates[id] !== category) return false;
    const { title, description, keywords } = blueprintCopy[language].templates[id];
    const searchable = [title, description, keywords, id].join(" ").normalize("NFKC").toLowerCase();
    return words.every(word => searchable.includes(word));
  });
}

const videoWords = /\b(?:videos?|reels?|shorts|films?|clips?|animations?)\b|短视频|短片|视频|影片|动画|숏폼|쇼츠|동영상|영상|애니메이션/iu;
const storyWords = /\b(?:storyboards?|story\s+boards?|shot\s+lists?)\b|分镜|分鏡|故事板|스토리보드|콘티/iu;
const posterWords = /\b(?:posters?|banners?|thumbnails?|product\s+(?:hero|image)|key\s+visual)\b|海报|海報|商品主图|电商主图|宣传图|封面|포스터|썸네일|상품\s*대표\s*이미지/iu;
const variationWords = /\b(?:variations?|variants?|alternatives?|visual\s+directions?)\b|变体|變體|多款|多版|图像方案|시안|변형|여러\s*(?:이미지|버전)/iu;
const voiceWords = /\b(?:voice[\s-]?overs?|narrations?|dubbing|spoken\s+(?:word|lines?)|speech|podcasts?|tts)\b|配音|旁白|口播|台词|朗读|人声|내레이션|나레이션|더빙|목소리|대사|낭독|음성/iu;
const musicWords = /\b(?:(?:background\s+)?music|soundtracks?|bgm|instrumentals?)\b|配乐|配樂|背景音乐|背景音樂|音乐|音樂|伴奏|배경\s*음악|음악|반주|사운드트랙/iu;
const negatedPrefix = /\b(?:no|without|exclude|omit|avoid|skip|(?:do not|don't)\s+(?:add|use))\b(?:[\s-]+[\p{L}]+){0,5}\s*$|(?:不要|不需要|无需|不用|不加|去掉)(?:[\p{L} ]{0,12})$|无\s*$/iu;
const negatedSuffix = /^\s*(?:없이|빼고|제외|필요\s*없|넣지\s*말|사용하지\s*않)/u;

// Limit before parsing and avoid splitting an emoji's surrogate pair.
function boundedText(value: string, max: number) {
  return value.trim().slice(0, max).replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
}

const numberWords: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  零: 0, "〇": 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10,
};
const quantity = "[0-9０-９]+|[零〇一二两兩三四五六七八九十百千]{1,4}|" +
  Object.keys(numberWords).filter(word => /^[a-z가-힣]/u.test(word)).join("|");
const shotUnits = "shots?\\b|scenes?\\b|镜头|鏡頭|场景|場景|컷|장면";
const imageUnits = "images?\\b|variations?\\b|variants?\\b|options?\\b|[张張幅]\\s*(?:图|圖|照片)?|" +
  "(?:个|個)?\\s*(?:变体|變體|方案)|(?:개\\s*)?(?:이미지|시안)|장\\b";
const shotCountPattern = new RegExp("(?:^|[^a-z0-9])(" + quantity +
  ")[\\s-]*(?:个|個|개의?)?\\s*(?:" + shotUnits + ")", "iu");
const imageCountPattern = new RegExp("(?:^|[^a-z0-9])(" + quantity + ")[\\s-]*(?:" + imageUnits +
  ")|(?:이미지|시안)\\s*(" + quantity + ")\\s*(?:장|개)", "iu");
const shotHeader = new RegExp(
  "(?:^|[;；,，。！？])[ \\t]*(?:(?:shots?|scenes?|镜头|鏡頭|场景|場景|컷|장면)[ \\t]*#?[ \\t]*(" + quantity +
  ")|第[ \\t]*(" + quantity + ")[ \\t]*(?:个|個)?[ \\t]*(?:镜头|鏡頭|场景|場景)|(" + quantity +
  ")[ \\t]*(?:번[ \\t]*)?(?:컷|장면))[ \\t]*[:：.、)）][ \\t]*|" +
  "^[ \\t]*(?:[-*][ \\t]+)?(\\d+)(?:[.)）][ \\t]+|、[ \\t]*)", "gimu",
);

function parseNumber(text: string) {
  const word = text.toLowerCase();
  if (/^\d+$/u.test(word)) return Number(word);
  if (Object.hasOwn(numberWords, word)) return numberWords[word];
  if (/[百千]/u.test(word)) return 100;
  const [tens, ones] = word.split("十");
  return (numberWords[tens] ?? 1) * 10 + (numberWords[ones] ?? 0);
}

function findCount(text: string, pattern: RegExp) {
  const matches = text.match(pattern);
  return matches ? parseNumber(matches[1] ?? matches[2]) : undefined;
}

function describeShots(brief: string) {
  const headers = [...brief.matchAll(shotHeader)];
  const notes = new Map<number, string>();
  let lastShot = 0;
  for (const [index, header] of headers.entries()) {
    const numeral = header[1] ?? header[2] ?? header[3] ?? header[4];
    const shot = parseNumber(numeral.normalize("NFKC"));
    if (shot < 1) continue;
    lastShot = Math.max(lastShot, shot);
    if (shot > MAX_BLUEPRINT_ROWS) continue;
    const note = brief.slice(header.index + header[0].length, headers[index + 1]?.index).trim();
    if (note) notes.set(shot, note);
  }
  const lead = headers.length ? brief.slice(0, headers[0].index).trimEnd() : brief;
  return { lead, notes, lastShot };
}

function trackDescription(brief: string, pattern: RegExp) {
  for (const line of brief.split(/\r?\n/u)) {
    const separator = line.search(/[:：]/u);
    if (separator < 0) continue;
    const label = line.slice(0, separator).trim();
    const description = line.slice(separator + 1).trim();
    if (description && pattern.exec(label)?.[0] === label) return description;
  }
  return "";
}

function requested(text: string, pattern: RegExp) {
  return text.split(/[\n,，。.!?！？;；]+|\bbut\b|但是|但要|하지만|대신/iu).some(clause => {
    const match = pattern.exec(clause);
    return !!match && !negatedPrefix.test(clause.slice(0, match.index)) &&
      !negatedSuffix.test(clause.slice(match.index + match[0].length));
  });
}

function inferTemplate(text: string, hasShots: boolean, voice: boolean, music: boolean): BlueprintTemplate {
  const soundForVideo = /\b(?:voice[\s-]?over|narration|dubbing|music|soundtrack|bgm)\s+(?:for|to|over)\b|(?:视频|短片|影片)(?:的)?(?:配音|旁白|配乐|背景音乐)|(?:给|为|替).*(?:视频|短片|影片).*(?:做|准备|写|制作|生成).*(?:配音|旁白|配乐|音乐)|(?:동영상|영상|숏폼|쇼츠)(?:용|에|을 위한|를 위한|의).*(?:음악|내레이션|더빙)/iu.test(text);
  if (requested(text, videoWords) && (hasShots || !soundForVideo)) return "shortVideo";
  if (hasShots || requested(text, storyWords)) return "storyboard";
  if (requested(text, posterWords)) return "poster";
  if (requested(text, variationWords)) return "variations";
  if (voice) return "voiceover";
  if (music) return "music";
  return "variations";
}

export function planBlueprint(
  input: string,
  language: BlueprintLanguage,
  template?: BlueprintTemplate,
): BlueprintPlan | null {
  const copy = blueprintCopy[language];
  const brief = boundedText(input, MAX_BLUEPRINT_BRIEF_LENGTH) || (template ? copy.templates[template].example : "");
  if (!brief) return null;

  const { lead, notes, lastShot } = describeShots(brief);
  const normal = (lead || brief).normalize("NFKC");
  const shotCount = findCount(normal, shotCountPattern);
  const spoken = trackDescription(brief, voiceWords);
  const soundtrack = trackDescription(brief, musicWords);
  const voice = !!spoken || requested(normal, voiceWords);
  const music = !!soundtrack || requested(normal, musicWords);
  const id = template ?? inferTemplate(normal, shotCount !== undefined || lastShot > 0, voice, music);
  const isSequence = id === "storyboard" || id === "shortVideo";
  const requestedRows = isSequence
    ? shotCount ?? (lastShot || 3)
    : id === "variations" ? findCount(normal, imageCountPattern) ?? 3 : 1;
  const rowCount = Math.max(1, Math.min(requestedRows, MAX_BLUEPRINT_ROWS));
  const isVisual = isSequence || id === "variations" || id === "poster";
  const title = copy.templates[id].title;
  const headline = (lead || notes.get(1) || brief).split(/\r?\n/u, 1)[0];
  const name = boundedText([title, headline].filter(Boolean).join(" · "), 60);
  const briefLine = (value: string) => value ? [copy.brief + " — " + value] : [];
  const rows: BlueprintRow[] = [];
  const spokenText = spoken || lead || brief;

  if (isVisual) {
    for (let index = 0; index < rowCount; index++) {
      const shot = copy.shots[index === rowCount - 1 && index > 0 ? copy.shots.length - 1 : index];
      const direction = copy.directions[index];
      const note = notes.get(index + 1)?.split(/\r?\n/u).filter(line =>
        !trackDescription(line, voiceWords) && !trackDescription(line, musicWords)).join("\n").trim();
      const shotTitle = language === "ko" ? (index + 1) + copy.shot : copy.shot + " " + (index + 1);
      const label = isSequence
        ? shotTitle + " · " + (note ? boundedText(note.split(/\r?\n/u, 1)[0], 72) : shot.label)
        : id === "variations" ? direction.label : title;
      const prompt = isSequence
        ? [...briefLine(lead), shotTitle + " — " + (note ?? shot.still)].join("\n")
        : [...briefLine(brief), id === "variations" ? direction.prompt : ""].filter(Boolean).join("\n");
      const media: BlueprintRow["media"] = [{ kind: "image", text: copy.templates[id].instruction }];
      if (id === "shortVideo") {
        media.push({ kind: "video", text: [copy.motion, note ? copy.customMotion : shot.motion].join("\n") });
      }
      rows.push({ label, prompt, media });
    }
  }

  function addSound(kind: "audio" | "music", preset: "voiceover" | "music") {
    const sound = copy.templates[preset];
    // Voice generation speaks the combined prompt literally and has a shorter input limit.
    const prompt = kind === "audio" ? boundedText(spokenText, MAX_BLUEPRINT_VOICEOVER_LENGTH) : (soundtrack || brief);
    rows.push({
      label: sound.title,
      prompt,
      media: [{ kind, text: kind === "audio" ? "" : sound.instruction }],
    });
  }

  const allowCompanionTracks = !template || id === "shortVideo";
  const hasVoiceover = id === "voiceover" || (allowCompanionTracks && voice);
  if (hasVoiceover) addSound("audio", "voiceover");
  if (id === "music" || (allowCompanionTracks && music)) addSound("music", "music");

  return {
    template: id, name, rows,
    limited: requestedRows > MAX_BLUEPRINT_ROWS || isSequence && lastShot > MAX_BLUEPRINT_ROWS,
    voiceoverLimited: hasVoiceover && spokenText.length > MAX_BLUEPRINT_VOICEOVER_LENGTH,
  };
}

const NODE_STEP = 356;
const ROW_STEP = 540;
const FIRST_FRAME_OFFSET = 180;

export function buildBlueprint(plan: BlueprintPlan): Board {
  const board: Board = { id: crypto.randomUUID(), name: plan.name, nodes: [], edges: [] };
  const connect = (source: Tile, target: Tile) => board.edges.push({
    id: source.id + ":" + target.id, source: source.id, target: target.id,
  });
  for (const [rowIndex, row] of plan.rows.entries()) {
    const y = rowIndex * ROW_STEP;
    const prompt: Tile = {
      id: crypto.randomUUID(), type: "creative", position: { x: 0, y },
      data: { kind: "prompt", text: row.prompt },
    };
    board.nodes.push(prompt);
    const nodes: Tile[] = row.media.map(({ kind, text }, index) => {
      const offset = row.media.length > 1 && kind === "image" ? FIRST_FRAME_OFFSET : 0;
      return {
        id: crypto.randomUUID(), type: "creative", position: { x: (index + 1) * NODE_STEP, y: y + offset },
        data: { kind, text },
      };
    });
    board.nodes.push(...nodes);
    for (const node of nodes) connect(prompt, node);
    if (row.media.length === 2) connect(nodes[0], nodes[1]);
  }
  return board;
}
