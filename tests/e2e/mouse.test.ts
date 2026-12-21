import { expect, test } from "vite-plus/test";
import { existsSync } from "node:fs";
import { machines } from "./machines.ts";
import { terminal } from "./terminal.ts";

function click(x: number, y: number) {
  return "\x1b[<0;" + x + ";" + y + "M\x1b[<0;" + x + ";" + y + "m";
}

test("click rows and shortcut labels, scroll, and release mouse tracking on exit", async () => {
  const { laptop, one } = machines();
  laptop.install("release-notes", one);
  laptop.install("test-review", one);
  const tty = terminal(laptop);
  try {
    await tty.wait("q quit");
    expect(tty.raw()).toContain("\x1b[?1000h");
    await tty.press("\x1b[<65;10;5M", "2/2");
    await tty.press(click(7, 5), "Skill details");
    expect(tty.text()).toContain("release-notes");
    await tty.press(click(26, 22), "Remove · release-notes");
    await tty.press(click(3, 22) + "\x1b", "Installed");
    expect(existsSync(laptop.file("release-notes"))).toBe(true);
    await tty.press(click(3, 22), "MACHINES");
    await tty.press(click(7, 6), "Tab Macs");
    await tty.press(click(24, 22), "Add a skill");
    await tty.press(click(12, 7) + "abc", "abc");
    expect(tty.text()).not.toContain("[<");
    await tty.press("\x1b", "Installed");
    await tty.finish();
    expect(tty.raw()).toContain("\x1b[?1000l\x1b[?1006l");
  } finally {
    tty.stop();
  }
});

test("click a sidebar peer and mark sync rows without confirming writes", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  const tty = terminal(laptop, 120);
  try {
    await tty.wait("Tab machines");
    await tty.press(click(9, 7), "Push ·");
    await tty.press(click(32, 6), "1 selected");
    await tty.press(click(32, 6), "0 selected");
    await tty.press(click(32, 6), "1 selected");
    await tty.press(click(62, 22), "Review push");
    await tty.press(click(5, 22) + click(47, 22), "Push ·");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    tty.resize(80);
    await tty.wait("Tab Macs");
    await tty.press(click(8, 5) + click(7, 6), "0 selected");
    await tty.press(click(3, 22), "MACHINES");
    await tty.press(click(7, 6), "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
