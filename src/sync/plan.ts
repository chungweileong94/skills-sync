import { randomUUID } from "node:crypto";
import { z } from "zod";
import { check, mapConcurrent, message } from "../common.ts";
import { inspect, type Footprint } from "../skills/content.ts";
import {
  effectivePaths,
  findSkill,
  requireSkill,
  inventory,
  writable,
  installationMode,
  otherReaders,
} from "../skills/inventory.ts";
import { inspectRepair } from "../skills/manage.ts";
import { matchingCommit, saveCommit } from "../skills/repair.ts";
import { recoverable, serialize } from "../skills/recovery.ts";
import {
  installPrepared,
  Sources,
  stage,
  verifyOriginal,
  type PreparedInstall,
} from "../skills/sources.ts";
import { agentId } from "../config.ts";
import { nameSchema, names, selectedRows, snapshot, type Manifest } from "./inventory.ts";

export const reviewSchema = z.strictObject({
  id: z.uuid(),
  expires: z.number().int(),
  mode: z.enum(["copy", "symlink"]),
  rows: z
    .array(
      z.strictObject({
        name: nameSchema,
        problem: z.string().min(1).max(240).optional(),
        readers: z.array(agentId).max(100).optional(),
      }),
    )
    .max(500),
});
export type SyncReview = z.infer<typeof reviewSchema>;
export const resultsSchema = z
  .array(z.strictObject({ name: nameSchema, ok: z.boolean(), detail: z.string().max(240) }))
  .max(500);
export type Results = z.infer<typeof resultsSchema>;
type Step = { before: Footprint } & (
  | { kind: "install"; op: PreparedInstall; commit: string }
  | { kind: "commit"; commit: string; digest: string }
);

function reason(e: unknown) {
  // Errors crossing the wire are deliberately generic. Vercel diagnostics may contain private paths.
  const detail = message(e);
  if (/Installed files differ/.test(detail))
    return "The matching files differ from the GitHub revision. Check both copies for edits.";
  if (/Local edit|Local change/i.test(detail))
    return "Local edits. Review them on the destination.";
  if (/agent|excluded|restriction/i.test(detail))
    return "Check agent settings and exclusions on the destination.";
  if (/unmanaged|unexpected target|unsafe parent|overlap|copies differ|links/i.test(detail))
    return "Conflicting paths or divergent copies. Inspect the destination.";
  if (/verified contents|previous contents/.test(detail))
    return "Could not verify existing files. Keep the original copy.";
  return "Could not resolve the exact revision. Check Git access, source and commit.";
}

export class Destination {
  private current?: {
    review: SyncReview;
    token: string;
    steps: Map<string, Step>;
    pool: Sources;
    timer: NodeJS.Timeout;
  };
  private signal?: AbortSignal;
  constructor(signal?: AbortSignal) {
    this.signal = signal;
  }

  async cancel() {
    if (!this.current) return;
    const { timer, pool } = this.current;
    this.current = undefined;
    clearTimeout(timer);
    await pool.dispose();
  }

