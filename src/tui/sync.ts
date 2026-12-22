import { matches } from "./ledger.tsx";
import { display, label } from "./machines.ts";
import { hostname } from "node:os";
import { check, message } from "../common.ts";
import { hostSchema, saveSettings, settings, type Peer, type Settings } from "../config.ts";
import { selectable, type Row, type Pin } from "../sync/inventory.ts";
import { SyncSession, type Direction } from "../sync/session.ts";
import { Back, Quit, type Item, type Machines, type Terminal } from "./terminal.ts";

// Empty string (local) and '+' (add) cannot be SSH aliases.
export function machineList(config: Settings, active = ""): Machines {
  const peers = config.peers.map((p) => p.host);
  if (active && !peers.includes(active)) peers.push(active);
  return {
    labels: Object.fromEntries([
      ["", config.localLabel ?? "This Mac"],
      ...config.peers.map((p) => [p.host, p.label ?? p.host]),
    ]),
    local: hostname(),
    hosts: ["", ...new Set(peers), "+"],
    active,
    agents: [],
  };
}

export async function choosePeer(ui: Terminal, host?: string, from = false): Promise<Peer> {
  const config = await settings();
  const answer =
    host !== undefined
      ? { key: "enter", id: host }
      : await ui.ask({
          kind: "menu",
          title: from ? "Sync from" : "Sync global skills",
          note: "Choose a verified SSH alias or a Tailscale hostname.",
          items: [
            ...config.peers.map((p) => ({
              id: p.host,
              label: display(p),
              tag: p.launcher ? "Launcher" : "SSH",
            })),
            { id: "+", label: "Add machine…" },
          ],
          hint: "↑↓ move   Enter connect   Esc cancel",
        });
  if (answer.key === "esc") throw new Back();
  const saved = config.peers.find((p) => p.host === answer.id);
  if (saved) return saved;
  check(answer.id === "+", "Peer no longer configured. Refresh and choose again.");
  const input = await ui.ask({
    kind: "prompt",
    title: "Save a peer",
    note: "Enter an SSH alias or user@host.",
    lines: [
      "",
      "Verify the SSH host key first. The peer must have Skills Sync installed.",
      "No keys, network settings or remote files will be changed by pairing.",
    ],
    hint: "Enter choose label   Esc cancel",
  });
  if (input.key === "esc") throw new Back();
  check(input.text && hostSchema.safeParse(input.text).success, "Enter a valid SSH alias.");
  const existing = config.peers.find((p) => p.host === input.text);
  if (existing) return existing;
  const peer = { host: input.text, label: await label(ui, config, input.text), launcher: false };
  await saveSettings({ ...config, peers: [...config.peers, peer] });
  return peer;
}

function identity(pin: Pick<Pin, "repo" | "original">, name: string) {
  return pin.repo + "@" + pin.original + (pin.original === name ? "" : " → " + name);
}

function describe(row: Row) {
  const a = row.from?.pin ?? row.from?.missingCommit,
    b = row.to?.pin ?? row.to?.missingCommit;
  if (row.action === "match" && a && "commit" in a) {
    return [
      "Already in sync. Both machines have the same files.",
      "Source · " + identity(a, row.name),
      "Commit · " + a.commit,
    ];
  }
  return [
    row.reason,
    ...(a ? ["Source · " + identity(a, row.name)] : []),
    ...(b ? ["Destination · " + identity(b, row.name)] : []),
    ...(row.from?.pin ? ["Source commit · " + row.from.pin.commit] : []),
    ...(row.to?.pin ? ["Destination commit · " + row.to.pin.commit] : []),
  ];
}
const short = (v?: string) => v?.slice(0, 7) ?? "-";

function item(row: Row): Item {
  return {
    id: row.name,
    label: row.name,
    meta: [
      row.from?.pin?.repo ?? row.from?.missingCommit?.repo,
      row.to?.pin?.repo ?? row.to?.missingCommit?.repo,
    ].join(" "),
    revisions: [short(row.from?.pin?.commit), short(row.to?.pin?.commit)],
    tag: row.action,
    selectable: selectable(row),
    tone:
      row.action === "conflict"
        ? "yellow"
        : row.action === "install"
          ? "green"
          : selectable(row)
            ? "cyan"
            : undefined,
    details: describe(row),
  };
}

export async function sync(
  ui: Terminal,
  host?: string,
  direction: Direction = "push",
  marked: string[] = [],
) {
  let other: Peer | undefined;
  if (host) {
    const config = await settings();
    const peers = config.peers.filter((p) => p.host !== host);
    if (peers.length) {
      const choice = await ui.ask({
        kind: "menu",
        title: direction === "push" ? "Sync from" : "Sync to",
        note: ui.scope,
        items: [
          { id: "", label: config.localLabel ?? "This Mac" },
          ...peers.map((p) => ({ id: p.host, label: display(p) })),
        ],
        hint: "Enter compare   Esc cancel",
      });
      if (choice.key === "esc") throw new Back();
      other = peers.find((p) => p.host === choice.id);
    }
  }
  for (;;) {
    const peer = await choosePeer(ui, host, direction === "pull");
    const next = await comparePeer(ui, peer, direction, marked, other);
    marked = [];
    if (!next) return;
    if (!next.host) return "local" as const;
    host = next.host;
    direction = next.direction;
  }
}

