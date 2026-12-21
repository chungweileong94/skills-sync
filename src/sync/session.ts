import { check } from "../common.ts";
import type { Peer } from "../config.ts";
import { SshConnection } from "../peer/ssh.ts";
import { compare, selectedRows, snapshot, type Manifest } from "./inventory.ts";
import { Destination, type SyncReview } from "./plan.ts";

export type Direction = "push" | "pull";

export class SyncSession {
  private local: Destination;
  private remote: SshConnection;
  readonly here: Manifest;
  readonly there: Manifest;
  private review?: SyncReview;
  private proposed: string[] = [];
  private constructor(remote: SshConnection, here: Manifest, there: Manifest, signal: AbortSignal) {
    this.remote = remote;
    this.here = here;
    this.there = there;
    this.local = new Destination(signal);
  }

  static async connect(peer: Peer, signal: AbortSignal) {
    const remote = new SshConnection(peer, signal);
    try {
      await remote.handshake();
      const [local, there] = await Promise.all([snapshot(), remote.call({ type: "inventory" })]);
      signal.throwIfAborted();
      return new SyncSession(remote, local.manifest, there, signal);
    } catch (e) {
      remote.close();
      throw e;
    }
  }

  direction: Direction = "push";
  get from() {
    return this.direction === "push" ? this.here : this.there;
  }
  get to() {
    return this.direction === "push" ? this.there : this.here;
  }
  get rows() {
    return compare(this.from, this.to);
  }

  async prepare(selected: string[], signal?: AbortSignal) {
    check(!this.review, "Cancel the current preview before continuing.");
    selectedRows(this.from, this.to, selected);
    const wanted = new Set(selected);
    const stop = () => this.remote.close();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", stop, { once: true });
    let result: SyncReview;
    try {
      result =
        this.direction === "push"
          ? await this.remote.call({
              type: "plan",
              // Keep the full snapshot locally for the apply-time stale check.
              from: {
                ...this.from,
                skills: this.from.skills.filter((entry) => wanted.has(entry.name)),
                omitted: 0,
              },
              token: this.to.token,
              selected,
            })
          : await this.local.prepare(this.from, this.to.token, selected, signal);
      signal?.throwIfAborted();
    } finally {
      signal?.removeEventListener("abort", stop);
    }
    check(
      result.rows.length === selected.length &&
        selected.every((n) => result.rows.some((r) => r.name === n)),
      "Peer returned a different selection",
    );
    this.proposed = result.rows.filter((r) => !r.problem).map((r) => r.name);
    this.review = result;
    return result;
  }

  async apply() {
    const { review, proposed } = this;
    check(
      review && proposed.length && review.expires > Date.now(),
      "The preview is empty or expired. Compare again.",
    );
    const source =
      this.direction === "push"
        ? (await snapshot()).manifest
        : await this.remote.call({ type: "inventory" });
    check(source.token === this.from.token, "Source changed after review. Compare again.");
    const results =
      this.direction === "push"
        ? await this.remote.call({ type: "apply", id: review.id, selected: proposed })
        : await this.local.apply(review.id, proposed);
    check(
      results.length === proposed.length &&
        proposed.every((n) => results.some((r) => r.name === n)),
      "Incomplete result. Compare again.",
    );
    return results;
  }

  async cancel() {
    const old = this.review;
    this.review = undefined;
    this.proposed = [];
    if (old && this.direction === "push") await this.remote.call({ type: "cancel" });
    await this.local.cancel();
  }

  async close() {
    this.remote.close();
    await this.local.cancel();
  }
}
