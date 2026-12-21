import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { execFileSync } from "node:child_process";

export function suiteRoot() {
  const root = process.env.SKILLS_SYNC_SUITE;
  if (
    !root ||
    root !== homedir() ||
    !root.includes("/skills-sync-suite-") ||
    !realpathSync(tmpdir()).startsWith(root + sep)
  )
    throw Error("Run pnpm test to isolate the test HOME and agent directories.");
  return root;
}
export function sandbox(label = "case") {
  suiteRoot();
  return mkdtempSync(join(tmpdir(), label + "-"));
}

export const skillMd = (name: string, text = "A clean fixture") =>
  "---\nname: " + name + "\ndescription: A test skill\n---\n\n" + text + "\n";
export function fixture(repo: string, name: string, text?: string) {
  const dir = join(repo, "skills", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), skillMd(name, text));
  return dir;
}

export function gitRepo(dir: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet", "--initial-branch=main");
  return function commit() {
    git("add", "skills");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
}

export function homeEnv(home: string): NodeJS.ProcessEnv {
  if (!home.startsWith(suiteRoot() + sep)) throw Error("Test home escaped the suite.");
  const tmp = join(home, "tmp");
  mkdirSync(tmp, { recursive: true });
  return {
    HOME: home,
    TMPDIR: tmp,
    DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
    NODE_DISABLE_COMPILE_CACHE: "1",
    PATH: [
      join(home, "bin"),
      dirname(process.execPath),
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ].join(":"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    TERM: "xterm-256color",
  };
}
