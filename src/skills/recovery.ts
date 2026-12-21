import { randomUUID } from "node:crypto";
import { cp, mkdir, readlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { check, fingerprint, message, readOptional, statEntry } from "../common.ts";
import { stateDir, writePrivate } from "../config.ts";
import { contains, type Footprint } from "./content.ts";
import type { Inventory, Skill } from "./inventory.ts";

export async function serialize<T>(work: () => Promise<T>): Promise<T> {
  const dir = stateDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "writer.lock");
  try {
    await writeFile(file, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(
        "A write is in progress. Check the PID in " + file + " before clearing a stale lock.",
        { cause: e },
      );
    throw e;
  }
  try {
    return await work();
  } finally {
    await unlink(file);
  }
}

const receipt = (inv: Inventory, skill: Skill) =>
  join(
    stateDir(),
    "verified",
    fingerprint([inv.lock, skill.name, skill.source, skill.lock, skill.renamedFrom]) + ".json",
  );
export async function previousDigest(inv: Inventory, skill: Skill) {
  const raw = await readOptional(receipt(inv, skill));
  return raw ? (JSON.parse(raw).digest as string) : undefined;
}
export async function remember(inv: Inventory, skill: Skill, footprint: Footprint) {
  check(footprint.digest, "The installed files are missing");
  await writePrivate(receipt(inv, skill), { digest: footprint.digest });
}

// Each operation gets a private preimage. Never restore the whole lock automatically,
// since Vercel may have added unrelated entries while we were working.
export async function recoverable<T>(
  inv: Inventory,
  operation: string,
  footprints: Footprint[],
  work: () => Promise<T>,
): Promise<T> {
  const id = new Date().toISOString().replaceAll(":", "-") + "-" + randomUUID();
  const dir = join(stateDir(), "backups", id);
  const journal = join(stateDir(), "last-operation.json");
  const record = { id, operation, scope: inv.scope, lock: inv.lock };
  const placements: { path: string; copy?: string; link?: string }[] = [];
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const footprint of footprints) {
    for (const path of footprint.paths) {
      check(!contains(path, dir), "Recovery location overlaps a skill");
      if (footprint.copies.includes(path)) {
        const copy = "copy-" + placements.length;
        await cp(path, join(dir, copy), {
          recursive: true,
          errorOnExist: true,
          force: false,
          verbatimSymlinks: true,
        });
        placements.push({ path, copy });
      } else placements.push({ path, link: await readlink(path) });
    }
  }
  if (await statEntry(inv.lock)) await cp(inv.lock, join(dir, "lock.before.json"));
  if (inv.gitignore && (await statEntry(inv.gitignore)))
    await cp(inv.gitignore, join(dir, "gitignore.before"));
  await writePrivate(join(dir, "manifest.json"), {
    ...record,
    placements,
    gitignore: inv.gitignore,
  });
  await writePrivate(journal, { ...record, status: "unknown" });
  try {
    const result = await work();
    await writePrivate(journal, { ...record, status: "verified" });
    return result;
  } catch (e) {
    await writePrivate(journal, { ...record, status: "incomplete" }).catch(() => {});
    throw new Error(message(e) + ". Check the inventory before retrying. Recovery copy: " + dir, {
      cause: e,
    });
  }
}
