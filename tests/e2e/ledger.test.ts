import { test, expect } from "vite-plus/test";
import { rmdirSync, existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { machines } from "./machines.ts";
import { terminal } from "./terminal.ts";

test("Ledger installs a batch and retains hidden marks for a reviewed removal", async () => {
  const { laptop } = machines();
  // A first install creates this agent directory during the batch.
  rmdirSync(join(laptop.home, ".claude"));
  const configDir = join(laptop.home, ".config/skills");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "config.yaml"), "agents:\n  default: [codex, claude-code]\n");
  const tty = terminal(laptop, 110);
  try {
    await tty.wait("q quit");
    await tty.press("a", "Add a skill");
    await tty.press("fixture/tools", "fixture/tools");
    await tty.press("\r", "Choose a skill");
    await tty.press("x", "2 selected");
    await tty.press("\r", "Choose agents");
    await tty.press("\r", "Install · 2");
    await tty.press("y", "Installed · test-review");
    expect(existsSync(join(laptop.home, ".claude/skills/test-review/SKILL.md"))).toBe(true);
    await tty.press("\r", "Enter inspect");
    await tty.press(" ", "1 selected");
    await tty.press("/", "Filter installed");
    await tty.press("test-review", "test-review");
    await tty.press("\r", "/ test-review");
    await tty.press("x", "2 selected");
    await tty.press("\r", "Actions · 2");
    await tty.press("G", "Remove selected");
    await tty.press("\r", "Remove · 2");
    await tty.press("y", "Removed · test-review");
    expect(existsSync(laptop.file("release-notes"))).toBe(false);
    expect(existsSync(laptop.file("test-review"))).toBe(false);
    await tty.press("\r", "q quit");
    await tty.finish();
  } finally {
    tty.stop();
  }
}, 60000);

test("Update all covers filtered-out skills and respects pins", async () => {
  const { laptop, one, advance } = machines();
  laptop.install("release-notes");
  laptop.install("test-review", one);
  advance();
  const tty = terminal(laptop, 110);
  try {
    await tty.wait("Enter inspect");
    await tty.press("/", "Filter installed");
    await tty.press("test-review", "test-review");
    await tty.press("\r", "/ test-review");
    await tty.press("U", "Update · 2");
    await tty.press("y", "Updated · release-notes");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision two");
    expect(existsSync(laptop.file("test-review"))).toBe(true);
    const lock = JSON.parse(readFileSync(join(laptop.home, ".agents/.skill-lock.json"), "utf8"));
    expect(lock.skills["test-review"].commit).toBe(one);
    await tty.press("\r", "q quit");
    await tty.finish();
  } finally {
    tty.stop();
  }
}, 60000);

test("background inventory, isolated remote view, remote actions, labels and forgetting a peer", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  desktop.install("test-review", one);
  const tty = terminal(laptop, 115);
  try {
    await tty.wait("Missing on desktop");
    await tty.press(" ", "1 selected");
    await tty.press("\t", "M manage");
    await tty.press("j", "desktop");
    await tty.press("\r", "q quit");
    const remote = await tty.waitFrame("test-review");
    expect(remote).not.toContain("release-notes");
    expect(remote).not.toContain("1 selected");
    tty.resize(60);
    await tty.waitFrame("Tab Macs");
    await tty.press("\r", "Skill details");
    expect(tty.text()).toContain("fixture/tools");
    expect(tty.text()).toContain(one);
    await tty.press("\r", "Update selected");
    await tty.press("\x1b", "Enter inspect");
    tty.resize(115);
    await tty.waitFrame("Tab machines");
    await tty.press("M", "Edit label");
    await tty.press("\r", "Machine label");
    await tty.press("Work", "Work");
    await tty.press("\r", "Work · desktop");
    await tty.press("a", "Add a skill");
    await tty.press("fixture/tools", "fixture/tools");
    await tty.press("\r", "Choose a skill");
    await tty.press("\r", "Choose agents");
    await tty.press("\r", "Review install");
    await tty.press("y", "Verified · Work");
    await tty.press("\r", "q quit");
    await tty.waitFrame("release-notes");
    await tty.press("r", "Review remove");
    await tty.press("y", "Verified · Work");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    expect(existsSync(laptop.file("release-notes"))).toBe(true);
    await tty.press("\r", "q quit");
    await tty.press("M", "Edit label");
    await tty.press("j", "Remove machine…");
    await tty.press("\r", "Remove machine?");
    await tty.press("y", "Enter inspect");
    expect(laptop.cli("peers")).toBe("No peers saved.");
    expect(existsSync(desktop.file("test-review"))).toBe(true);
    await tty.finish();
  } finally {
    tty.stop();
  }
}, 60000);

test("remote review lists all placements and rejects changed agents and excluded removals", async () => {
  const { laptop, desktop, one } = machines();
  desktop.install("release-notes", one);
  desktop.cli("agents", "codex");
  const tty = terminal(laptop, 110);
  try {
    await tty.wait("q quit");
    await tty.press("\t", "Enter choose");
    await tty.press("j", "desktop");
    await tty.press("\r", "q quit");
    await tty.press("r", "Review remove");
    await tty.wait("claude-code");
    desktop.cli("agents", "claude-code");
    await tty.press("y", "state changed");
    await tty.press("\r", "q quit");
    const config = join(desktop.home, ".config/skills");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "config.yaml"), "exclude: [release-notes]\n");
    await tty.press("R", "q quit");
    await tty.press("r", "Could not complete action");
    expect(existsSync(desktop.file("release-notes"))).toBe(true);
    await tty.press("\r", "q quit");
    await tty.finish();
  } finally {
    tty.stop();
  }
}, 60000);
