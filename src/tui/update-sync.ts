import { display } from "./machines.ts";
import type { Inventory, Skill } from "../skills/inventory.ts";
import { check, message } from "../common.ts";
import { settings, type Peer } from "../config.ts";
import type { SkillRevision } from "../skills/manage.ts";
import { selectable, snapshot } from "../sync/inventory.ts";
import { SyncSession } from "../sync/session.ts";
import type { Terminal } from "./terminal.ts";

type Operation = "push" | "remove";
type Target = { host: string; description: string; session?: SyncSession; expires?: number };

async function preview(
  peer: Peer,
  skill: SkillRevision,
  operation: Operation,
  signal: AbortSignal,
): Promise<Target> {
  const host = display(peer);
  // Bound a stalled checkout well below the five-minute preview lifetime.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 90_000);
  const checking = AbortSignal.any([signal, timeout.signal]);
  let session: SyncSession | undefined;
  let retain = false;
  try {
    session = await SyncSession.connect(peer, checking);
    if (operation === "remove") {
      const removal = await session.prepareRemoval(skill);
      retain = true;
      return {
        host,
        description: "Remove all placements · " + removal.agents.join(", "),
        session,
        expires: removal.expires,
      };
    }
    const row = session.rows.find((item) => item.name === skill.name);
    const pin = row?.from?.pin;
    check(
      row &&
        pin &&
        pin.repo === skill.repo &&
        pin.original === skill.original &&
        pin.commit === skill.commit &&
        pin.digest === skill.digest,
      "Local skill changed since update. Compare again.",
    );
    if (!selectable(row))
      return { host, description: row.action === "match" ? "Already in sync" : row.reason };
    const review = await session.prepare([skill.name], checking);
    const [result] = review.rows;
    check(result, "Missing review result.");
    if (result.problem) return { host, description: result.problem };
    const action =
      row.action === "change"
        ? "Replace " + row.to?.pin?.commit.slice(0, 10)
        : row.action === "install"
          ? "Install"
          : "Restore missing placements";
    const description = row.to?.missingCommit
      ? "Record missing commit only. Files and settings stay unchanged."
      : [
          action + " · " + review.mode + " · " + session.to.agents.join(", "),
          ...(result.readers?.length ? ["Other readers · " + result.readers.join(", ")] : []),
        ].join("\n");
    retain = true;
    return { host, description, session, expires: review.expires };
  } catch (error) {
    return {
      host,
      description: timeout.signal.aborted ? "Verification timed out." : message(error),
    };
  } finally {
    clearTimeout(timer);
    if (!retain) await session?.close();
  }
}

