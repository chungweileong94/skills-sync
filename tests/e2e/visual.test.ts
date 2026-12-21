import { expect, test } from "vite-plus/test";
import { existsSync } from "node:fs";
import { machines } from "./machines.ts";
import { terminal } from "./terminal.ts";

test("Ledger starts with a full-width inventory, then opens details and actions", async () => {
  const { laptop, one } = machines();
  laptop.install("release-notes", one);
  laptop.install("test-review", one);
  const tty = terminal(laptop, 110);
  try {
    const view = await tty.waitFrame("q quit");
    expect(view).toMatch(/⇄ Skills Sync +● This Mac +desktop +\+ Add machine/);
    expect(view).toMatch(/Edit label .*Add skills .*Sync from… .*Update all/);
    expect(view).toMatch(/Select all +\/ Filter/);
    expect(view).toMatch(/❯ \[ \] release-notes +fixture\/tools/);
    // Native ANSI accents and reverse video inherit the terminal's light or dark profile.
    expect(tty.raw()).not.toContain("\x1b[48;");
    expect(tty.raw()).not.toContain("\x1b[38;");
    expect(tty.raw()).toContain("\x1b[7m");
    expect(view).not.toContain("MACHINES");
    expect(view).not.toContain("Skill details");
    await tty.press("\r", "Skill details");
    await tty.wait("Press c to check");
    await tty.press("\x1b", "Enter inspect");
    await tty.press("\r", "Enter actions");
    await tty.press("\r", "Review removal");
    expect(tty.text()).toMatch(/│ +❯ c +Check for updates +│/);
    const actionRow = tty
      .raw()
      .split("\n")
      .find((line) => line.includes("Check for updates"));
    expect(actionRow).toBeDefined();
    expect(actionRow).not.toContain("\x1b[48;");
    await tty.press("\x1b[<0;38;12M", "Installation");
    await tty.press("\r", "Show installation paths");
    await tty.press("\x1b", "Enter actions");
    await tty.press("\r", "Review removal");
    await tty.press("r", "y confirm");
    const review = await tty.waitFrame("y confirm");
    expect(review).toContain("╭─ Skill details");
    expect(review).toContain("╭─ Remove · release-notes");
    expect(review).toContain("p Paths");
    await tty.press("\x1b", "Enter inspect");
    expect(existsSync(laptop.file("release-notes"))).toBe(true);
    await tty.press("/", "Filter installed skills");
    expect(await tty.waitFrame("Enter apply")).toContain("Select all");
    await tty.press("abc", "No matches");
    expect(tty.text()).toContain("/ abc▌");
    await tty.press("\x1b", "Enter inspect");
    await tty.press("?", "╭─ Keyboard shortcuts");
    await tty.press("\x1b", "Enter inspect");
    await tty.press("s", "╭─ Sync global skills");
    await tty.press("\x1b", "Enter inspect");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
