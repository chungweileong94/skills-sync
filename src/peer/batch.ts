import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SkillSource } from "skills";
import { check, commitPattern, slugPattern } from "../common.ts";
import { agentId } from "../config.ts";
import { snapshot, hashSchema, names, nameSchema } from "../sync/inventory.ts";
import { checkIncluded, requireSkill } from "../skills/inventory.ts";
import { prepareChange, prepareBatch, prepareAdd, type Review } from "../skills/manage.ts";
import { githubUrl, openSource, type Sources } from "../skills/sources.ts";

export const addition = z.strictObject({
  name: nameSchema,
  repo: z.string().regex(slugPattern),
  commit: z.string().regex(commitPattern),
});
export const batchRequest = z.strictObject({
  type: z.literal("previewBatch"),
  token: hashSchema,
  operation: z.discriminatedUnion("action", [
    z.strictObject({ action: z.enum(["update", "remove"]), selected: names }),
    z.strictObject({
      action: z.literal("install"),
      sources: z.array(addition).min(1).max(100),
      agents: z.array(agentId).min(1).max(100),
    }),
  ]),
});
export type Operation = z.infer<typeof batchRequest>["operation"];
export const batchPreview = z.strictObject({
  id: z.uuid(),
  ready: names,
  placements: z
    .array(
      z.strictObject({
        name: nameSchema,
        agents: z.array(agentId).min(1).max(100),
        readers: z.array(agentId).max(100),
        mode: z.enum(["existing", "copy", "symlink"]),
      }),
    )
    .max(500),
  expires: z.number(),
});

// Never accept arbitrary URLs, paths or CLI arguments from the other end.
// Only the server holds staged sources and filesystem review data.
export class PeerBatch {
  private pending?: {
    id: string;
    expires: number;
    review: Review;
    ready: string[];
    token: string;
    signal?: AbortSignal;
  };
  private sources = new Map<string, Promise<SkillSource>>();
  async prepare({ token, operation }: z.infer<typeof batchRequest>, signal?: AbortSignal) {
    await this.cancel();
    try {
      const { inv, manifest } = await snapshot(signal);
      check(token === manifest.token, "Inventory changed");
      if (operation.action === "install")
        check(
          operation.agents.every((id) => manifest.agents.includes(id)),
          "Unexpected destination agent",
        );
      else
        check(
          operation.selected.every((name) =>
            manifest.skills.some(
              (skill) => skill.name === name && skill.problem !== "Missing files",
            ),
          ),
          "Inventory changed",
        );
      const jobs =
        operation.action === "install"
          ? operation.sources.map(({ repo, name, commit }) => ({
              name,
              repo,
              prepare: async () => {
                let pending = this.sources.get(repo);
                if (!pending) {
                  pending = openSource(inv, githubUrl(repo), signal);
                  this.sources.set(repo, pending);
                }
                const source = await pending;
                check(source.source.commit === commit, "Source changed");
                return prepareAdd(inv, source, name, operation.agents);
              },
            }))
          : operation.selected.map((name) => ({
              name,
              prepare: (pool: Sources) => {
                const skill = requireSkill(inv, name);
                checkIncluded(inv, name, skill.renamedFrom);
                return prepareChange(inv, skill, operation.action, signal, pool);
              },
            }));
      const { review, ready, placements } = await prepareBatch(inv, jobs, operation.action, signal);
      const id = randomUUID(),
        expires = Date.now() + 300000;
      this.pending = { id, expires, review, ready, token, signal };
      return { id, expires, ready, placements };
    } catch (error) {
      await this.cancel();
      throw error;
    }
  }
  async apply(id: string, selected: string[]) {
    const p = this.pending;
    check(
      p &&
        id === p.id &&
        p.expires > Date.now() &&
        selected.length === p.ready.length &&
        selected.every((v, i) => p.ready[i] === v),
      "Preview changed or expired",
    );
    try {
      check((await snapshot(p.signal)).manifest.token === p.token, "Destination changed");
      p.signal?.throwIfAborted();
      check(p.expires > Date.now(), "Preview expired");
      await p.review.apply();
      return true;
    } finally {
      await this.cancel();
    }
  }
  async cancel() {
    const p = this.pending;
    this.pending = undefined;
    await p?.review.dispose();
    const handles = [...this.sources.values()];
    this.sources.clear();
    await Promise.allSettled(handles.map(async (s) => (await s).dispose()));
  }
}
