import { PeerBatch, batchRequest, batchPreview } from "./batch.ts";
import { execFileSync } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { version } from "skills";
import { z } from "zod";
import { check, message, parseJson } from "../common.ts";
import { hashSchema, manifestSchema, nameSchema, names, snapshot } from "../sync/inventory.ts";
import { Destination, resultsSchema, reviewSchema } from "../sync/plan.ts";

import { RemovalPlan, removalSchema } from "../sync/removal.ts";

export const protocol = 2;
export const helloSchema = z.strictObject({
  protocol: z.literal(protocol),
  engine: z.string().max(64),
  node: z.string().max(64),
  git: z.string().max(200),
});
export function hello() {
  const git = execFileSync("git", ["--version"], {
    encoding: "utf8",
    timeout: 5000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  return { protocol, engine: version, node: process.versions.node, git } as const;
}
export const responses = {
  previewBatch: batchPreview,
  applyBatch: z.literal(true),
  hello: helloSchema,
  inventory: manifestSchema,
  plan: reviewSchema,
  planRemoval: removalSchema,
  applyRemoval: z.literal(true),
  apply: resultsSchema,
  cancel: z.literal(true),
};
export const requestSchema = z.discriminatedUnion("type", [
  batchRequest,
  z.strictObject({ type: z.literal("applyBatch"), id: z.uuid(), selected: names }),
  z.strictObject({
    type: z.literal("hello"),
    protocol: z.literal(protocol),
    engine: z.literal(version),
  }),
  z.strictObject({ type: z.literal("inventory") }),
  z.strictObject({
    type: z.literal("plan"),
    from: manifestSchema,
    token: hashSchema,
    selected: names,
  }),
  z.strictObject({ type: z.literal("planRemoval"), token: hashSchema, name: nameSchema }),
  z.strictObject({ type: z.literal("applyRemoval"), id: z.uuid(), name: nameSchema }),
  z.strictObject({ type: z.literal("apply"), id: z.uuid(), selected: names }),
  z.strictObject({ type: z.literal("cancel") }),
]);
export type Request = z.infer<typeof requestSchema>;
export type Response<T extends Request["type"]> = z.infer<(typeof responses)[T]>;
export const envelope = z.union([
  z.strictObject({ data: z.unknown() }),
  z.strictObject({ error: z.string().max(240) }),
]);
export const maxFrame = 2 * 1024 * 1024;

export function encode(value: unknown) {
  const line = JSON.stringify(value);
  check(Buffer.byteLength(line) <= maxFrame, "Peer message is too large");
  return line + "\n";
}

export async function* frames(stream: Readable) {
  let parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    while (start < buffer.length) {
      const end = buffer.indexOf(10, start);
      const part = buffer.subarray(start, end === -1 ? undefined : end);
      size += part.length;
      check(size <= maxFrame, "Peer message is too large");
      parts.push(part);
      if (end === -1) break;
      const raw = Buffer.concat(parts, size).toString("utf8");
      parts = [];
      size = 0;
      start = end + 1;
      yield parseJson(raw, "SSH response. Check for shell startup output.");
    }
  }
  check(size === 0, "Incomplete message. Reconnect and compare again.");
}

export class Service {
  private batch = new PeerBatch();
  private ready = false;
  private removal = new RemovalPlan();
  private signal?: AbortSignal;
  private destination: Destination;
  constructor(signal?: AbortSignal) {
    this.signal = signal;
    this.destination = new Destination(signal);
  }
  async handle(req: Request) {
    if (req.type === "hello") {
      check(!this.ready, "Session already started");
      const info = hello();
      this.ready = true;
      return info;
    }
    check(this.ready, "Handshake required");
    switch (req.type) {
      case "previewBatch":
        return this.batch.prepare(req, this.signal);
      case "applyBatch":
        return this.batch.apply(req.id, req.selected);
      case "inventory":
        return (await snapshot(this.signal)).manifest;
      case "planRemoval":
        await this.destination.cancel();
        return this.removal.prepare(req.name, req.token, this.signal);
      case "applyRemoval":
        return this.removal.apply(req.id, req.name, this.signal);
      case "plan":
        await this.removal.cancel();
        return this.destination.prepare(req.from, req.token, req.selected);
      case "apply":
        return this.destination.apply(req.id, req.selected);
      case "cancel":
        await this.close();
        return true;
    }
  }
  async close() {
    await this.batch.cancel();
    await this.removal.cancel();
    await this.destination.cancel();
  }
}

function publicError(e: unknown) {
  const detail = message(e);
  if (/changed|expired|unverified selection/i.test(detail))
    return "The preview expired or state changed. Compare again.";
  if (/lock|writes paused/i.test(detail))
    return "Check the lockfile and writer status on the destination.";
  if (/agent|settings/i.test(detail)) return "Check the peer agent settings and configuration.";
  if (/git/i.test(detail)) return "Check Git availability on the peer.";
  return "Peer request rejected. Run skills-sync doctor and verify your configuration.";
}

export async function serve(input: Readable, output: Writable, signal?: AbortSignal) {
  const service = new Service(signal);
  try {
    for await (const frame of frames(input)) {
      if (signal?.aborted) break;
      const parsed = requestSchema.safeParse(frame);
      if (!parsed.success) {
        output.write(
          encode({
            error:
              "Invalid request or incompatible protocol. Install the same release on both machines.",
          }),
        );
        break;
      }
      try {
        const data = await service.handle(parsed.data);
        output.write(encode({ data }));
      } catch (e) {
        output.write(encode({ error: publicError(e) }));
      }
    }
  } finally {
    await service.close();
  }
}
