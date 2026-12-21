import { check } from "../common.ts";
import type { SkillRevision } from "../skills/manage.ts";
import type { Peer } from "../config.ts";
import { SshConnection } from "../peer/ssh.ts";
import { compare, selectedRows, snapshot, type Manifest } from "./inventory.ts";
import { Destination, type SyncReview } from "./plan.ts";

export type Direction = "push" | "pull";

export class SyncSession {
  private local: Destination;
  private remote: SshConnection;
  private second?: SshConnection;
  readonly here: Manifest;
  readonly there: Manifest;
  private review?: SyncReview;
  private removal?: { id: string; expires: number; name: string };
  private proposed: string[] = [];
  private constructor(remote: SshConnection, here: Manifest, there: Manifest, signal: AbortSignal) {
    this.remote = remote;
    this.here = here;
    this.there = there;
    this.local = new Destination(signal);
  }

  static async connect(peer: Peer, signal: AbortSignal, other?: Peer) {
    const remote = new SshConnection(peer, signal);
    let second: SshConnection | undefined;
    try {
      await remote.handshake();
      if (other) {
        second = new SshConnection(other, signal);
        await second.handshake();
      }
      const [local, there] = await Promise.all([
        second ? second.call({ type: "inventory" }) : snapshot().then((value) => value.manifest),
        remote.call({ type: "inventory" }),
      ]);
      signal.throwIfAborted();
      const session = new SyncSession(remote, local, there, signal);
      session.second = second;
      return session;
    } catch (e) {
      second?.close();
      remote.close();
      throw e;
    }
  }

  direction: Direction = "push";
  private get receiver() {
    return this.direction === "push" ? this.remote : this.second;
  }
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
    check(!this.removal && !this.review, "Cancel the current preview before continuing.");
    selectedRows(this.from, this.to, selected);
    const wanted = new Set(selected);
    const stop = () => {
      this.second?.close();
      this.remote.close();
    };
    signal?.throwIfAborted();
    signal?.addEventListener("abort", stop, { once: true });
    let result: SyncReview;
    try {
      result = this.receiver
        ? await this.receiver.call({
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

  async prepareRemoval(skill: SkillRevision) {
    const { name } = skill;
    check(
      !this.second && !this.removal && !this.review && this.direction === "push",
      "Invalid removal session",
    );
    check(
      !this.here.skills.some((item) => item.name.toLowerCase() === name.toLowerCase()),
      "Skill reinstalled locally.",
    );
    const entry = this.there.skills.find((item) => item.name === name);
    check(entry, "Already absent");
    const pin = entry.pin;
    check(pin, entry.problem ?? "No recorded commit");
    check(pin.repo === skill.repo && pin.original === skill.original, "Different source");
    check(pin.commit === skill.commit, "Different revision");
    check(pin.digest === skill.digest, "Files differ. Check for local edits.");
    const preview = await this.remote.call({ type: "planRemoval", token: this.there.token, name });
    check(preview.name === name, "Peer returned a different skill");
    this.removal = preview;
    return preview;
  }

  async apply() {
    if (this.removal) {
      const { id, name, expires } = this.removal;
      this.removal = undefined;
      check(
        this.direction === "push" && (await snapshot()).manifest.token === this.here.token,
        "Local state changed. Removal cancelled.",
      );
      check(expires > Date.now(), "Removal preview expired.");
      await this.remote.call({ type: "applyRemoval", id, name });
      return [{ name, ok: true, detail: "Removed · recovery copy saved" }];
    }
    const { review, proposed } = this;
    check(
      review && proposed.length && review.expires > Date.now(),
      "The preview is empty or expired. Compare again.",
    );
    const source =
      this.direction === "pull"
        ? await this.remote.call({ type: "inventory" })
        : this.second
          ? await this.second.call({ type: "inventory" })
          : (await snapshot()).manifest;
    check(source.token === this.from.token, "Source changed after review. Compare again.");
    const results = this.receiver
      ? await this.receiver.call({ type: "apply", id: review.id, selected: proposed })
      : await this.local.apply(review.id, proposed);
    check(
      results.length === proposed.length &&
        proposed.every((n) => results.some((r) => r.name === n)),
      "Incomplete result. Compare again.",
    );
    return results;
  }

  async cancel() {
    const old = this.review ?? this.removal;
    this.removal = undefined;
    this.review = undefined;
    this.proposed = [];
    if (old && this.receiver) await this.receiver.call({ type: "cancel" });
    await this.local.cancel();
  }

  async close() {
    this.remote.close();
    this.second?.close();
    await this.local.cancel();
  }
}
