import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fixture, gitRepo, homeEnv, sandbox } from "../sandbox.ts";

export const app = resolve("dist/skills-sync");
export const official = fileURLToPath(import.meta.resolve("skills/bin/cli.mjs"));
const helper = resolve("tests/e2e/ssh-server.ts");
const preload = pathToFileURL(resolve("tests/e2e/offline.ts")).href;
export const repoSlug = "fixture/tools";
export const url = "https://github.com/" + repoSlug + ".git";

function exe(path: string, body: string) {
  writeFileSync(path, "#!/bin/sh\nset -eu\n" + body + "\n", { mode: 0o700 });
}

export function machine(root: string, label: string) {
  const home = join(root, label);
  const env = homeEnv(home);
  const cwd = join(home, "project");
  const bin = join(home, "bin");
  for (const dir of [cwd, bin, join(home, ".codex"), join(home, ".claude")])
    mkdirSync(dir, { recursive: true });
  symlinkSync(app, join(bin, "skills-sync"));
  symlinkSync(process.execPath, join(bin, "node"));
  env.PATH = [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  env.NODE_OPTIONS = "--import=" + preload;
  env.ZDOTDIR = home;
  const repo = pathToFileURL(join(root, "repo")).href;
  writeFileSync(join(home, ".gitconfig"), '[url "' + repo + '"]\n  insteadOf = ' + url + "\n");
  exe(join(bin, "git"), 'export GIT_ALLOW_PROTOCOL=file\nexec /usr/bin/git "$@"');
  exe(join(bin, "ssh"), 'exec /usr/bin/ssh -F "$HOME/ssh.conf" "$@"');
  // No user ssh configuration, agents or host key files are consulted.
  writeFileSync(
    join(home, "ssh.conf"),
    [
      "Host *",
      "  User test",
      "  IdentitiesOnly yes",
      "  IdentityAgent none",
      '  IdentityFile "' + root + '/client"',
      '  UserKnownHostsFile "' + root + '/known_hosts"',
      "  GlobalKnownHostsFile /dev/null",
      "  UpdateHostKeys no",
      '  ProxyCommand "' + process.execPath + '" "' + helper + '" "' + root + '"',
    ].join("\n") + "\n",
    { mode: 0o600 },
  );
  const run = (...args: string[]) =>
    execFileSync(process.execPath, args, {
      env,
      cwd,
      timeout: 20000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const cli = (...args: string[]) => run(app, ...args);
  const attempt = (...args: string[]) =>
    spawnSync(process.execPath, [app, ...args], { env, cwd, timeout: 20000, encoding: "utf8" });
  const install = (name: string, ref?: string) =>
    run(
      official,
      "add",
      url + (ref ? "#" + ref : ""),
      "--skill",
      name,
      "-g",
      "-a",
      "codex",
      "claude-code",
      "-y",
    );
  const file = (name: string) => join(home, ".agents/skills", name, "SKILL.md");
  return { home, cwd, env, run, cli, attempt, install, file };
}
export type Machine = ReturnType<typeof machine>;

export function machines() {
  const root = sandbox("peers");
  const repo = join(root, "repo");
  mkdirSync(repo);
  const commit = gitRepo(repo);
  fixture(repo, "release-notes", "Revision one");
  fixture(repo, "test-review", "Same files across revisions");
  const one = commit();
  const laptop = machine(root, "laptop");
  const desktop = machine(root, "desktop");
  for (const key of ["host", "client"]) {
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", join(root, key)], {
      env: laptop.env,
      stdio: "pipe",
    });
  }
  writeFileSync(
    join(root, "known_hosts"),
    "desktop " + readFileSync(join(root, "host.pub"), "utf8"),
  );
  writeFileSync(join(root, "remote-env.json"), JSON.stringify(desktop.env));
  laptop.cli("peers", "add", "desktop");
  const advance = () => {
    fixture(repo, "release-notes", "Revision two");
    return commit();
  };
  return { root, laptop, desktop, repo, one, advance };
}