async function comparePeer(
  ui: Terminal,
  peer: Peer,
  direction: Direction,
  marked: string[],
  other?: Peer,
) {
  const machines = machineList(await settings(), peer.host);
  const session = await ui.busy(
    "Connecting to " + peer.host,
    (signal) => SyncSession.connect(peer, signal, other),
    (connection) => connection.close(),
  );
  try {
    session.direction = direction;
    let query = "";
    let filtering = false;
    let selected = session.rows
      .filter((row) => marked.includes(row.name) && selectable(row))
      .map((row) => row.name);
    let focus: string | undefined;
    for (;;) {
      const push = session.direction === "push",
        here = other
          ? display(other)
          : machines.labels?.[""] === "This Mac"
            ? hostname()
            : (machines.labels?.[""] ?? hostname());
      const comparison = push
        ? { direction: "Push" as const, from: here, to: display(peer) }
        : { direction: "Pull" as const, from: display(peer), to: here };
      const route = comparison.direction + " · " + comparison.from + " → " + comparison.to;
      const all = session.rows;
      const items = matches(all.map(item), filtering ? "" : query);
      const visible = new Set(items.map((i) => i.id));
      const rows = all.filter((row) => visible.has(row.name));
      selected = selected.filter((name) => visible.has(name));
      const readyCount = rows.filter(selectable).length;
      const blocked = rows.filter((r) => r.action === "conflict" || r.action === "skip").length;
      const omitted = session.from.omitted + session.to.omitted;
      const targets = "Agents · " + session.to.agents.join(", ");
      const answer = await ui.ask({
        kind: "menu",
        title: route,
        machines: {
          ...machines,
          hosts: other ? [peer.host] : machines.hosts,
          agents: session.to.agents,
        },
        focus: focus ?? selected[0] ?? rows.find(selectable)?.name,
        selected,
        filtering,
        comparison,
        query,
        bulk: rows
          .filter((r) => r.action === "install" || r.action === "repair")
          .map((r) => r.name),
        note:
          readyCount +
          " ready · " +
          blocked +
          " flagged · " +
          targets +
          (omitted ? " · " + omitted + " nonstandard names skipped" : ""),
        items,
        empty: query ? "No matches. Esc clears the filter." : "Both inventories are empty.",
        hint: "Space mark  x bulk  d reverse  / filter  Enter review  Esc back",
        actions: "d/",
      });
      if (filtering) {
        filtering = false;
        if (answer.key === "enter") query = answer.text ?? "";
        continue;
      }
      if (answer.key === "esc" && !query) return;
      focus = answer.id;
      selected = answer.selected;
      if (answer.key === "machine") {
        let host = answer.machine;
        if (host === "+") {
          // Leave the current session intact until a new peer is chosen.
          try {
            host = (await choosePeer(ui, host)).host;
          } catch (error) {
            if (error instanceof Quit) throw error;
            if (!(error instanceof Back))
              await ui.notice("Could not add peer", [message(error)], "yellow");
            continue;
          }
          if (host === peer.host) continue;
        }
        return { host, direction: session.direction };
      }
      if (answer.key === "esc") {
        query = "";
        continue;
      }
      if (answer.key === "/") {
        filtering = true;
        continue;
      }
      if (answer.key === "d") {
        session.direction = push ? "pull" : "push";
        selected = [];
        continue;
      }
      if (!selected.length) {
        const row = rows.find((r) => r.name === focus);
        if (row) {
          const lines = describe(row);
          if (selectable(row))
            lines.push("", "Press Esc to go back, then Space to select this skill.");
          await ui.notice(row.name, lines);
        }
        continue;
      }
      const review = await ui.busy(
        "Verifying " + selected.length + " selected revision(s)",
        (signal) => session.prepare(selected, signal),
      );
      const ready = review.rows.filter((r) => !r.problem);
      const byName = new Map(rows.map((row) => [row.name, row]));
      const repairs = ready.filter((r) => byName.get(r.name)?.to?.missingCommit).length;
      const details = review.rows.flatMap((r) => {
        const row = byName.get(r.name);
        check(row?.from?.pin, "Unexpected revision in sync preview.");
        const revision = row.from.pin;
        return r.problem
          ? ["Skipped · " + r.name + " · " + r.problem]
          : [
              (row.to?.missingCommit ? "Repair missing commit" : row.action) +
                " · " +
                identity(revision, r.name),
              (row.to?.pin ? row.to.pin.commit.slice(0, 10) + " → " : "") + revision.commit,
              ...(r.readers?.length ? ["Other readers · " + r.readers.join(", ")] : []),
            ];
      });
      const confirmation = await ui.ask({
        kind: "text",
        title: push ? "Review push" : "Review pull",
        note: ready.length + " verified · " + (review.rows.length - ready.length) + " skipped",
        tone: "yellow",
        lines: [
          route + " · Global",
          ...(ready.length > repairs
            ? [
                targets,
                "Placement · " +
                  (review.mode === "symlink"
                    ? "Shared copy with agent links"
                    : "Copy into each target directory"),
                "Installs and file changes pin the revision. Press f in Installed to follow upstream.",
              ]
            : []),
          ...(repairs ? ["Commit repairs leave files, links and update settings unchanged."] : []),
          "No removals. Review source trust separately. This preview lasts five minutes.",
          "",
          ...details,
        ],
        hint: ready.length
          ? "y apply verified changes   ↑↓ scroll   Esc cancel"
          : "No verified changes   Esc back",
        actions: ready.length ? "y" : "",
      });
      if (confirmation.key !== "y") {
        await ui.busy("Discarding preview", () => session.cancel(), false);
        continue;
      }
      const results = await ui.busy("Applying reviewed changes", () => session.apply(), false);
      const ok = results.every((r) => r.ok);
      await ui.notice(
        ok ? "Sync verified" : "Sync incomplete",
        [
          route,
          ...results.map((r) => r.name + " · " + r.detail),
          ...review.rows
            .filter((r) => r.problem)
            .map((r) => "Skipped · " + r.name + " · " + r.problem),
          "",
          "Compare again before retrying any outstanding changes.",
        ],
        ok ? "green" : "yellow",
      );
      return;
    }
  } finally {
    await session.close();
  }
}
