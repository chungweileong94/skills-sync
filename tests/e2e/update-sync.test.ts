import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { machine, machines } from "./machines.ts";
import { terminal } from "./terminal.ts";

const name = "release-notes";

function group() {
  const { root, laptop, desktop, advance } = machines();
  const studio = machine(root, "studio");
  writeFileSync(join(root, "studio-env.json"), JSON.stringify(studio.env));
  appendFileSync(
    join(root, "known_hosts"),
    "studio " + readFileSync(join(root, "host.pub"), "utf8"),
  );
  const config = join(laptop.home, "ssh.conf");
  const ssh = readFileSync(config, "utf8");
  writeFileSync(
    config,
    "Host studio\n" + ssh.slice(ssh.indexOf("  ProxyCommand")).trimEnd() + " studio\n" + ssh,
  );
  laptop.cli("peers", "add", "studio");
  laptop.install(name);
  desktop.install(name);
  const commit = advance();
  return { root, laptop, desktop, studio, commit };
}

async function update(tty: ReturnType<typeof terminal>) {
  await tty.wait("Installed");
  await tty.press("u", "Update · release-notes");
  await tty.press("y", "s sync to other machines");
  await tty.press("s", "0 selected");
}

test("a verified update can replace and install just this skill across two machines", async () => {
  const { root, laptop, desktop, studio, commit } = group();
  laptop.install("test-review");
  const tty = terminal(laptop, 110);
  try {
    await update(tty);
    await tty.press("x", "2 selected");
    await tty.press("\r", "2 verified");
    await tty.wait("desktop · Replace");
    await tty.wait("studio · Install");
    await tty.wait(commit);
    const requests = readFileSync(join(root, "studio-requests.jsonl"), "utf8");
    expect(requests).toContain("release-notes");
    expect(requests).not.toContain("test-review");
    expect(readFileSync(desktop.file(name), "utf8")).toContain("Revision one");
    expect(existsSync(studio.file(name))).toBe(false);
    await tty.press("y", "2 synced");
    for (const peer of [desktop, studio]) {
      expect(readFileSync(peer.file(name), "utf8")).toContain("Revision two");
      expect(JSON.parse(peer.cli("list", "--json"))[0].lock.commit).toBe(commit);
      expect(existsSync(peer.file("test-review"))).toBe(false);
    }
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("cancelling a selected push keeps the local update and does not contact other peers", async () => {
  const { laptop, desktop, studio } = group();
  laptop.env.SKILLS_SYNC_PREFETCH = "0";
  const log = join(laptop.home, "calls");
  const bin = join(laptop.home, "bin/ssh");
  writeFileSync(
    bin,
    readFileSync(bin, "utf8").replace(
      "exec /usr/bin/ssh",
      'echo "$@" >> "$HOME/calls"\nexec /usr/bin/ssh',
    ),
  );
  const tty = terminal(laptop);
  try {
    await update(tty);
    expect(existsSync(log)).toBe(false);
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    await tty.press("\x1b", "Installed");
    expect(readFileSync(log, "utf8")).not.toContain("studio");
    expect(readFileSync(laptop.file(name), "utf8")).toContain("Revision two");
    expect(readFileSync(desktop.file(name), "utf8")).toContain("Revision one");
    expect(existsSync(studio.file(name))).toBe(false);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("a stale destination fails independently while the other receives the reviewed revision", async () => {
  const { laptop, desktop, studio } = group();
  const tty = terminal(laptop, 110);
  try {
    await update(tty);
    await tty.press("x", "2 selected");
    await tty.press("\r", "2 verified");
    appendFileSync(desktop.file(name), "local-only");
    await tty.press("y", "1 synced · 0 skipped · 1 failed");
    expect(readFileSync(desktop.file(name), "utf8")).toContain("local-only");
    expect(readFileSync(studio.file(name), "utf8")).toContain("Revision two");
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("conflicting copies are skipped before confirmation", async () => {
  const { laptop, desktop, studio } = group();
  appendFileSync(desktop.file(name), "local-only");
  const tty = terminal(laptop, 110);
  try {
    await update(tty);
    await tty.press("x", "2 selected");
    await tty.press("\r", "1 verified · 1 skipped");
    await tty.wait("Skipped · desktop");
    await tty.press("y", "1 synced · 1 skipped · 0 failed");
    expect(readFileSync(desktop.file(name), "utf8")).toContain("local-only");
    expect(readFileSync(studio.file(name), "utf8")).toContain("Revision two");
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("a new local revision cannot replace the update offered by the picker", async () => {
  const { laptop, desktop, one, advance } = machines();
  laptop.install(name);
  advance();
  const tty = terminal(laptop, 110);
  try {
    await update(tty);
    laptop.install(name, one);
    await tty.press(" ", "1 selected");
    await tty.press("\r", "Local skill changed since update");
    await tty.press("\x1b", "Installed");
    expect(existsSync(desktop.file(name))).toBe(false);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

async function removeLocal(tty: ReturnType<typeof terminal>) {
  await tty.wait("Enter inspect");
  await tty.press("r", "y confirm");
  await tty.press("y", "s remove from other machines");
}

test("removal is local by default and never connects without opting in", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install(name, one);
  desktop.install(name, one);
  laptop.env.SKILLS_SYNC_PREFETCH = "0";
  const ssh = join(laptop.home, "bin/ssh");
  writeFileSync(ssh, '#!/bin/sh\ntouch "$HOME/contacted"\nexit 1\n');
  const tty = terminal(laptop);
  try {
    await removeLocal(tty);
    await tty.press("\r", "No skills here");
    expect(existsSync(laptop.file(name))).toBe(false);
    expect(existsSync(desktop.file(name))).toBe(true);
    expect(existsSync(join(laptop.home, "contacted"))).toBe(false);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("confirmed removal backs up matching placements and protects stale peers", async () => {
  const { laptop, desktop, studio } = group();
  const original = JSON.parse(laptop.cli("list", "--json"))[0].lock.commit;
  studio.install(name, original);
  desktop.install("test-review", original);
  const tty = terminal(laptop, 112);
  try {
    await removeLocal(tty);
    await tty.press("s", "0 selected");
    await tty.press("x", "2 selected");
    await tty.press("\r", "2 verified");
    await tty.wait("desktop · Remove all placements");
    await tty.wait("studio · Remove all placements");
    await tty.wait("y remove verified copies");
    expect(existsSync(laptop.file(name))).toBe(false);
    expect(existsSync(desktop.file(name))).toBe(true);
    appendFileSync(studio.file(name), "keep this edit");
    await tty.press("y", "1 removed · 0 skipped · 1 failed");
    expect(readFileSync(studio.file(name), "utf8")).toContain("keep this edit");
    expect(existsSync(desktop.file(name))).toBe(false);
    expect(existsSync(join(desktop.home, ".claude/skills", name))).toBe(false);
    expect(existsSync(desktop.file("test-review"))).toBe(true);
    const state = join(desktop.home, ".local/state/skills-sync");
    const journal = JSON.parse(readFileSync(join(state, "last-operation.json"), "utf8"));
    expect(journal.status).toBe("verified");
    const backup = join(state, "backups", journal.id);
    expect(readFileSync(join(backup, "lock.before.json"), "utf8")).toContain(name);
    const manifest = JSON.parse(readFileSync(join(backup, "manifest.json"), "utf8"));
    const copy = manifest.placements.find((p: { copy?: string }) => p.copy);
    expect(readFileSync(join(backup, copy.copy, "SKILL.md"), "utf8")).toContain("Revision one");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("removal skips different revisions and edited files without offering confirmation", async () => {
  const { laptop, desktop, studio, commit } = group();
  studio.install(name, commit);
  appendFileSync(desktop.file(name), "keep my work");
  const tty = terminal(laptop, 110);
  try {
    await removeLocal(tty);
    await tty.press("s", "0 selected");
    await tty.press("x", "2 selected");
    await tty.press("\r", "0 verified · 2 skipped");
    await tty.wait("Different revision");
    expect(tty.text()).toContain("Files differ");
    await tty.press("\x1b", "No skills here");
    expect(readFileSync(studio.file(name), "utf8")).toContain("Revision two");
    expect(readFileSync(desktop.file(name), "utf8")).toContain("keep my work");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("cancelling a verified removal leaves the remote copy intact", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install(name, one);
  desktop.install(name, one);
  const tty = terminal(laptop);
  try {
    await removeLocal(tty);
    await tty.press("s", "0 selected");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    await tty.press("\x1b", "No skills here");
    expect(existsSync(desktop.file(name))).toBe(true);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("Sync from another saved machine sends only the reviewed skill to the active remote", async () => {
  const { laptop, desktop, studio } = group();
  desktop.install("test-review");
  const tty = terminal(laptop, 112);
  try {
    await tty.wait("Enter inspect");
    await tty.press("\t", "Enter choose");
    await tty.press("j", "desktop");
    await tty.press("j", "studio");
    await tty.press("\r", "No skills here");
    await tty.press("S", "Sync from");
    await tty.press("j", "2/2");
    await tty.press("\r", "Push ·");
    await tty.wait("desktop → studio");
    await tty.press("j", "2/2");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "1 verified");
    await tty.press("y", "Sync verified");
    expect(existsSync(studio.file("test-review"))).toBe(true);
    expect(existsSync(laptop.file("test-review"))).toBe(false);
    expect(existsSync(studio.file(name))).toBe(false);
    await tty.press("\r", "q quit");
    await tty.finish();
  } finally {
    tty.stop();
  }
}, 60000);

test("a slow second peer updates the active remote's missing indicator in compact and wide layouts", async () => {
  const { laptop } = group();
  const bin = join(laptop.home, "bin/ssh");
  writeFileSync(
    bin,
    readFileSync(bin, "utf8").replace(
      "exec /usr/bin/ssh",
      [
        'case "$*" in *" studio "*)',
        'while [ ! -f "$HOME/release-studio" ]; do sleep .1; done;; esac',
        "exec /usr/bin/ssh",
      ].join("\n"),
    ),
  );
  const tty = terminal(laptop, 110);
  try {
    await tty.wait("Enter inspect");
    await tty.press("\t", "Enter choose");
    await tty.press("j", "desktop");
    await tty.press("\r", "q quit");
    expect(await tty.waitFrame("Sync agents")).not.toContain("Missing on studio");
    writeFileSync(join(laptop.home, "release-studio"), "");
    expect(await tty.waitFrame("Missing on studio")).toContain("− studio");
    tty.resize(60);
    expect(await tty.waitFrame("Missing on studio")).toContain("− studio");
    await tty.finish();
  } finally {
    writeFileSync(join(laptop.home, "release-studio"), "");
    tty.stop();
  }
}, 60000);
