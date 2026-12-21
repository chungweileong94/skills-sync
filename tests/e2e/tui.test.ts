import { expect, test } from "vite-plus/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { machines, official } from "./machines.ts";
import { terminal } from "./terminal.ts";

test("80×24 terminal drives search, preview, cancel, install, scope, filter, check and removal", async () => {
  const { laptop } = machines();
  const tty = terminal(laptop);
  try {
    const first = await tty.wait("No skills here");
    expect(first).toContain("Installed");
    await tty.press("a", "Add a skill");
    await tty.press("release", "release");
    await tty.press("\r", "Search · release");
    await tty.press("\r", "Choose a skill");
    await tty.press("\r", "Choose agents");
    await tty.press("\r", "Install · release-notes");
    expect(existsSync(laptop.file("release-notes"))).toBe(false);
    expect(await tty.press("\x1b", "q quit")).toContain("No skills here");
    await tty.press("a", "Add a skill");
    await tty.press("fixture/tools", "fixture/tools");
    await tty.press("\r", "Choose a skill");
    await tty.press("\r", "Choose agents");
    await tty.press("\r", "Install · release-notes");
    await tty.press("y", "Installed · release-notes");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision one");
    expect(laptop.run(official, "list", "-g", "--json")).toContain("release-notes");
    await tty.press("\r", "Enter inspect");
    await tty.press("p", "Project ·");
    await tty.press("p", "Global");
    await tty.press("/", "Filter installed");
    await tty.press("absent", "absent");
    await tty.press("\r", "No matches");
    await tty.press("\x1b", "release-notes");
    await tty.press("\r", "Skill details");
    await tty.press("\x1b", "Installed");
    await tty.press("c", "Check complete");
    await tty.press("\r", "Enter inspect");
    await tty.press("r", "Remove · release-notes");
    await tty.press("y", "Removed · release-notes");
    await tty.press("\r", "No skills here");
    expect(existsSync(laptop.file("release-notes"))).toBe(false);
    expect(existsSync(join(laptop.cwd, ".agents"))).toBe(false);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("resizing, arrow navigation, and typing a filter keep the active skill and agents visible", async () => {
  const { laptop, one } = machines();
  laptop.install("release-notes", one);
  laptop.install("test-review", one);
  const tty = terminal(laptop, 124);
  try {
    await tty.wait("Select all");
    await tty.wait("fixture/tools");
    await tty.press("\x1b[B", "2/2");
    tty.resize(80);
    await tty.wait("2/2");
    await tty.wait("❯ [ ] test-review");
    await tty.press("\r", "Skill details");
    await tty.wait("test-review · tracked");
    await tty.press("\x1b", "Installed");
    await tty.press("/", "Filter installed");
    await tty.press("claude-code", "/ claude-code▌");
    expect(await tty.waitFrame("/ claude-code▌")).toContain("❯ [ ] test-review");
    await tty.press("\r", "q quit");
    expect(await tty.waitFrame("/ claude-code")).toContain("❯ [ ] test-review");
    await tty.wait("2/2");
    await tty.press("k", "1/2");
    await tty.press("\x1b[B\r", "Skill details");
    await tty.wait("test-review · tracked");
    await tty.press("\x1b", "Installed");
    await tty.press("?", "Keyboard shortcuts");
    await tty.press("\x1b", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("shortcuts stand out in the footer and keyboard help without coloring descriptions", async () => {
  const { laptop } = machines();
  const tty = terminal(laptop);
  try {
    await tty.wait("q quit");
    // Ignore the order in which Ink applies bold and cyan.
    const colors = () => tty.raw().replaceAll("\x1b[1m", "").replaceAll("\x1b[22m", "");
    expect(colors()).toContain("Tab Macs");
    expect(colors()).toContain("+ Add skills");
    await tty.press("?", "Inspect paths");
    expect(colors().split("\x1b[36mEnter\x1b[")[1]).toMatch(
      /^(?:39|38;5;\d+)m       Inspect paths/,
    );
    await tty.press("\x1b", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
