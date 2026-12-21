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
