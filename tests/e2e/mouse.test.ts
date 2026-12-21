import { fixture } from "../sandbox.ts";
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
    await tty.press("\x1b[<65;10;11M", "2/2");
    await tty.press(click(7, 11), "f follow upstream");
    expect(tty.text()).toContain("release-notes · tracked");
    await tty.press(click(26, 22), "Remove · release-notes");
    await tty.press(click(3, 22) + "\x1b", "Enter inspect");
    expect(existsSync(laptop.file("release-notes"))).toBe(true);
    await tty.press(click(3, 22), "Enter choose");
    await tty.press(click(7, 5), "Tab Macs");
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
    const connecting = await tty.press(click(9, 6), "Connecting to desktop");
    expect(connecting).toMatch(/╭─ MACHINES .*╭─ Skill details/);
    expect(connecting).toContain("╭─ In progress");
    await tty.wait("Push ·");
    const comparison = await tty.waitFrame("Enter review");
    expect(comparison).toMatch(/╭─ MACHINES .*╭─ Skill details/);
    expect(comparison).toMatch(/╭─ Skills .*1\/1/);
    expect(comparison).toContain("v Revisions");
    await tty.press(click(61, 5), "Source commit");
    await tty.press("\x1b[C", "Target agents");
    await tty.press("o", "TARGET AGENTS");
    await tty.press(click(12, 11), "1 selected");
    await tty.press(click(12, 11), "0 selected");
    await tty.press(click(12, 11), "1 selected");
    await tty.press(click(62, 22), "Review push");
    await tty.press(click(5, 22) + click(47, 22), "Enter review");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    tty.resize(80);
    expect(await tty.waitFrame("Tab Macs")).toMatch(/╭─ MACHINES .*╭─ Skill details/);
    await tty.press(click(8, 11), "0 selected");
    await tty.press(click(3, 22), "Enter choose");
    await tty.press(click(7, 5), "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("skill tabs survive a resize and review only the selected skill", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  laptop.install("test-review", one);
  const tty = terminal(laptop);
  try {
    await tty.wait("Enter inspect");
    await tty.press(click(47, 5), "Installation");
    await tty.wait("p Paths");
    tty.resize(54);
    await tty.waitFrame("Installation");
    await tty.press("\x1b[D", "Revision");
    await tty.press("s", "0 selected");
    await tty.press(click(9, 9), "1 selected");
    await tty.press("\r", "1 verified");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.press("\x1b", "Enter inspect");
    await tty.press("\r", "Skill details");
    await tty.press("p", "Installation");
    await tty.press("s", "0 selected");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    await tty.press("y", "1 synced");
    expect(existsSync(desktop.file("release-notes"))).toBe(true);
    expect(existsSync(desktop.file("test-review"))).toBe(false);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("narrow details distinguish long skills and SSH aliases before connecting", async () => {
  const { repo, advance, laptop } = machines();
  const name = "review-project-environment-production";
  fixture(repo, name, "Long name");
  laptop.install(name, advance());
  const prefix = "workstation-team-development-environment-";
  for (const suffix of ["east", "west"]) laptop.cli("peers", "add", prefix + suffix);
  const tty = terminal(laptop, 70);
  try {
    await tty.wait("Enter inspect");
    await tty.press("\r", "Skill details");
    await tty.wait(name);
    await tty.press("s", "0 selected");
    await tty.wait("-east");
    await tty.wait("-west");
    await tty.press("j", prefix + "east");
    await tty.press("j", prefix + "west");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
