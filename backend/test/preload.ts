// Runs before every test file: point the hub at a throwaway home/data dir so no test can touch a real ~/.noop or ~/.agent-hub.
import { setDefaultTimeout } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Self-update validates a release by running this suite on whatever load the host has. On this Mac that is load
// 200-370 with a 99%-full disk, 23 GB of swap in use and Spotlight indexing: sub-second tests stall for 5-9 s and
// hooks for tens of seconds, which failed valid releases on wall-clock rather than on a regression. Give every test
// and hook room; tests with a real wall-clock budget (fleet day, git spawns, tar spawns, login shells, worker
// subprocesses) still set their own, larger one.
// bun 1.4 resets the default timeout for each test file, so setDefaultTimeout here reached only the first file and
// every other one stayed at 5 s (e3c73ab failed 4 tests "timed out after 5000ms" at load ~30). Prepend the call to
// each test file as it loads, on its first line so stack-trace line numbers stay right. `bun test --timeout` would
// also work, but self-update runs plain `bun test` from the previous release's code. The filter must match the suite's
// file names: the rename to *.spec.ts slipped past it and put every file back at 5 s.
// A test that runs a child with Bun.spawnSync gives the child no shorter `timeout` of its own: at the test's timeout bun
// kills the child and prints "timed out after", which self-update retries later. The child's own timeout only shows as
// a failed exit code, and that refused 3a901c3 as broken code on a machine that was merely slow.
const DEFAULT_TIMEOUT = 60_000;
setDefaultTimeout(DEFAULT_TIMEOUT);
Bun.plugin({
  name: "noop-test-timeout",
  setup(build) {
    build.onLoad({ filter: /\.(test|spec)\.[jt]sx?$/ }, async ({ path }) => ({
      contents: `import { setDefaultTimeout as __noopTimeout } from "bun:test"; __noopTimeout(${DEFAULT_TIMEOUT}); ${await Bun.file(path).text()}`,
      loader: path.endsWith("x") ? "tsx" : path.endsWith(".ts") ? "ts" : "js",
    }));
  },
});

const W = mkdtempSync(join(tmpdir(), "hub-test-"));
process.env.NOOP_HOME = join(W, "home");
process.env.HUB_DATA = join(W, "data");
process.env.HUB_SYNC = "local";
// Test repos follow their own .gitignore only: an owner whose global one lists `build` had d6a7b00 refused, because
// archiveWork rightly left out the ignored file its test expects back. An empty file, not /dev/null: Git for
// Windows turns that into `nul` and refuses it ("cannot use nul as an exclude file").
const noExcludes = join(W, "no-excludes");
writeFileSync(noExcludes, "");
const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
Object.assign(process.env, { GIT_CONFIG_COUNT: `${n + 1}`, [`GIT_CONFIG_KEY_${n}`]: "core.excludesFile", [`GIT_CONFIG_VALUE_${n}`]: noExcludes });

// Core and sync refuse test imports unless this isolation setup ran first.
(globalThis as any)[Symbol.for("noop.test.isolated")] = true;
