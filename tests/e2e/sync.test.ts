import { test, expect } from "vite-plus/test";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { machines, official, url } from "./machines.ts";
import { fixture } from "../sandbox.ts";
import { terminal } from "./terminal.ts";

test("wide terminal pushes the pinned revision, preserves other skills and pulls a newer revision", async () => {
  const { laptop, desktop, one, advance } = machines();
  laptop.install("release-notes", one);
  const two = advance();
  desktop.install("test-review", two);
  desktop.cli("agents", "codex");
  const tty = terminal(laptop, 120);
  try {
    await tty.wait("release-notes");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    tty.resize(52, 12);
    await tty.waitFrame("TARGET AGENTS");
    await tty.press("v", "Source · fixture/tools");
    await tty.press("J", "Source commit");
    await tty.press("t", "Target agents · codex");
    tty.resize(120);
    await tty.waitFrame("Tab machines");
    await tty.press("\r", "Press Esc to go back, then Space to select this skill.");
    await tty.press("\x1b", "Enter review");
    await tty.press(" ", "1 selected");
    await tty.press("d", "Pull ·");
    await tty.wait("0 selected");
    await tty.press("d", "Push ·");
    await tty.press("x", "1 selected");
    await tty.press("\r", "1 verified");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.press("y", "Sync verified");
    expect(readFileSync(desktop.file("release-notes"), "utf8")).toContain("Revision one");
    expect(lstatSync(join(desktop.home, ".agents/skills/release-notes")).isDirectory()).toBe(true);
    expect(existsSync(join(desktop.home, ".claude/skills/release-notes"))).toBe(false);
    expect(readFileSync(desktop.file("test-review"), "utf8")).toContain("Same files");
    expect(desktop.run(official, "list", "-g", "--json")).toContain("release-notes");
    const same = JSON.parse(laptop.cli("compare", "desktop", "--json"));
    expect(same.rows.map((r: { action: string }) => r.action)).toEqual(["match", "keep"]);
    await tty.press("\r", "Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    // The comparison and details share the same content and "Esc back".
    // Wait for the details-only footer and exclude late comparison output.
    await tty.press("\r", "Enter back");
    const details = await tty.waitFrame("Enter back   Esc back");
    expect(details).toContain("Already in sync.");
    // The underlying comparison can also show the commit outside the dialog.
    const start = details.indexOf("╭─ release-notes");
    expect(start).toBeGreaterThan(0);
    const dialog = details.slice(start, details.indexOf("Enter back", start));
    expect(dialog.split(one)).toHaveLength(2);
    expect(details).not.toContain("Destination");
    expect(details).not.toContain("Space");
    await tty.press("\x1b", "Enter review");
    await tty.press("\x1b", "Installed");
    desktop.install("release-notes", two);
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press("d", "Pull ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    await tty.press("y", "Sync verified");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision two");
    expect(lstatSync(join(laptop.home, ".claude/skills/release-notes")).isSymbolicLink()).toBe(
      true,
    );
    expect(existsSync(laptop.file("test-review"))).toBe(false);
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
}, 60_000);

test("refuses a stale push, then refuses edited source contents at review", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  const tty = terminal(laptop, 112);
  try {
    await tty.wait("Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    appendFileSync(laptop.file("release-notes"), "private edit");
    await tty.press("y", "Source changed after review");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.press("\r", "Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "Sender files differ");
    await tty.wait("0 verified");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.press("\x1b", "Enter review");
    await tty.press("\x1b", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("cancelling a verified preview or changing the destination cannot apply it", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  const tty = terminal(laptop, 116);
  try {
    await tty.wait("Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    await tty.press("\x1b", "Enter review");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.press("\r", "1 verified");
    desktop.cli("agents", "claude-code");
    await tty.press("y", "state changed");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("a missing peer executable never affects local inventory", () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  unlinkSync(join(desktop.home, "bin/skills-sync"));
  expect(desktop.cli("doctor")).toContain("git version");
  const result = laptop.attempt("doctor", "desktop");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("PATH");
  desktop.cli("setup-peer");
  laptop.cli("peers", "add", "desktop", "--launcher");
  expect(laptop.cli("doctor", "desktop")).toContain("protocol 2");
  expect(laptop.cli("list")).toContain("release-notes");
  expect(existsSync(desktop.file("release-notes"))).toBe(false);
});

test("denied Git access blocks the preview without falling back to a different revision", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  // The Git transport allow-list stays file-only. Removing the rewrite simulates denied access.
  writeFileSync(join(desktop.home, ".gitconfig"), "");
  const tty = terminal(laptop, 108);
  try {
    await tty.wait("Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "0 verified");
    await tty.wait("Could not resolve the exact revision");
    expect(tty.text()).not.toContain(desktop.home);
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.press("\x1b", "Enter review");
    await tty.press("\x1b", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("Esc cancels an unresponsive connection and returns to the local inventory", async () => {
  const { laptop } = machines();
  // Keep both ends of the duplex channel open without returning any frames.
  writeFileSync(join(laptop.home, "bin/ssh"), "#!/bin/sh\nwhile IFS= read -r frame; do :; done\n");
  const tty = terminal(laptop);
  try {
    await tty.wait("Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Connecting to desktop");
    await tty.press("\x1b", "No skills here");
    await tty.press("a", "Add a skill");
    await tty.press("\x1b", "No skills here");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("a locally edited destination created by the stock CLI is protected before a revision change", async () => {
  const { laptop, desktop, one, advance } = machines();
  desktop.install("release-notes", one);
  appendFileSync(desktop.file("release-notes"), "desktop edit");
  laptop.install("release-notes", advance());
  const tty = terminal(laptop, 112);
  try {
    await tty.wait("Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "0 verified");
    await tty.wait("Local edits");
    expect(readFileSync(desktop.file("release-notes"), "utf8")).toContain("desktop edit");
    await tty.press("\x1b", "Enter review");
    await tty.press("\x1b", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("renamed skills disclose the upstream name on review and show both identities on conflict", async () => {
  const { laptop, desktop, one } = machines();
  const renamed = (target: typeof laptop, name: string) =>
    target.run(
      official,
      "add",
      url + "#" + one,
      "--skill",
      name,
      "--rename",
      "alias",
      "-a",
      "codex",
      "-g",
      "-y",
    );
  renamed(laptop, "release-notes");
  const tty = terminal(laptop, 104);
  try {
    await tty.wait("❯ [ ] alias");
    await tty.press("\r", "alias · tracked");
    await tty.press("\x1b", "Enter inspect");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    await tty.wait("fixture/tools@release-notes → alias");
    await tty.press("y", "Sync verified");
    const [copy] = JSON.parse(desktop.cli("list", "--json"));
    expect(copy.name).toBe("alias");
    expect(copy.renamedFrom).toBe("release-notes");
    await tty.press("\r", "Installed");
    renamed(desktop, "test-review");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "conflict");
    await tty.press("\r", "Different sources");
    await tty.wait("fixture/tools@release-notes");
    await tty.wait("fixture/tools@test-review");
    await tty.press("\x1b", "Enter review");
    await tty.press("\x1b", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("Machines follows terminal width, isolates navigation and resets marks across SSH peers", async () => {
  const { root, laptop, desktop, one } = machines();
  laptop.install("release-notes", one);
  // Two aliases use the same disposable SSH server. Neither reaches a real host.
  appendFileSync(
    join(root, "known_hosts"),
    "studio " + readFileSync(join(root, "host.pub"), "utf8"),
  );
  laptop.cli("peers", "add", "studio");
  const tty = terminal(laptop, 104);
  try {
    await tty.wait("+ Add machine");
    await tty.wait("This Mac");
    await tty.wait("desktop");
    await tty.press("\t", "Enter choose");
    await tty.press("j", "desktop");
    tty.resize(80);
    await tty.wait("Switch machine");
    await tty.press("\x1b", "Tab Macs");
    const compact = await tty.waitFrame("q quit");
    expect(compact).toContain("Installed");
    expect(compact).toContain("Tab Macs");
    expect(compact).toContain("+ Add machine");
    await tty.press("\t", "Switch machine");
    await tty.press("j", "desktop");
    await tty.press("\r", "No skills here");
    await tty.press("S", "Sync from");
    await tty.press("\r", "Push ·");
    await tty.wait("desktop");
    await tty.wait("From");
    await tty.wait(one.slice(0, 7));
    await tty.press(" ", "1 selected");
    tty.resize(104);
    await tty.wait("TARGET AGENTS");
    await tty.wait("1 selected");
    await tty.press("/", "Filter comparison");
    expect(await tty.press("conflict", "/ conflict▌")).toContain("No matches");
    await tty.press("\x1b", "1 selected");
    await tty.press("/", "Filter comparison");
    await tty.press("conflict", "No matches");
    await tty.press("\r", "No matches");
    await tty.press("\x1b", "0 selected");
    await tty.press("/", "Filter comparison");
    await tty.press("release", "release");
    await tty.press("\r", "/ release");
    await tty.press("x", "1 selected");
    await tty.press("\t", "Enter choose");
    await tty.press("G", "Add machine");
    await tty.press("\r", "Save a peer");
    await tty.press("\x1b", "1 selected");
    await tty.wait("/ release");
    await tty.wait("Push ·");
    await tty.press("\t", "Enter choose");
    await tty.press("G", "Add machine");
    await tty.press("\r", "Save a peer");
    await tty.press("bad alias", "bad alias");
    await tty.press("\r", "Could not add peer");
    await tty.press("\r", "1 selected");
    await tty.wait("/ release");
    await tty.wait("Push ·");
    await tty.press("\t", "Enter choose");
    await tty.press("j", "studio");
    await tty.press("\x1b", "1 selected");
    await tty.press("\t", "Enter choose");
    await tty.press("j", "studio");
    await tty.press("\r", "Connecting to studio");
    await tty.wait("Push ·");
    await tty.wait("0 selected");
    await tty.press("\t", "Enter choose");
    await tty.press("g", "This Mac");
    await tty.press("\r", "Installed");
    await tty.press("\t", "Enter choose");
    await tty.press("G", "Add machine");
    await tty.press("\r", "Save a peer");
    await tty.press("\x1b", "Installed");
    await tty.press("p", "Project ·");
    const project = await tty.waitFrame("q quit");
    expect(project).toContain("Project ·");
    expect(project).not.toContain("MACHINES");
    expect(existsSync(desktop.file("release-notes"))).toBe(false);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("paging accounts for machine and skill headers, target agents and details", async () => {
  const { laptop, desktop } = machines();
  desktop.cli("agents", "codex");
  for (let i = 0; i < 30; i++) fixture(join(laptop.home, ".agents"), "sample-" + i);
  const peers = [
    { host: "desktop" },
    ...Array.from({ length: 30 }, (_, i) => ({ host: "peer-" + i })),
  ];
  writeFileSync(join(laptop.home, ".config/skills-sync/config.json"), JSON.stringify({ peers }));
  const tty = terminal(laptop, 104);
  try {
    await tty.wait("+ Add machine");
    await tty.press("\t", "Enter choose");
    await tty.press("\x1b[6~", "6/33");
    await tty.press("\x1b[5~", "1/33");
    await tty.press("j", "2/33");
    await tty.press("\r", "No skills here");
    await tty.press("S", "Sync from");
    await tty.press("\r", "TARGET AGENTS");
    await tty.wait("1/30");
    await tty.press("\x1b[6~", "9/30");
    await tty.press("\x1b[6~", "17/30");
    await tty.press("\x1b[5~", "9/30");
    await tty.press("\t", "2/33");
    // The machine chooser pages five hosts at a time.
    await tty.press("\x1b[6~", "7/33");
    await tty.press("\x1b[5~", "2/33");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
