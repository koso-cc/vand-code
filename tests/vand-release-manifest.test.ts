import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildReleaseManifest, validateReleaseManifest } from "../scripts/generate-vand-release-manifest.mjs";

test("generates a valid published V& Code release manifest and SHA256SUMS line", () => {
  const dir = mkdtempSync(join(tmpdir(), "vand-manifest-"));
  try {
    const artifact = join(dir, "VandCode-1.6.0-setup.exe");
    writeFileSync(artifact, Buffer.from("installer-fixture-bytes"));
    const { manifest, json, checksumLine } = buildReleaseManifest({
      version: "1.6.0",
      published: true,
      signed: false,
      notes: ["支持 macOS 任务审查与团队合并", "画布存储迁移至本地 SQLite"],
      artifactPath: artifact,
    });
    assert.equal(manifest.version, "1.6.0");
    assert.equal(manifest.published, true);
    assert.equal(manifest.signed, false);
    assert.equal(manifest.size, 23);
    assert.match(manifest.sha256, /^[0-9a-f]{64}$/);
    assert.equal(checksumLine, `${manifest.sha256}  VandCode-1.6.0-setup.exe\n`);
    assert.ok(validateReleaseManifest(JSON.parse(json)).length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects public 0.x versions, BiDi notes, extra fields, and invalid unpublished shapes", () => {
  assert.throws(() =>
    validateReleaseManifest({
      version: "0.9.0",
      published: true,
      signed: true,
      notes: ["preview"],
      size: 100,
      sha256: "a".repeat(64),
    }),
  );
  assert.throws(() =>
    validateReleaseManifest({
      version: "1.4.1",
      published: true,
      signed: true,
      notes: ["safe\u202eunsafe"],
      size: 100,
      sha256: "a".repeat(64),
    }),
  );
  assert.throws(() =>
    validateReleaseManifest({
      version: "1.4.1",
      published: false,
      signed: true,
      notes: [],
      size: 0,
      sha256: "",
    }),
  );
  assert.throws(() =>
    validateReleaseManifest({
      version: "1.4.1",
      published: true,
      signed: false,
      notes: ["ok"],
      size: 12,
      sha256: "a".repeat(64),
      url: "https://evil.example/download",
    }),
  );
});
