import { z } from "zod";
import { check, commitPattern, fingerprint, namePattern, slugPattern, unique } from "../common.ts";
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
  .refine((x) => Boolean(x.pin) !== Boolean(x.problem));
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
  if (!skill.lock.commit || !commitPattern.test(skill.lock.commit)) return blocked("No commit");
  try {
    const state = await inspect(inv, name, skill);
    if (!state.digest) return blocked("Missing files");
    const known = await previousDigest(inv, skill);
    if (known && known !== state.digest) return blocked("Local edits");
    return {
      stamp: state.stamp,
      entry: {
        name,
        present: effectivePaths(inv, name, agents).every((p) => state.paths.includes(p)),
        pin: { repo: skill.source, original, commit: skill.lock.commit, digest: state.digest },
      },
    };
  } catch {
    return blocked("Unsafe or divergent copies");
  }
}

export async function snapshot() {
  const inv = await inventory("global");
  writable(inv);
  const agents = configuredAgents(inv, (await settings()).agents);
  const items = [];
  // Read one bounded tree at a time. Do not serialize paths, lock contents or frontmatter.
  for (const skill of inv.skills)
    if (namePattern.test(skill.name)) items.push(await summarize(inv, skill, agents));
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
  const all = unique([...source.keys(), ...dest.keys()]).sort();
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
    if (!a.pin) return { ...base, action: "skip", reason: "Source · " + a.problem };
    if (!b)
      return {
        ...base,
        action: "install",
        reason: "Install the verified revision for " + to.agents.join(", "),
      };
    if (!b.pin) return { ...base, action: "conflict", reason: "Destination · " + b.problem };
    if (a.pin.repo.toLowerCase() !== b.pin.repo.toLowerCase() || a.pin.original !== b.pin.original)
      return { ...base, action: "conflict", reason: "Different sources use this name" };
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
