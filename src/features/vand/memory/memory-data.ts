export const memoryFields = ["stack", "guidelines", "preferences"] as const;
export type MemoryField = (typeof memoryFields)[number];
export type ProjectMemory = Record<MemoryField, string>;

export const emptyMemory: ProjectMemory = { stack: "", guidelines: "", preferences: "" };
export const memoryFieldLimit = 2000;
export const packageSizeLimit = 256 * 1024;

const credentialPatterns = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\b(?:sk-[-\w]{16,}|sk_(?:live|test)_\w{12,}|gh[pousr]_\w{16,}|github_pat_\w{16,}|xox[baprs]-[-\w]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[-\w]{30,})\b/,
  /\beyJ[-\w]+\.eyJ[-\w]+\.[-\w]+\b/,
  /\bBearer[ \t]+[-\w.+=/]{8,}/i,
  /\b[a-z][a-z\d+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i,
  /(?:(?:^|[^a-z\d])(?:api[_ -]?key|token|password|passwd|pwd|secret(?:[_ -]?key)?|private[_ -]?key|(?:database|db)[_ -]?url|connection[_ -]?string|authorization|cookie)\b|密码|密钥|令牌|API[ \t]*키|비밀번호|토큰|시크릿)["'\x60]?[ \t]*[:=：][ \t]*["'\x60]?[^\s"'\x60]/i,
];

export function isCredentialLike(text: string) {
  return credentialPatterns.some((pattern) => pattern.test(text));
}

export function memoryIssue(memory: ProjectMemory) {
  if (memoryFields.some((field) => memory[field].length > memoryFieldLimit)) return "tooLong";
  if (memoryFields.some((field) => isCredentialLike(memory[field]))) return "sensitive";
  return null;
}

export function memoryKey(email: string, workspace: string) {
  const account = email.trim().toLowerCase();
  if (!account || !workspace.trim()) return null;
  return "vand.projectMemory.v1." + JSON.stringify([account, workspace]);
}

export function nativeMemoryLinkKey(storageKey: string) {
  return storageKey.replace("vand.projectMemory.v1.", "vand.projectMemorySync.v1.");
}

export function readNativeMemoryId(storageKey: string): string | null {
  try {
    const id = localStorage.getItem(nativeMemoryLinkKey(storageKey));
    return id && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

export function saveNativeMemoryId(storageKey: string, id: string | null) {
  try {
    const linkKey = nativeMemoryLinkKey(storageKey);
    if (id && id.trim()) localStorage.setItem(linkKey, id.trim());
    else localStorage.removeItem(linkKey);
  } catch {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readMemory(key: string): ProjectMemory | null {
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error("Invalid project memory");
  const { stack, guidelines, preferences } = parsed;
  if (typeof stack !== "string" || typeof guidelines !== "string" || typeof preferences !== "string") {
    throw new Error("Invalid project memory fields");
  }
  const memory = { stack, guidelines, preferences };
  if (memoryIssue(memory)) throw new Error("Unsafe project memory");
  return memory;
}

export function saveMemory(key: string, memory: ProjectMemory): ProjectMemory | null {
  if (memoryIssue(memory)) throw new Error("Invalid project memory");
  const clean = {
    stack: memory.stack.trim(),
    guidelines: memory.guidelines.trim(),
    preferences: memory.preferences.trim(),
  };
  if (memoryFields.every((field) => !clean[field])) {
    localStorage.removeItem(key);
    return null;
  }
  localStorage.setItem(key, JSON.stringify(clean));
  return clean;
}

const knownPackages = {
  typescript: "TypeScript",
  react: "React",
  vue: "Vue",
  svelte: "Svelte",
  "@angular/core": "Angular",
  next: "Next.js",
  nuxt: "Nuxt",
  "@sveltejs/kit": "SvelteKit",
  astro: "Astro",
  "react-native": "React Native",
  "@tauri-apps/api": "Tauri",
  electron: "Electron",
  vite: "Vite",
  webpack: "webpack",
  tailwindcss: "Tailwind CSS",
  express: "Express",
  fastify: "Fastify",
  "@nestjs/core": "NestJS",
  vitest: "Vitest",
  jest: "Jest",
  "@playwright/test": "Playwright",
  eslint: "ESLint",
  prettier: "Prettier",
};

export function packageCandidates(text: string) {
  const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!isRecord(parsed)) throw new Error("Invalid package metadata");
  const sections = [parsed.dependencies, parsed.devDependencies, parsed.peerDependencies, parsed.optionalDependencies];
  const dependencies = sections.filter(isRecord);
  // Only known keys are inspected. Dependency values and all other metadata are ignored.
  return Object.entries(knownPackages)
    .filter(([key]) => dependencies.some((section) => Object.prototype.hasOwnProperty.call(section, key)))
    .map(([, name]) => name);
}

export function newTechnologyNames(stack: string, names: string[]) {
  const existing = new Set(stack.split(/[,，、;；\n]/).map((item) => item.trim().toLowerCase()));
  return names.filter((name) => !existing.has(name.toLowerCase()));
}
