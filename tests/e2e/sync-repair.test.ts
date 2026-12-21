import { expect, test } from "vite-plus/test";
import { appendFileSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { machines, type Machine } from "./machines.ts";
import { terminal } from "./terminal.ts";

const name = "release-notes";
function withoutCommit(machine: Machine) {
  machine.install(name);
  const path = join(machine.home, ".agents/.skill-lock.json");
  const read = () => readFileSync(path, "utf8");
  const lock = JSON.parse(read());
  delete lock.skills[name].commit;
  const raw = JSON.stringify(lock, null, 2);
  writeFileSync(path, raw);
  return { lock, raw, read };
}

for (const direction of ["push", "pull"]) {
  test(direction + " repairs only the missing commit after confirmation", async () => {
    const { laptop, desktop, one, advance } = machines();
    const push = direction === "push";
    const source = push ? laptop : desktop;
    const dest = push ? desktop : laptop;
    source.install(name, one);
    const { lock, raw, read } = withoutCommit(dest);
    advance();
    const paths = [dest.file(name), join(dest.home, ".claude/skills", name)];
    const placements = () => paths.map((p) => lstatSync(p).ino);
    const before = placements();
    const compare = () => JSON.parse(laptop.cli("compare", "desktop", "--json")).rows[0];
    expect(compare().action).toBe(push ? "repair" : "skip");
    const tty = terminal(laptop, 120);
    try {
      await tty.wait("Installed");
      await tty.press("s", "Sync global skills");
      await tty.press("\r", "Push ·");
      if (!push) await tty.press("d", "Pull ·");
      await tty.press("x", "1 selected");
      await tty.press("\r", "Repair missing commit");
      await tty.wait(one);
      expect(tty.text()).not.toContain("Placement ·");
      await tty.press("\x1b", push ? "Push ·" : "Pull ·");
      expect(read()).toBe(raw);
      await tty.press("\r", "Repair missing commit");
      await tty.press("y", "Recorded missing commit");
      await tty.press("\r", "Installed");
      await tty.finish();
      lock.skills[name].commit = one;
      expect(JSON.parse(read())).toEqual(lock);
      expect(placements()).toEqual(before);
      expect(compare().action).toBe("match");
    } finally {
      tty.stop();
    }
  });
}

test("sync blocks stale repairs and verifies even identical edits against Git", async () => {
  const { laptop, desktop, one } = machines();
  laptop.install(name, one);
  const { read, raw } = withoutCommit(desktop);
  const tty = terminal(laptop, 120);
  try {
    await tty.wait("Installed");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "Repair missing commit");
    appendFileSync(desktop.file(name), "edit");
    await tty.press("y", "state changed");
    await tty.press("\r", "Installed");
    expect(JSON.parse(laptop.cli("compare", "desktop", "--json")).rows[0].action).toBe("conflict");
    appendFileSync(laptop.file(name), "edit");
    await tty.press("s", "Sync global skills");
    await tty.press("\r", "Push ·");
    await tty.press(" ", "1 selected");
    await tty.press("\r", "0 verified");
    expect(read()).toBe(raw);
    await tty.press("\x1b", "Push ·");
    await tty.press("\x1b", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
