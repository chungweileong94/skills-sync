import { expect, test } from "vite-plus/test";
import { existsSync } from "node:fs";
import { machines } from "./machines.ts";
import { terminal } from "./terminal.ts";

test("stacked navigation, tabbed details and centered actions share a terminal", async () => {
  const { laptop, one } = machines();
  laptop.install("release-notes", one);
  laptop.install("test-review", one);
  const tty = terminal(laptop, 110);
  try {
    const view = await tty.waitFrame("q quit");
    expect(view).toMatch(/╭─ MACHINES .*╭─ Skill details/);
    expect(view).toMatch(/╭─ Skills .*1\/2 .*│/);
    expect(view).toMatch(/This Mac .*Overview .*Paths .*Sync/);
    expect(view).toMatch(/release-notes .*Source +fixture\/tools/);
    const colors = tty.raw().replaceAll("\x1b[1m", "").replaceAll("\x1b[22m", "");
    expect(colors).toContain("Press \x1b[36mc\x1b[39m to check");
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
    expect(review).toMatch(/╭─ MACHINES .*╭─ Skill details/);
    expect(review).toContain("╭─ Remove · release-notes");
    expect(review).toContain("p Paths");
    await tty.press("\x1b", "Enter inspect");
    expect(existsSync(laptop.file("release-notes"))).toBe(true);
    await tty.press("/", "╭─ Filter installed skills");
    const filter = await tty.waitFrame("Enter filter");
    expect(filter).toContain("╭─ MACHINES");
    expect(filter).toContain("╭─ Skill details");
    await tty.press("\x1b[<0;8;6Mabc", "abc");
    expect(tty.text()).not.toContain("Connecting to");
    expect(await tty.waitFrame("Enter filter")).toMatch(/│ +❯ abc +│/);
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
