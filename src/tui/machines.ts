import { hostname } from "node:os";
import { check } from "../common.ts";
import { labelSchema, settings, saveSettings, type Peer, type Settings } from "../config.ts";
import { SshConnection } from "../peer/ssh.ts";
import type { Manifest } from "../sync/inventory.ts";
import type { Operation } from "../peer/batch.ts";
import { Back, type Terminal } from "./terminal.ts";

export const display = (p: Peer) => (p.label ? p.label + " · " + p.host : p.host);
export async function label(ui: Terminal, config: Settings, host: string, initial?: string) {
  const answer = await ui.ask({
    kind: "prompt",
    title: "Machine label · " + (host || hostname()),
    initial,
    note: "Optional · Leave blank to use the hostname",
    hint: "Enter save   Ctrl+U clear   Esc cancel",
  });
  if (answer.key === "esc") throw new Back();
  const value = answer.text ? labelSchema.parse(answer.text) : undefined;
  const used = config.peers.filter((p) => p.host !== host).map((p) => p.label ?? p.host);
  if (host) used.push(config.localLabel ?? "This Mac");
  check(
    !used.some((other) => other.toLowerCase() === (value ?? (host || "This Mac")).toLowerCase()),
    "Choose a unique machine label.",
  );
  return value;
}
export async function manageMachine(ui: Terminal, host: string) {
  const config = await settings();
  const peer = config.peers.find((p) => p.host === host);
  check(!host || peer, "Machine no longer saved");
  const answer = await ui.ask({
    kind: "menu",
    title: "Manage · " + (peer ? display(peer) : (config.localLabel ?? hostname())),
    items: [
      { id: "label", label: "Edit label" },
      ...(peer ? [{ id: "remove", label: "Remove machine…" }] : []),
    ],
    hint: "Enter choose   Esc back",
  });
  if (answer.key === "esc") return false;
  if (answer.id === "remove" && peer) {
    const confirmation = await ui.ask({
      kind: "text",
      title: "Remove machine?",
      lines: [
        display(peer),
        "Only the saved connection and label will be forgotten.",
        "Installed skills and SSH settings stay intact.",
      ],
      hint: "y remove machine   Esc cancel",
      actions: "y",
    });
    if (confirmation.key !== "y") return false;
    config.peers = config.peers.filter((p) => p.host !== host);
  } else if (peer) peer.label = await label(ui, config, host, peer.label);
  else config.localLabel = await label(ui, config, "", config.localLabel);
  await saveSettings(config);
  return answer.id === "remove";
}

type Cached = {
  controller: AbortController;
  result: Promise<Manifest>;
  installed?: Set<string>;
  expires: number;
  launcher: boolean;
};
// Warm only the read-only manifest. Sync and changes always get a new,
// independently verified session. No idle SSH children survive a read.
export class Inventories {
  private cache = new Map<string, Cached>();
  private waiting: Peer[] = [];
  private running = 0;
  private notify: () => void;
  constructor(notify: () => void) {
    this.notify = notify;
  }
  warm(peers: Peer[]) {
    this.waiting = peers.filter((p) => !this.cache.has(p.host));
    this.pump();
  }
  private pump() {
    while (this.running < 3 && this.waiting.length) {
      const peer = this.waiting.shift();
      if (!peer) break;
      if (this.cache.has(peer.host)) continue;
      this.running++;
      void this.load(peer)
        .result.catch(() => {})
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
  private load(peer: Peer) {
    const controller = new AbortController();
    const result = (async () => {
      const connection = new SshConnection(peer, controller.signal);
      try {
        return await connection.initialInventory();
      } finally {
        connection.close();
      }
    })();
    const entry: Cached = { controller, result, expires: Infinity, launcher: peer.launcher };
    this.cache.set(peer.host, entry);
    void result.then(
      (manifest) => {
        if (this.cache.get(peer.host) !== entry) return;
        entry.installed = new Set(
          manifest.skills.filter((s) => s.problem !== "Missing files").map((s) => s.name),
        );
        entry.expires = Date.now() + 30000;
        this.notify();
      },
      () => {
        if (this.cache.get(peer.host) === entry) this.cache.delete(peer.host);
      },
    );
    return entry;
  }
  missing(name: string, active: string) {
    const absent: string[] = [];
    for (const [host, c] of this.cache)
      if (host !== active && c.installed && !c.installed.has(name)) absent.push(host);
    return absent;
  }
  async get(peer: Peer, signal: AbortSignal) {
    let entry = this.cache.get(peer.host);
    if (!entry || entry.expires < Date.now() || entry.launcher !== peer.launcher) {
      this.drop(peer.host);
      entry = this.load(peer);
    }
    const cancel = () => this.drop(peer.host);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await entry.result;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
  drop(host: string) {
    this.waiting = this.waiting.filter((p) => p.host !== host);
    this.cache.get(host)?.controller.abort();
    this.cache.delete(host);
  }
  close() {
    this.waiting = [];
    for (const host of this.cache.keys()) this.drop(host);
  }
}

export type Remote = { peer: Peer; manifest: Manifest };
export async function remoteBatch(ui: Terminal, { peer, manifest }: Remote, operation: Operation) {
  const requested =
    operation.action === "install" ? operation.sources.map((s) => s.name) : operation.selected;
  check(requested.length, "No skills selected.");
  const connection = new SshConnection(peer);
  try {
    const preview = await ui.busy("Checking " + display(peer), async (signal) => {
      signal.addEventListener("abort", () => connection.close(), { once: true });
      await connection.handshake();
      return connection.call({ type: "previewBatch", operation, token: manifest.token });
    });
    check(
      preview.ready.length === preview.placements.length &&
        preview.ready.every(
          (name, i) => requested.includes(name) && preview.placements[i]?.name === name,
        ),
      "Unexpected remote selection",
    );
    const answer = await ui.ask({
      kind: "text",
      title: "Review " + operation.action + " · " + preview.ready.length,
      lines: [
        display(peer) + " · Global",
        operation.action === "install"
          ? "Agents · " + operation.agents.join(", ")
          : "All installed placements · recovery copy saved",
        ...requested.flatMap((name) => {
          const entry = manifest.skills.find((s) => s.name === name);
          const source =
            operation.action === "install"
              ? operation.sources.find((s) => s.name === name)
              : entry?.pin;
          const placement = preview.placements.find((p) => p.name === name);
          return [
            (preview.ready.includes(name) ? operation.action : "Skipped") +
              " · " +
              name +
              (source ? " · " + source.repo + "@" + source.commit : ""),
            ...(placement && operation.action === "remove" && entry?.problem === "Untracked"
              ? ["Untracked · These files may be your only copy."]
              : []),
            ...(placement
              ? [
                  "Agents · " + placement.agents.join(", ") + " · " + placement.mode,
                  ...(placement.readers.length
                    ? ["Other readers · " + placement.readers.join(", ")]
                    : []),
                ]
              : []),
          ];
        }),
      ],
      hint: "y confirm   Esc cancel",
      actions: "y",
    });
    if (answer.key !== "y") return;
    await ui.busy(
      "Applying on " + display(peer),
      () => connection.call({ type: "applyBatch", id: preview.id, selected: preview.ready }),
      false,
    );
    await ui.notice("Verified · " + display(peer), preview.ready, "green");
  } finally {
    connection.close();
  }
}
