import { foreground } from "./foreground.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(mkdtempSync(join(tmpdir(), "skills-sync-suite-")));
try {
  const tmp = join(root, "tmp");
  mkdirSync(tmp);
  const benchmark = process.argv[2] === "--benchmark";
  process.exitCode = await foreground(
    benchmark
      ? process.execPath
      : fileURLToPath(new URL("../node_modules/.bin/vp", import.meta.url)),
    benchmark
      ? ["tests/benchmark.ts", ...process.argv.slice(3)]
      : ["test", "run", ...process.argv.slice(2)],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),

      env: {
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
        CI: "1",
      },
    },
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
