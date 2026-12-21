import { randomUUID } from "node:crypto";
import { z } from "zod";
import { check } from "../common.ts";
import { agentId } from "../config.ts";
import { checkIncluded, requireSkill } from "../skills/inventory.ts";
import { prepareChange, type Review } from "../skills/manage.ts";
import { nameSchema, snapshot } from "./inventory.ts";

export const removalSchema = z.strictObject({
  id: z.uuid(),
  name: nameSchema,
  expires: z.number().int(),
  agents: z.array(agentId).min(1).max(100),
});
type Removal = z.infer<typeof removalSchema>;

// Only this SSH session can consume the preview. Paths and lock contents stay local.
export class RemovalPlan {
  private pending?: { preview: Removal; review: Review; token: string };
  async cancel() {
    const previous = this.pending;
    this.pending = undefined;
    await previous?.review.dispose();
  }
  async prepare(name: string, token: string, signal?: AbortSignal) {
    await this.cancel();
    const { inv, manifest } = await snapshot(signal);
    check(manifest.token === token, "Destination changed");
    const pin = manifest.skills.find((entry) => entry.name === name)?.pin;
    check(pin, "No verified revision");
    const skill = requireSkill(inv, name);
    checkIncluded(inv, name, pin.original);
    const review = await prepareChange(inv, skill, "remove", signal);
    try {
      signal?.throwIfAborted();
      check(review.removal?.digest === pin.digest, "Files changed");
      const preview = removalSchema.parse({
        id: randomUUID(),
        expires: Date.now() + 300_000,
        name,
        agents: review.removal.agents,
      });
      this.pending = { preview, review, token };
      return preview;
    } catch (error) {
      await review.dispose();
      throw error;
    }
  }
  async apply(id: string, name: string, signal?: AbortSignal) {
    const plan = this.pending;
    check(plan && plan.preview.id === id && plan.preview.name === name, "Unverified selection");
    this.pending = undefined;
    try {
      check((await snapshot(signal)).manifest.token === plan.token, "Destination changed");
      signal?.throwIfAborted();
      check(plan.preview.expires > Date.now(), "Removal expired");
      await plan.review.apply();
      return true;
    } finally {
      await plan.review.dispose();
    }
  }
}
