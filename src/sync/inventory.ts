import { z } from "zod";
import {
  check,
  commitPattern,
  fingerprint,
  mapConcurrent,
  namePattern,
  slugPattern,
  unique,
} from "../common.ts";
import { agentId, settings } from "../config.ts";
import { inspect } from "../skills/content.ts";
import {
  configuredAgents,
  effectivePaths,
  inventory,
  writable,
  type Inventory,
  type Skill,
} from "../skills/inventory.ts";
import { canRepair } from "../skills/repair.ts";
import { previousDigest } from "../skills/recovery.ts";

export const nameSchema = z.string().regex(namePattern);
export const names = z
  .array(nameSchema)
  .min(1)
  .max(500)
  .refine((x) => unique(x).length === x.length);
export const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const pinSchema = z.strictObject({
  repo: z.string().regex(slugPattern),
  original: nameSchema,
  commit: z.string().regex(commitPattern),
  digest: hashSchema,
});
const itemSchema = z
  .strictObject({
    name: nameSchema,
    present: z.boolean(),
    pin: pinSchema.optional(),
    // Only destinations can use these files. A sender must supply a complete pin.
    missingCommit: pinSchema
      .omit({ commit: true })
      .extend({ requiredCommit: pinSchema.shape.commit.optional() })
      .optional(),
    problem: z
      .enum([
        "Untracked",
        "No commit",
        "Missing files",
        "Unsupported source",
        "Local edits",
        "Unsafe or divergent copies",
      ])
      .optional(),
  })
  .refine((x) => [x.pin, x.problem, x.missingCommit].filter(Boolean).length === 1);
export const manifestSchema = z.strictObject({
  token: hashSchema,
  agents: z.array(agentId).min(1).max(100),
  skills: z
    .array(itemSchema)
    .max(2000)
    .refine((items) => unique(items.map((i) => i.name)).length === items.length),
  omitted: z.number().int().nonnegative(),
});
export type Manifest = z.infer<typeof manifestSchema>;
export type Entry = Manifest["skills"][number];
export type Pin = z.infer<typeof pinSchema>;

async function summarize(
  inv: Inventory,
  skill: Skill,
  agents: string[],
): Promise<{ entry: Entry; stamp?: string }> {
  const { name } = skill;
  const blocked = (problem: Entry["problem"]) => ({ entry: { name, present: false, problem } });
  if (skill.status === "untracked") return blocked("Untracked");
  if (skill.status === "missing") return blocked("Missing files");
  const original = skill.renamedFrom ?? name;
  if (
    skill.lock?.sourceType !== "github" ||
    !skill.source ||
    !slugPattern.test(skill.source) ||
    !namePattern.test(original)
  )
    return blocked("Unsupported source");
  const { commit, ref } = skill.lock;
  if (!canRepair(skill) && (!commit || !commitPattern.test(commit))) return blocked("No commit");
  try {
    const state = await inspect(inv, name, skill);
    if (!state.digest) return blocked("Missing files");
    const known = await previousDigest(inv, skill);
    if (known && known !== state.digest) return blocked("Local edits");
    const content = { repo: skill.source, original, digest: state.digest };
    return {
      stamp: state.stamp,
      entry: {
        name,
        present: effectivePaths(inv, name, agents).every((p) => state.paths.includes(p)),
        ...(commit
          ? { pin: { ...content, commit } }
          : {
              missingCommit: {
                ...content,
                requiredCommit: ref && commitPattern.test(ref) ? ref : undefined,
              },
            }),
      },
    };
  } catch {
    return blocked("Unsafe or divergent copies");
  }
}

export async function snapshot(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const inv = await inventory("global");
  writable(inv);
  const agents = configuredAgents(inv, (await settings()).agents);
  // Completion order must never affect the token or expose paths and lock contents.
  const items = await mapConcurrent(
    inv.skills.filter((skill) => namePattern.test(skill.name)),
    (skill) => {
      signal?.throwIfAborted();
      return summarize(inv, skill, agents);
    },
  );
  signal?.throwIfAborted();
  const manifest = manifestSchema.parse({
    token: fingerprint([inv.generation, agents, items]),
    agents,
    skills: items.map((i) => i.entry),
    omitted: inv.skills.length - items.length,
  });
  return { inv, manifest };
}

export type Row = {
  name: string;
  from?: Entry;
  to?: Entry;
  action: "install" | "change" | "repair" | "match" | "skip" | "keep" | "conflict";
  reason: string;
};

export const selectable = (r: Row) =>
  r.action === "install" || r.action === "change" || r.action === "repair";
export function compare(from: Manifest, to: Manifest): Row[] {
  const source = new Map(from.skills.map((i) => [i.name, i]));
  const dest = new Map(to.skills.map((i) => [i.name, i]));
  const all = unique([...source.keys(), ...dest.keys()]).toSorted();
  return all.map((name): Row => {
    const a = source.get(name),
      b = dest.get(name),
      base = { name, from: a, to: b };
    if (!a)
      return {
        ...base,
        action: "keep",
        reason: "Only on the destination. Nothing will be deleted.",
      };
    if (!a.pin)
      return {
        ...base,
        action: "skip",
        reason: a.missingCommit
          ? "Source has no commit. Repair it first with m in Installed."
          : "Source · " + a.problem,
      };
    if (!b)
      return {
        ...base,
        action: "install",
        reason: "Install the verified revision for " + to.agents.join(", "),
      };
    const destination = b.pin ?? b.missingCommit;
    if (!destination) return { ...base, action: "conflict", reason: "Destination · " + b.problem };
    if (
      a.pin.repo.toLowerCase() !== destination.repo.toLowerCase() ||
      a.pin.original !== destination.original
    )
      return { ...base, action: "conflict", reason: "Different sources use this name" };
    if (!b.pin) {
      if (b.missingCommit?.requiredCommit && b.missingCommit.requiredCommit !== a.pin.commit)
        return {
          ...base,
          action: "conflict",
          reason: "The destination is pinned to a different commit.",
        };
      if (destination.digest !== a.pin.digest)
        return {
          ...base,
          action: "conflict",
          reason: "Destination has no commit and its files differ. Check for local edits.",
        };
      return {
        ...base,
        action: "repair",
        reason: "Record the missing commit. Files, links and update settings stay in place.",
      };
    }
    if (a.pin.commit !== b.pin.commit)
      return {
        ...base,
        action: "change",
        reason: "Replace only after verifying the existing copy",
      };
    if (a.pin.digest !== b.pin.digest)
      return {
        ...base,
        action: "conflict",
        reason: "Content differs at the same revision. Check for local edits.",
      };
    if (!b.present)
      return { ...base, action: "repair", reason: "Restore missing agent placements" };
    return {
      ...base,
      action: "match",
      reason: "Already at the requested revision with matching files",
    };
  });
}

export function selectedRows(from: Manifest, to: Manifest, selected: string[]) {
  const wanted = new Set(names.parse(selected));
  const rows = compare(from, to).filter((r) => wanted.has(r.name));
  check(
    rows.length === selected.length && rows.every(selectable),
    "Selection changed or contains blocked skills. Compare again.",
  );
  return rows;
}