// Keep output in picker order even when peers finish out of order.
async function acrossPeers<T, R>(items: T[], run: (item: T) => Promise<R>) {
  const results: R[] = [];
  const queue = items.entries();
  async function worker() {
    for (const [index, item] of queue) results[index] = await run(item);
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  return results;
}

async function applyTarget({ session, host, description }: Target) {
  if (!session) return { ok: false, line: host + " · Skipped · " + description };
  try {
    const [result] = await session.apply();
    check(result, "Missing sync result. Compare again.");
    return { ok: result.ok, line: host + " · " + (result.ok ? "" : "Failed · ") + result.detail };
  } catch (error) {
    return { ok: false, line: host + " · Failed · " + message(error) };
  }
}

async function syncSelected(
  ui: Terminal,
  peers: Peer[],
  skill: SkillRevision,
  operation: Operation,
) {
  const removing = operation === "remove";
  let targets: Target[] = [];
  let skipped = 0;
  let results;
  try {
    await ui.busy("Checking selected machines", async (signal) => {
      targets = await acrossPeers(peers, (peer) => preview(peer, skill, operation, signal));
    });
    for (const target of targets) {
      if (target.session && target.expires !== undefined && target.expires <= Date.now()) {
        await target.session.close();
        delete target.session;
        target.description = "Review expired. Compare again.";
      }
    }
    const ready = targets.filter((t) => t.session);
    skipped = targets.length - ready.length;
    const answer = await ui.ask({
      kind: "text",
      title: (removing ? "Review removals · " : "Review push · ") + skill.name,
      note: ready.length + " verified · " + skipped + " skipped",
      lines: [
        ...(removing ? ["Remove · " + skill.name] : []),
        skill.repo + "@" + skill.original,
        skill.commit,
        removing
          ? "Each machine will back up this skill before removing all its placements."
          : "Installs and file changes pin this revision. No removals.",
        "",
        ...targets.flatMap((t) =>
          ((t.session ? "" : "Skipped · ") + t.host + " · " + t.description).split("\n"),
        ),
      ],
      tone: "yellow",
      actions: ready.length ? "y" : "",
      hint: ready.length
        ? removing
          ? "y remove verified copies   ↑↓ scroll   Esc cancel"
          : "y apply verified changes   ↑↓ scroll   Esc cancel"
        : "↑↓ scroll   Esc back",
    });
    if (answer.key !== "y") return;

    results = await ui.busy(
      (removing ? "Removing " : "Pushing ") + skill.name,
      () => acrossPeers(targets, applyTarget),
      false,
    );
  } finally {
    for (const target of targets) await target.session?.close();
  }
  const synced = results.filter((r) => r.ok).length;
  await ui.notice(
    (removing ? "Removal results · " : "Sync results · ") + skill.name,
    [
      synced +
        (removing ? " removed · " : " synced · ") +
        skipped +
        " skipped · " +
        (targets.length - skipped - synced) +
        " failed",
      "",
      ...results.map((r) => r.line),
    ],
    synced === targets.length ? "green" : "yellow",
  );
}

export async function offerSync(
  ui: Terminal,
  skill: SkillRevision,
  summary: string,
  operation: Operation = "push",
) {
  const removing = operation === "remove";
  const lines = summary.split("\n");
  const config = await settings().catch(() => undefined);
  if (!config)
    return ui.notice(
      "Result",
      [...lines, "Cannot load saved machines. Check your settings."],
      "yellow",
    );
  const peers = [...new Map(config.peers.map((peer) => [peer.host, peer])).values()];
  if (!peers.length) return ui.notice("Result", lines, "green");
  const result = await ui.ask({
    kind: "text",
    title: "Result",
    lines,
    tone: "green",
    actions: "s",
    hint: removing
      ? "s remove from other machines   Enter done   Esc back"
      : "s sync to other machines   ↑↓ scroll   Enter done   Esc back",
  });
  if (result.key !== "s") return;
  const answer = await ui.ask({
    kind: "menu",
    title: (removing ? "Remove from other machines · " : "Sync update · ") + skill.name,
    note: removing
      ? "Already removed locally. Select machines to check for matching copies."
      : "Choose machines to receive " +
        skill.commit.slice(0, 10) +
        ". The local update is complete.",
    items: peers.map((peer) => ({ id: peer.host, label: display(peer), selectable: true })),
    selected: [],
    bulk: peers.map((peer) => peer.host),
    hint: "Space select   x all   Enter review   Esc skip",
  });
  if (answer.key === "esc" || !answer.selected.length) return;
  await syncSelected(
    ui,
    peers.filter((peer) => answer.selected.includes(peer.host)),
    skill,
    operation,
  );
}

export async function pushInstalled(
  ui: Terminal,
  inv: Inventory,
  skill: Skill,
  selected: string[],
) {
  const { manifest, inv: current } = await ui.busy("Checking local revision", () => snapshot());
  check(
    inv.scope === "global" && inv.generation === current.generation,
    "Inventory changed. Refresh and try again.",
  );
  const entry = manifest.skills.find((item) => item.name === skill.name);
  check(entry?.pin, entry?.problem ?? "No verified GitHub revision.");
  const saved = new Map((await settings()).peers.map((peer) => [peer.host, peer]));
  const peers = selected.map((host) => {
    const peer = saved.get(host);
    check(peer, "Saved machines changed. Try again.");
    return peer;
  });
  await syncSelected(ui, peers, { name: skill.name, ...entry.pin }, "push");
}