  async prepare(
    from: Manifest,
    token: string,
    selected: string[],
    cancellation?: AbortSignal,
  ): Promise<SyncReview> {
    const signal =
      this.signal && cancellation
        ? AbortSignal.any([this.signal, cancellation])
        : (cancellation ?? this.signal);
    signal?.throwIfAborted();
    await this.cancel();
    const { inv, manifest } = await snapshot(signal);
    check(manifest.token === token, "Destination changed. Compare again.");
    const rows = selectedRows(from, manifest, selected);
    const pool = new Sources(inv, signal);
    const steps = new Map<string, Step>();
    try {
      const output = await mapConcurrent(
        rows,
        async (row) => {
          signal?.throwIfAborted();
          const { name } = row;
          check(row.from?.pin, "Missing source revision.");
          const { repo, original, commit, digest } = row.from.pin;
          const agents = manifest.agents;
          const targets = effectivePaths(inv, name, agents);
          const old = findSkill(inv, name);
          try {
            if (row.to?.missingCommit) {
              const skill = requireSkill(inv, name);
              const { before } = await inspectRepair(inv, skill);
              check(before.digest === digest, "Local edits");
              await matchingCommit(inv, skill, digest, commit, signal, pool);
              steps.set(name, { kind: "commit", commit, digest, before });
              return { name };
            }
            const before = await inspect(inv, name, old, targets);
            if (old) {
              check(
                before.copies.every((p) => targets.includes(p)),
                "Agent preferences omit existing copies",
              );
              await verifyOriginal(inv, old, before, pool);
            }
            const source = await pool.pinned(repo, commit);
            const op = { name, original, agents, digest, source };
            if ((await stage(inv, source, op)) !== digest)
              return {
                name,
                problem: "Sender files differ from the pinned source. Review local edits.",
              };
            const readers = otherReaders(inv, agents, old);
            steps.set(name, { kind: "install", op, before, commit });
            return { name, ...(readers.length ? { readers } : {}) };
          } catch (e) {
            signal?.throwIfAborted();
            return { name, problem: reason(e) };
          }
        },
        (row) => row.from?.pin?.repo,
      );
      // Only successful installs need their checkout while the user reviews the plan.
      await pool.dispose(
        new Set(
          [...steps.values()].flatMap((step) => (step.kind === "install" ? [step.op.source] : [])),
        ),
      );
      signal?.throwIfAborted();
      const lifetime = 5 * 60_000;
      const review = {
        id: randomUUID(),
        expires: Date.now() + lifetime,
        mode: installationMode(inv, manifest.agents),
        rows: output,
      };
      const timer = setTimeout(() => void this.cancel(), lifetime);
      timer.unref();
      this.current = { review, token, steps, pool, timer };
      return review;
    } catch (e) {
      await pool.dispose();
      throw e;
    }
  }

  async apply(id: string, selected: string[]): Promise<Results> {
    const pending = this.current;
    check(
      pending && pending.review.id === id && pending.review.expires > Date.now(),
      "Preview expired. Compare again.",
    );
    check(
      names.parse(selected).every((n) => pending.steps.has(n)),
      "Invalid or unverified selection",
    );
    this.current = undefined;
    clearTimeout(pending.timer);
    try {
      return await serialize(async () => {
        const { manifest, inv } = await snapshot(this.signal);
        check(manifest.token === pending.token, "Destination changed after review. Compare again.");
        const results: Results = [];
        let current = inv;
        for (const name of selected) {
          this.signal?.throwIfAborted();
          const step = pending.steps.get(name);
          check(step, "Missing sync step.");
          try {
            const now = await inventory("global");
            writable(now);
            check(now.generation === current.generation, "Destination changed");
            if (step.kind === "commit") {
              const skill = requireSkill(now, name);
              const { before } = await inspectRepair(now, skill);
              check(before.stamp === step.before.stamp, "Files changed");
              current = await recoverable(now, "Repair missing commit · " + name, [before], () =>
                saveCommit(now, skill, step.commit, step.digest),
              );
              results.push({
                name,
                ok: true,
                detail: "Recorded missing commit · " + step.commit.slice(0, 10),
              });
              continue;
            }
            const state = await inspect(
              now,
              name,
              findSkill(now, name),
              effectivePaths(now, name, step.op.agents),
            );
            check(state.stamp === step.before.stamp, "Files changed");
            current = await recoverable(now, "Sync " + name, [state], () =>
              installPrepared(now, step.op),
            );
            results.push({
              name,
              ok: true,
              detail: "Verified · " + step.commit.slice(0, 10),
            });
          } catch {
            results.push({
              name,
              ok: false,
              detail: "Write or verification failed. Check destination recovery and compare again.",
            });
            for (const remaining of selected.slice(results.length))
              results.push({ name: remaining, ok: false, detail: "Not attempted. Compare again." });
            break;
          }
        }
        return results;
      });
    } finally {
      await pending.pool.dispose();
    }
  }
}
