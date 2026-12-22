import { test, expect } from "vite-plus/test";
import { join } from "node:path";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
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

test("a configured launcher works when SSH cannot find the CLI on PATH", () => {
  const { laptop, desktop } = machines();
  desktop.cli("setup-peer");
  unlinkSync(join(desktop.home, "bin/skills-sync"));
  expect(laptop.attempt("doctor", "desktop").status).toBe(1);
  laptop.cli("peers", "add", "desktop", "--launcher");
  expect(laptop.cli("doctor", "desktop")).toContain("protocol 2");
});
