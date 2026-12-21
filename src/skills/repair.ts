import { open, unlink } from "node:fs/promises";
import { posix } from "node:path";
import { resolveSource } from "skills";
import { z } from "zod";
import {
  check,
  commitPattern,
  fingerprint,
  namePattern,
  parseJson,
  readOptional,
  slugPattern,
  statEntry,
} from "../common.ts";
import { writePrivate } from "../config.ts";
import { inspect, safeParent } from "./content.ts";
import { inventory, requireSkill, writable, type Inventory, type Skill } from "./inventory.ts";
import { remember } from "./recovery.ts";
import { githubUrl, Sources, stage } from "./sources.ts";

export function canRepair(skill: Skill) {
  return (
    skill.scope === "global" &&
    skill.status === "tracked" &&
    skill.lock?.sourceType === "github" &&
    skill.lock.commit === undefined &&
    !!skill.source &&
    slugPattern.test(skill.source) &&
    namePattern.test(skill.name) &&
    namePattern.test(skill.renamedFrom ?? skill.name)
  );
}

// Vercel has no metadata-only write API. Restrict this exception to a known
// global schema and retain the original document, including unknown fields.
const globalLock = z.looseObject({
  version: z.literal(3),
  skills: z.record(
    z.string(),
    z.looseObject({
      source: z.string(),
      sourceType: z.string(),
    }),
  ),
});

async function readRepairLock(inv: Inventory, skill: Skill) {
  await safeParent(inv.cwd, inv.lock);
  const info = await statEntry(inv.lock);
  check(info?.isFile() && info.nlink === 1, "Expected a regular, unlinked skills lockfile.");
  const raw = await readOptional(inv.lock);
  check(raw && fingerprint(raw) === inv.lockDigest, "Lockfile changed. Review again.");
  const document = parseJson(raw, inv.lock);
  check(
    globalLock.safeParse(document).success,
    "Repair requires a version 3 global skills lockfile.",
  );
  // Refuse duplicate keys or values JSON reserialization would silently alter.
  const compact = raw.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (token) =>
    token.startsWith('"') ? token : "",
  );
  check(JSON.stringify(document) === compact, "Cannot safely round-trip this lockfile.");
  const lock = document as z.infer<typeof globalLock>;
  const entry = lock.skills[skill.name];
  check(
    entry &&
      Object.hasOwn(lock.skills, skill.name) &&
      entry.sourceType === "github" &&
      entry.source === skill.source &&
      entry.ref === skill.lock?.ref &&
      !Object.hasOwn(entry, "commit"),
    "Expected a GitHub skill with a missing commit.",
  );
  check(
    entry.sourceUrl === undefined || entry.sourceUrl === githubUrl(entry.source),
    "The lockfile URL does not match the GitHub source.",
  );
  return { lock, entry };
}

export async function matchingCommit(
  inv: Inventory,
  skill: Skill,
  digest: string,
  requested: string,
  signal?: AbortSignal,
  pool?: Sources,
) {
  const { entry } = await readRepairLock(inv, skill);
  const repo = entry.source;
  const ref = skill.lock?.ref;
  if (requested) check(commitPattern.test(requested), "Enter a full 40-character commit SHA.");
  if (ref) {
    check(
      /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(ref) && !ref.includes(".."),
      "Unsupported Git ref.",
    );
    check(
      !commitPattern.test(ref) || !requested || ref === requested,
      "The recorded pin cannot be changed by repair.",
    );
  }
  let commit = requested || (ref && commitPattern.test(ref) ? ref : "");
  if (!commit) {
    // Vercel's blob fast path can return files without a commit ID.
    const handle = await resolveSource(githubUrl(repo), { ...inv, ref, signal, fullDepth: true });
    try {
      check(
        handle.source.type === "github" &&
          handle.source.url.toLowerCase() === githubUrl(repo).toLowerCase() &&
          handle.source.commit &&
          commitPattern.test(handle.source.commit),
        "Could not resolve a GitHub commit.",
      );
      commit = handle.source.commit;
    } finally {
      await handle.dispose();
    }
  }
  signal?.throwIfAborted();
  const sources = pool ?? new Sources(inv, signal);
  try {
    // Reopen by SHA exactly as sync will, even when the branch has moved.
    const source = await sources.pinned(repo, commit);
    const original = skill.renamedFrom ?? skill.name;
    const path = source.skills.find((s) => s.name === original)?.path;
    check(
      entry.skillPath === undefined || (path && posix.join(path, "SKILL.md") === entry.skillPath),
      "The skill path differs from the recorded source.",
    );
    const staged = await stage(inv, source, { name: skill.name, original });
    check(
      staged === digest,
      "Installed files differ from this commit. Nothing changed. Check for local edits or try a known older commit.",
    );
    return commit;
  } finally {
    if (!pool) await sources.dispose();
  }
}

// Cooperate with the Vercel Skills v3 global lock writer. Never break a
// competing writer's marker, even if it appears stale.
async function recordCommit(inv: Inventory, skill: Skill, commit: string) {
  await safeParent(inv.cwd, inv.lock);
  const marker = inv.lock + ".lock";
  const handle = await open(marker, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error("Skills lockfile is busy. Try again later.");
    throw error;
  });
  try {
    const owned = await handle.stat();
    const ownsMarker = async () => {
      const current = await statEntry(marker);
      return current?.ino === owned.ino && current.dev === owned.dev;
    };
    try {
      const { lock, entry } = await readRepairLock(inv, skill);
      entry.commit = commit;
      await writePrivate(inv.lock, lock, async () => {
        await readRepairLock(inv, skill);
        check(await ownsMarker(), "Skills lock ownership changed. Review again.");
      });
    } finally {
      if (await ownsMarker()) await unlink(marker);
    }
  } finally {
    await handle.close();
  }
}

export async function saveCommit(inv: Inventory, skill: Skill, commit: string, digest: string) {
  // Backups may take time. Recheck after copying, immediately before writing.
  const current = await inspect(inv, skill.name, skill);
  check(current.digest === digest, "Files changed during backup. Review again.");
  await recordCommit(inv, skill, commit);
  const after = await inventory(inv.scope, inv.cwd);
  writable(after);
  const repaired = requireSkill(after, skill.name);
  const state = await inspect(after, skill.name, repaired);
  check(
    repaired.status === "tracked" &&
      repaired.lock?.commit === commit &&
      repaired.source === skill.source &&
      state.digest === digest,
    "Could not verify the repaired skill.",
  );
  await remember(after, repaired, state);
  return after;
}
