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
    await tty.press(click(10, 11), "1 selected");
    await tty.press(click(10, 11), "Enter inspect");
    await tty.press("\r", "f follow upstream");
    expect(tty.text()).toContain("release-notes · tracked");
    await tty.press(click(28, 22), "Remove · release-notes");
    await tty.press(click(3, 22) + "\x1b", "Enter inspect");
    expect(existsSync(laptop.file("release-notes"))).toBe(true);
    await tty.press(click(58, 14), "Enter choose");
    await tty.press(click(14, 11), "Tab Macs");
    await tty.press(click(40, 4), "Add a skill");
    await tty.press(click(12, 7) + "abc", "abc");
    expect(tty.text()).not.toContain("[<");
    await tty.press("\x1b", "Installed");
    await tty.finish();
    expect(tty.raw()).toContain("\x1b[?1000l\x1b[?1006l");
  } finally {
    tty.stop();
  }
});

test("click a machine tab and mark sync rows without confirming writes", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  const tty = terminal(laptop, 120);
  try {
    await tty.wait("Tab machines");
    await tty.press(click(100, 1), "No skills here");
    const connecting = await tty.press("S", "Connecting to desktop");
    expect(connecting).toContain("⇄ Skills Sync");
    expect(connecting).toContain("╭─ In progress");
    await tty.wait("Push ·");
    const comparison = await tty.waitFrame("Enter review");
    expect(comparison).toContain("⇄ Skills Sync");
    expect(comparison).not.toContain("MACHINES");
    expect(comparison).not.toContain("Skill details");
    expect(comparison).toMatch(/Skill +From +To +Action/);
    expect(comparison).toContain("v Revisions");
    await tty.press(click(17, 12), "Source commit");
    await tty.press("\x1b[C", "Target agents");
    await tty.press("o", "TARGET AGENTS");
    await tty.press(click(12, 10), "1 selected");
    await tty.press(click(12, 10), "0 selected");
    await tty.press(click(12, 10), "1 selected");
    await tty.press(click(110, 6), "Review push");
    await tty.press(click(5, 22) + "\x1b", "Enter review");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    tty.resize(80);
    expect(await tty.waitFrame("Tab Macs")).toMatch(/❯ \[×\] release-notes .*install/);
    await tty.press(click(8, 10), "0 selected");
    const lines = (await tty.waitFrame("Tab Macs")).split("\n");
    const nav = lines.findIndex((line) => line.includes("Tab Macs"));
    await tty.press(click(8, nav + 1), "Enter choose");
    await tty.press(click(14, 11), "Installed");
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
    await tty.press("\r", "Skill details");
    await tty.press(click(18, 5), "Installation");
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

test("every checkbox cell toggles selection and action dialog controls work in place", async () => {
  const { laptop, one } = machines();
  laptop.install("release-notes", one);
  const tty = terminal(laptop, 110);
  try {
    await tty.wait("Enter inspect");
    await tty.press(click(8, 9), "1 selected");
    await tty.press(click(8, 9), "Enter inspect");
    for (const col of [5, 6, 7]) {
      await tty.press(click(col, 11), "1 selected");
      await tty.press(click(col, 11), "Enter inspect");
    }
    await tty.press("\r", "Enter actions");
    await tty.press(click(35, 21), "Review removal");
    await tty.press(click(57, 15), "Enter actions");
    await tty.press("\r", "Review removal");
    await tty.press("k", "Review removal");
    await tty.press(click(44, 15), "Remove · release-notes");
    await tty.press("\x1b", "Enter inspect");
    tty.resize(60);
    await tty.waitFrame("Missing on desktop");
    for (const col of [5, 6, 7]) {
      await tty.press(click(col, 12), "1 selected");
      await tty.press(click(col, 12), "Enter inspect");
    }
    await tty.finish();
  } finally {
    tty.stop();
  }
}, 60000);
