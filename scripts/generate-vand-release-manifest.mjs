#!/usr/bin/env node
/**
 * Generates and validates V& Code's read-only update manifest (`latest.json`)
 * and `SHA256SUMS.txt` matching the strict schema in `src-tauri/src/vand_release.rs`.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

const MAX_BYTES = 16 * 1024;
const MAX_SIZE = 4_294_967_295;
const MAX_NOTES = 12;
const MAX_NOTE_CHARS = 240;
const BIDI_OR_CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export function parseCanonicalVersion(version) {
  if (typeof version !== "string") {
    throw new Error("Version must be a string");
  }
  const parts = version.split(".");
  if (parts.length !== 3) {
    throw new Error(`Invalid canonical version: ${version}`);
  }
  const nums = parts.map((part) => {
    if (!/^(?:0|[1-9]\d*)$/.test(part)) {
      throw new Error(`Invalid version component: ${part}`);
    }
    const n = Number(part);
    if (!Number.isSafeInteger(n) || n > 0xffffffff) {
      throw new Error(`Version component out of range: ${part}`);
    }
    return n;
  });
  return nums;
}

export function validateReleaseManifest(manifest) {
  const allowedKeys = new Set(["version", "published", "signed", "notes", "size", "sha256"]);
  for (const key of Object.keys(manifest)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unexpected manifest field: ${key}`);
    }
  }
  const [major] = parseCanonicalVersion(manifest.version);
  if (typeof manifest.published !== "boolean" || typeof manifest.signed !== "boolean") {
    throw new Error("published and signed must be booleans");
  }
  if (!Array.isArray(manifest.notes) || manifest.notes.length > MAX_NOTES) {
    throw new Error(`notes must be an array of at most ${MAX_NOTES} entries`);
  }
  for (const note of manifest.notes) {
    if (
      typeof note !== "string" ||
      !note.trim() ||
      [...note].length > MAX_NOTE_CHARS ||
      BIDI_OR_CONTROL.test(note)
    ) {
      throw new Error(`Invalid release note: ${JSON.stringify(note)}`);
    }
  }
  if (manifest.published) {
    if (major === 0) {
      throw new Error("0.x preview versions cannot be published publicly");
    }
    if (!Number.isInteger(manifest.size) || manifest.size < 1 || manifest.size > MAX_SIZE) {
      throw new Error(`Invalid published artifact size: ${manifest.size}`);
    }
    if (typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(manifest.sha256)) {
      throw new Error(`Invalid sha256 digest: ${manifest.sha256}`);
    }
  } else {
    if (manifest.size !== 0 || manifest.signed !== false || manifest.sha256 !== "") {
      throw new Error("Unpublished manifest must have size=0, signed=false, sha256=''");
    }
  }
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  if (Buffer.byteLength(serialized, "utf8") > MAX_BYTES) {
    throw new Error("Serialized manifest exceeds 16 KiB limit");
  }
  return serialized;
}

export function computeFileDigest(filePath) {
  const bytes = readFileSync(filePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const size = statSync(filePath).size;
  return { size, sha256, name: basename(filePath) };
}

export function buildReleaseManifest({ version, published, signed, notes, artifactPath }) {
  const artifact = published && artifactPath ? computeFileDigest(artifactPath) : null;
  const manifest = {
    version,
    published: Boolean(published),
    signed: Boolean(published && signed),
    notes: notes ?? [],
    size: artifact ? artifact.size : 0,
    sha256: artifact ? artifact.sha256 : "",
  };
  const json = validateReleaseManifest(manifest);
  const checksumLine = artifact ? `${artifact.sha256}  ${artifact.name}\n` : "";
  return { manifest, json, checksumLine };
}

function runCli(argv) {
  const args = new Map();
  const notes = [];
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--note") {
      notes.push(argv[++i] ?? "");
    } else if (flag === "--published" || flag === "--signed") {
      args.set(flag, true);
    } else if (flag.startsWith("--")) {
      args.set(flag, argv[++i] ?? "");
    }
  }
  const version = args.get("--version");
  const artifactPath = args.get("--artifact");
  const outPath = args.get("--out");
  const sumsPath = args.get("--sums");
  if (!version || !outPath) {
    console.error(
      "Usage: generate-vand-release-manifest.mjs --version X.Y.Z --out latest.json [--published --artifact <file>] [--signed] [--note <text>] [--sums SHA256SUMS.txt]",
    );
    process.exit(1);
  }
  const { json, checksumLine } = buildReleaseManifest({
    version,
    published: args.get("--published") === true,
    signed: args.get("--signed") === true,
    notes,
    artifactPath: artifactPath ? resolve(artifactPath) : undefined,
  });
  const target = resolve(outPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, json, "utf8");
  if (sumsPath && checksumLine) {
    const sumsTarget = resolve(sumsPath);
    mkdirSync(dirname(sumsTarget), { recursive: true });
    writeFileSync(sumsTarget, checksumLine, "ascii");
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("generate-vand-release-manifest.mjs")) {
  runCli(process.argv.slice(2));
}
