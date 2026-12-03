import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function selectAsset(os: string, arch: string, arm64: string, version = "14.0") {
  const root = mkdtempSync(join(tmpdir(), "noop-client-installer-"));
  try {
    const commands = {
      uname: 'if [ "$1" = -s ]; then echo "$TEST_OS"; else echo "$TEST_ARCH"; fi',
      sysctl: '[ "$TEST_ARM64" != missing ] || exit 1; echo "$TEST_ARM64"',
      sw_vers: 'echo "$TEST_VERSION"',
      // Stop at the download boundary: tests must never use the network or replace an installed app.
      curl: 'printf "%s\\n" "$@"; exit 42',
    };
    for (const [name, body] of Object.entries(commands))
      writeFileSync(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return Bun.spawnSync(["bash", join(import.meta.dir, "../install-client.sh")], {
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, NOOP_CLIENT_BASE_URL: "https://example.invalid",
        TEST_OS: os, TEST_ARCH: arch, TEST_ARM64: arm64, TEST_VERSION: version },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test.skipIf(process.platform === "win32")("the installer selects the published archive for Intel, native ARM and Rosetta", () => {
  for (const [os, arch, arm64, asset] of [
    ["Darwin", "x86_64", "0", "noop-macos-x86_64.zip"],
    ["Darwin", "x86_64", "missing", "noop-macos-x86_64.zip"],
    ["Darwin", "arm64", "1", "noop-macos-arm64.zip"],
    ["Darwin", "x86_64", "1", "noop-macos-arm64.zip"],
    ["Linux", "x86_64", "0", "noop-linux-x86_64.tar.gz"],
  ]) {
    const result = selectAsset(os, arch, arm64);
    expect(result.exitCode).toBe(42);
    expect(result.stdout.toString()).toContain(`https://example.invalid/${asset}`);
  }
});

test.skipIf(process.platform === "win32")("unsupported Macs stop before downloading an unusable package", () => {
  for (const [arch, arm64, version, message] of [
    ["x86_64", "0", "13.6", "macOS 14 or later"],
    ["arm64", "1", "13.6", "macOS 14 or later"],
    ["i386", "0", "14.0", "Apple silicon or Intel x86_64"],
  ]) {
    const result = selectAsset("Darwin", arch, arm64, version);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain(message);
    expect(result.stdout.toString()).not.toContain("Downloading");
  }
});
