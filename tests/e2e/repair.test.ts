import { execFileSync } from "node:child_process";
import { skillMd } from "../sandbox.ts";
import { expect, test } from "vite-plus/test";
import { appendFileSync, readFileSync, writeFileSync, statSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { machines } from "./machines.ts";
import { terminal } from "./terminal.ts";

function legacy(pinned = false) {
  const pair = machines();
  const { laptop, one } = pair;
  laptop.install("release-notes", pinned ? one : undefined);
  const path = join(laptop.home, ".agents/.skill-lock.json");
  const read = () => JSON.parse(readFileSync(path, "utf8"));
  const lock = read();
  delete lock.skills["release-notes"].commit;
  lock.extra = { preserve: true };
  const raw = JSON.stringify(lock, null, 2);
  writeFileSync(path, raw);
  return { ...pair, read, path, raw, lock };
}

test("missing commit repair previews, cancels and records only verified metadata", async () => {
  const { laptop, read, raw, path, one, lock } = legacy();
  const file = laptop.file("release-notes");
  const link = join(laptop.home, ".claude/skills/release-notes");
  const original = statSync(file);
  const target = readlinkSync(link);
  const tty = terminal(laptop, 70);
  try {
    expect(await tty.waitFrame("Missing on desktop")).toMatch(
      /❯ \[ \] release-notes.*− desktop.*no commit.*│/,
    );
    await tty.press("\r", "m repair commit");
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Repair missing commit");
    await tty.wait(one);
    await tty.press("\x1b", "no commit");
    expect(readFileSync(path, "utf8")).toBe(raw);
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Repair missing commit");
    await tty.press("y", "Repaired · release-notes");
    lock.skills["release-notes"].commit = one;
    expect(read()).toEqual(lock);
    expect(statSync(file).ino).toBe(original.ino);
    expect(statSync(file).mtimeMs).toBe(original.mtimeMs);
    expect(readlinkSync(link)).toBe(target);
    const state = join(laptop.home, ".local/state/skills-sync");
    const journal = JSON.parse(readFileSync(join(state, "last-operation.json"), "utf8"));
    expect(readFileSync(join(state, "backups", journal.id, "lock.before.json"), "utf8")).toBe(raw);
    await tty.press("\r", one.slice(0, 8));
    await tty.press("m", "Select a tracked global GitHub skill");
    await tty.finish();
    expect(JSON.parse(laptop.cli("compare", "desktop", "--json")).rows[0].action).toBe("install");
  } finally {
    tty.stop();
  }
});

test("a moved branch requires an exact match and accepts a verified older commit", async () => {
  const { laptop, one, advance, path, raw, read } = legacy();
  advance();
  const tty = terminal(laptop);
  try {
    await tty.wait("no commit");
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Installed files differ");
    expect(readFileSync(path, "utf8")).toBe(raw);
    await tty.press("\r", "no commit");
    await tty.press("m", "Find matching commit");
    await tty.press(one, one);
    await tty.press("\r", "Repair missing commit");
    await tty.press("y", "Repaired · release-notes");
    expect(read().skills["release-notes"].commit).toBe(one);
    expect(read().skills["release-notes"].ref).toBeUndefined();
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("repair respects pins and rejects stale files, local edits and stale locks", async () => {
  const { laptop, one, advance, path, raw, lock } = legacy(true);
  const two = advance();
  const tty = terminal(laptop);
  const file = laptop.file("release-notes");
  const original = readFileSync(file);
  try {
    await tty.wait("no commit");
    await tty.press("m", "Find matching commit");
    await tty.press(two, two);
    await tty.press("\r", "recorded pin cannot be changed");
    await tty.press("\r", "no commit");
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Repair missing commit");
    await tty.wait(one);
    appendFileSync(file, "edited");
    await tty.press("y", "Files changed since review");
    await tty.press("\r", "no commit");
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Installed files differ");
    expect(readFileSync(file, "utf8")).toContain("edited");
    expect(readFileSync(path, "utf8")).toBe(raw);
    writeFileSync(file, original);
    await tty.press("\r", "no commit");
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Repair missing commit");
    const changed = JSON.stringify({ ...lock, extra: "other writer" });
    writeFileSync(path, changed);
    await tty.press("y", "lock or settings changed");
    expect(readFileSync(path, "utf8")).toBe(changed);
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("repair verifies a root SKILL.md and preserves the recorded branch", async () => {
  const { laptop, repo, advance } = machines();
  writeFileSync(join(repo, "SKILL.md"), skillMd("root-test"));
  execFileSync("git", ["add", "SKILL.md"], { cwd: repo });
  const commit = advance();
  laptop.install("root-test", "main");
  const path = join(laptop.home, ".agents/.skill-lock.json");
  const lock = JSON.parse(readFileSync(path, "utf8"));
  const entry = lock.skills["root-test"];
  expect(entry.skillPath).toBe("SKILL.md");
  delete entry.commit;
  writeFileSync(path, JSON.stringify(lock));
  const tty = terminal(laptop);
  try {
    await tty.wait("no commit");
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Repair missing commit");
    await tty.press("y", "Repaired · root-test");
    expect(JSON.parse(readFileSync(path, "utf8")).skills["root-test"]).toEqual({
      ...entry,
      commit,
      ref: "main",
    });
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("repair respects a competing Vercel lockfile writer", async () => {
  const { laptop, path, raw } = legacy();
  const marker = path + ".lock";
  const tty = terminal(laptop);
  try {
    await tty.wait("no commit");
    await tty.press("m", "Find matching commit");
    await tty.press("\r", "Repair missing commit");
    writeFileSync(marker, "owned by Vercel", { flag: "wx" });
    await tty.press("y", "Skills lockfile is busy");
    expect(readFileSync(path, "utf8")).toBe(raw);
    expect(readFileSync(marker, "utf8")).toBe("owned by Vercel");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
