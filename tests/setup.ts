import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vite-plus/test";

// Direct vp test invocations get the same protection as the isolated suite runner.
// Each test file runs in its own fork, before the skills module can cache any paths.
const saved = { ...process.env };
const root = realpathSync(mkdtempSync(join(tmpdir(), "skills-sync-suite-")));
const tmp = join(root, "tmp");
mkdirSync(tmp);
for (const key of Object.keys(process.env)) {
  if (!key.startsWith("VITEST") && !key.startsWith("VITE_") && key !== "NODE_ENV")
    delete process.env[key];
}
Object.assign(process.env, {
  HOME: root,
  TMPDIR: tmp,
  SKILLS_SYNC_SUITE: root,
  PATH: [
    dirname(process.execPath),
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].join(":"),
  LANG: "en_US.UTF-8",
  DISABLE_TELEMETRY: "1",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "file",
  GIT_TERMINAL_PROMPT: "0",
  NODE_DISABLE_COMPILE_CACHE: "1",
});
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => new Response("Test suite is offline", { status: 404 });
afterAll(() => {
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, saved);
  rmSync(root, { recursive: true, force: true });
});
