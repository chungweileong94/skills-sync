import { test, expect } from "vite-plus/test";
import { join } from "node:path";
import { mkdirSync, renameSync, readFileSync, writeFileSync } from "node:fs";
import { machines } from "./machines.ts";

test("built app connects through actual OpenSSH over private pipes, including host key rejection", () => {
  const { root, laptop, desktop, one, advance } = machines();
  desktop.cli("agents", "codex");
  const info = laptop.cli("doctor", "desktop");
  expect(info).toContain("protocol 2");
  expect(info).toContain("Remote targets · codex");
  advance();
  laptop.install("release-notes", one);
  expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision one");
  const diff = laptop.cli("compare", "desktop", "--json");
  expect(JSON.parse(diff).rows).toContainEqual(
    expect.objectContaining({ name: "release-notes", action: "install" }),
  );
  expect(diff).not.toContain(root);
  expect(diff).not.toContain("SKILL.md");
  expect(diff).not.toContain("Revision one");
  expect(laptop.cli("compare", "desktop", "--pull")).toContain("keep");
  desktop.cli("setup-peer");
  desktop.cli("setup-peer");
  laptop.cli("peers", "add", "desktop", "--launcher");
  expect(laptop.cli("doctor", "desktop")).toContain("protocol 2");
  writeFileSync(join(root, "known_hosts"), "");
  expect(laptop.attempt("doctor", "desktop").status).toBe(1);
  expect(readFileSync(join(root, "known_hosts"), "utf8")).toBe("");
});

test("invalid flags, unknown hosts and edited launchers fail without changing the saved peers", () => {
  const { laptop } = machines();
  expect(laptop.attempt("compare", "desktop", "--project").status).toBe(1);
  expect(laptop.attempt("compare", "elsewhere").status).toBe(1);
  expect(laptop.attempt("peers", "add", "host;other").status).toBe(1);
  expect(laptop.attempt("agents", "--reset", "codex").status).toBe(1);
  expect(laptop.cli("peers")).toBe("desktop");
  laptop.cli("setup-peer");
  const file = join(laptop.home, ".local/bin/skills-sync-peer");
  const edited = readFileSync(file, "utf8") + "# mine\n";
  writeFileSync(file, edited);
  expect(laptop.attempt("setup-peer").status).toBe(1);
  expect(readFileSync(file, "utf8")).toBe(edited);
  laptop.cli("peers", "remove", "desktop");
  expect(laptop.cli("peers")).toContain("No peers");
});

test("SSH discovers both Homebrew prefixes without a launcher and prefers PATH", () => {
  const { laptop, desktop } = machines();
  const normal = join(desktop.home, "bin/skills-sync");
  const arm = join(desktop.home, "opt/homebrew/bin");
  const intel = join(desktop.home, "usr/local/bin");
  mkdirSync(arm, { recursive: true });
  mkdirSync(intel, { recursive: true });
  const apple = join(arm, "skills-sync");
  const mac = join(intel, "skills-sync");
  writeFileSync(apple, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(laptop.cli("doctor", "desktop")).toContain("protocol 2");
  renameSync(normal, apple);
  expect(laptop.cli("doctor", "desktop")).toContain("protocol 2");
  renameSync(apple, mac);
  expect(laptop.cli("doctor", "desktop")).toContain("protocol 2");
  expect(laptop.cli("peers")).toBe("desktop");
});
