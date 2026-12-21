import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { terminal } from "../tests/e2e/terminal.ts";

const pnpm = process.env.npm_execpath;
assert(pnpm && process.env.npm_config_user_agent?.startsWith("pnpm/"), "Run pnpm test:package.");
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { name: string; version: string };
const root = realpathSync(mkdtempSync(join(tmpdir(), "skills-sync-package-")));
try {
  const home = join(root, "home");
  const prefix = join(home, "pnpm");
  const tmp = join(root, "tmp");
  const stage = join(root, "repository");
  const bin = join(prefix, "bin");
  for (const path of [bin, tmp, stage]) mkdirSync(path, { recursive: true });
  // Never inherit package-manager settings, a shell profile or the real global prefix.
  const env = {
    HOME: home,
    TMPDIR: tmp,
    PNPM_HOME: prefix,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_CACHE_HOME: join(home, "cache"),
    PATH: [bin, prefix, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    CI: "1",
    DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_TERMINAL_PROMPT: "0",
    PNPM_CONFIG_FETCH_RETRIES: "0",
    NODE_DISABLE_COMPILE_CACHE: "1",
  };
  function run(cwd: string, command: string, ...args: string[]) {
    return execFileSync(command, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 120_000,
    }).trim();
  }
  const pm = (...args: string[]) => run(root, pnpm, ...args);
  for (const command of [
    ["bin", "-g"],
    ["root", "-g"],
    ["store", "path"],
  ]) {
    const path = pm(...command);
    assert(
      path.startsWith(prefix + sep),
      "Refusing a pnpm path outside the temporary prefix: " + path,
    );
  }
  const globalBin = pm("bin", "-g");
  const command = join(globalBin, "skills-sync");
  const alias = join(globalBin, "ss");
  // Exercise the same source-only install as a GitHub client, without
  // publishing, relying on a remote, or changing the working repository.
  for (const file of [
    "package.json",
    "pnpm-lock.yaml",
    "tsconfig.json",
    "vite.config.ts",
    "README.md",
    "src",
    "scripts",
    "tests",
  ]) {
    cpSync(file, join(stage, file), { recursive: true });
  }
  const git = (...args: string[]) => run(stage, "git", ...args);
  git("init", "-q", "--initial-branch=main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  const source = "git+" + pathToFileURL(stage).href;
  const install = (version: string) => {
    git("add", ".");
    git("commit", "-qm", version);
    const spec = source + "#" + git("rev-parse", "HEAD");
    // Only these disposable commits can run their prepack build.
    pm("add", "-g", spec, "--allow-build=" + pkg.name + "@" + spec);
    assert.equal(run(root, command, "--version"), version);
  };
  const manifest = join(stage, "package.json");
  const prior = { ...pkg, bin: { "skills-sync": "./dist/skills-sync" }, version: "0.0.0-previous" };
  writeFileSync(manifest, JSON.stringify(prior));
  install(prior.version);
  cpSync("package.json", manifest);
  install(pkg.version);
  assert.equal(run(root, alias, "--version"), pkg.version);
  assert.equal(run(root, alias, "--help"), run(root, command, "--help"));
  assert.equal(run(root, alias, "list", "--json"), "[]");
  assert.match(run(root, command, "--help"), /Vercel skills/);
  assert.equal(run(root, command, "list", "--json"), "[]");
  assert.match(run(root, command, "doctor"), /Global · 0 skills/);
  // Exercise the lazy-loaded UI from the installed package, including its sibling chunks.
  const ui = terminal(
    { cwd: root, env: { ...env, CI: undefined, TERM: "xterm-256color" } },
    80,
    alias,
  );
  try {
    await ui.wait("q quit");
    await ui.finish();
  } finally {
    ui.stop();
  }
  pm("remove", "-g", pkg.name);
  assert(!existsSync(alias), "Uninstall left the ss alias installed");
  assert(!existsSync(command), "Uninstall left the command installed");
  console.info(
    "Verified Git install, upgrade, alias, inventory, doctor, terminal UI and uninstall in a temporary pnpm home.",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
