import { matches } from "./ledger.tsx";
import { settings } from "../config.ts";
import { Inventories, manageMachine, display, remoteBatch, type Remote } from "./machines.ts";
import { hostname } from "node:os";
import { render } from "ink";
import { message } from "../common.ts";
import { inventory, type Inventory } from "../skills/inventory.ts";
import { pushInstalled } from "./update-sync.ts";
import { App } from "./layout.tsx";
import { add, batch, manage, quickHelp } from "./manage.ts";
import { choosePeer, machineList, sync } from "./sync.ts";
import { Back, Quit, Terminal, type Item } from "./terminal.ts";

async function browse(ui: Terminal, initial: Inventory, cache: Inventories) {
  let remote: Remote | undefined,
    selected: string[] = [];
  let filtering = false;
  let warmed = false;
  const reset = () => {
    query = "";
    selected = [];
    focus = undefined;
  };
  async function switchTo(host: string) {
    if (!host) {
      remote = undefined;
      reset();
      return;
    }
    const peer = await choosePeer(ui, host);
    const manifest = await ui.busy("Connecting to " + display(peer), (signal) =>
      cache.get(peer, signal),
    );
    remote = { peer, manifest };
    reset();
  }
  let inv = initial,
    refreshed = false,
    query = "",
    focus: string | undefined;
  for (;;) {
    const config = inv.scope === "global" ? await settings().catch(() => undefined) : undefined;
    if (config && !warmed && process.env.SKILLS_SYNC_PREFETCH !== "0") {
      cache.warm(config.peers);
      warmed = true;
    }
    ui.scope = remote
      ? display(remote.peer) + " · Global"
      : inv.scope === "global"
        ? (config?.localLabel ?? hostname()) + " · Global"
        : "Project · " + inv.cwd;
    const filtered = inv.skills.filter((s) => inv.scope === "project" || s.status !== "missing");
    const active = remote?.peer.host ?? "";
    const localNames = new Set(inv.skills.filter((s) => s.status !== "missing").map((s) => s.name));
    const absent = (name: string) => {
      const missing = cache.missing(name, active);
      if (active && !localNames.has(name)) missing.unshift("");
      return missing;
    };
    const all: Item[] = remote
      ? remote.manifest.skills
          .filter((s) => s.problem !== "Missing files")
          .map((s) => ({
            id: s.name,
            label: s.name,
            selectable: true,
            meta: s.pin?.repo ?? s.missingCommit?.repo,
            tag: s.pin?.commit.slice(0, 8) ?? s.problem ?? "no commit",
            details: [
              s.name,
              ui.scope,
              s.pin?.repo ?? s.missingCommit?.repo ?? "",
              s.pin?.commit ?? s.problem ?? "No recorded commit",
              "Sync agents · " + remote?.manifest.agents.join(", "),
            ],
          }))
      : filtered.map((s) => ({
          id: s.name,
          label: s.name,
          meta: s.source ?? "Local",
          tag: s.status === "tracked" ? (s.lock?.commit?.slice(0, 8) ?? "no commit") : s.status,
          tone: s.status === "tracked" && s.lock?.commit ? "green" : "yellow",
          skill: s,
          selectable: true,
        }));
    const items = filtering ? all : matches(all, query);
    try {
      // A broken sync configuration must not block local skill management.
      const machines =
        inv.scope === "global" ? await machineList(active).catch(() => undefined) : undefined;
      const a = await ui.ask({
        machines,
        kind: "menu",
        title: "Installed" + (query ? " / " + query : "") + (refreshed ? " · Refreshed" : ""),
        focus,
        inventory: true,
        query,
        filtering,
        machineTitle: remote
          ? (remote.peer.label ?? remote.peer.host)
          : inv.scope === "project"
            ? "Project"
            : (config?.localLabel ?? hostname()),
        summary: [
          remote?.peer.label ? remote.peer.label + " · " + remote.peer.host : remote?.peer.host,
          inv.scope === "global" ? "Global" : "Project",
          "Installed " + all.filter((i) => i.skill?.status !== "missing").length,
          refreshed ? "Refreshed" : "",
          inv.scope === "project" ? inv.cwd : "",
        ]
          .filter(Boolean)
          .join(" · "),
        selected,
        bulk: items.map((i) => i.id),
        absent: machines ? absent : undefined,
        warnings: remote ? [] : [...(inv.issue ? [inv.issue] : []), ...inv.warnings],
        items,
        empty: query
          ? "No matches. Esc clears the filter."
          : "No skills here. Press a to add a skill.",
        hint: "Space select   Enter inspect   ? help",
        actions: remote ? "/aurUsSM?R" : "/acuCrpifsm?RUSM",
      });
      if (filtering) {
        filtering = false;
        if (a.key === "enter") {
          query = a.text ?? "";
          if (!matches(all, query).some((i) => i.id === focus)) focus = matches(all, query)[0]?.id;
        }
        continue;
      }
      refreshed = a.key === "R";
      focus = a.id;
      const skill = filtered.find((s) => s.name === focus);
      selected = a.selected;
      let action = a.key;
      if (remote && action === "enter" && focus) {
        const details = items.find((item) => item.id === focus)?.details;
        if (!details) continue;
        const inspect = await ui.ask({
          kind: "text",
          title: "Skill details",
          lines: details,
          hint: "↑↓ scroll   Enter actions   Esc back",
        });
        if (inspect.key !== "enter") continue;
        action = "batch";
      }
      if (action === "batch") {
        const names = selected.length ? selected : focus ? [focus] : [];
        const choice = await ui.ask({
          kind: "menu",
          title: "Actions · " + names.length + " selected",
          note: names.join(", "),
          items: [
            { id: "u", label: "Update selected" },
            ...(machines ? [{ id: "s", label: "Sync to…" }] : []),
            { id: "r", label: "Remove selected…", tone: "red" },
          ],
          hint: "Enter choose   Esc cancel",
        });
        if (choice.key === "esc" || !choice.id) continue;
        action = choice.id;
        selected = names;
      }
      if (action === "machine") {
        await switchTo(a.machine ?? "");
        continue;
      }
      if (action === "M" && machines) {
        const host = a.machine ?? active;
        if (await manageMachine(ui, host)) {
          cache.drop(host);
          if (active === host) await switchTo("");
        } else if (remote) remote.peer = await choosePeer(ui, active);
        continue;
      }
      if (action === "esc") {
        if (selected.length) selected = [];
        else query = "";
        continue;
      }
      if (action === "?") {
        await ui.ask({
          kind: "text",
          title: "Keyboard shortcuts",
          lines: quickHelp,
          shortcuts: true,
          tone: "cyan",
          hint: "↑↓ scroll   Enter back   Esc back",
        });
        continue;
      }
      if (action === "/") {
        filtering = true;
        continue;
      }
      if (action === "p") {
        inv = await ui.busy("Reading inventory", () =>
          inventory(inv.scope === "global" ? "project" : "global"),
        );
        reset();
        continue;
      }
      if (action === "push" && skill && !remote) await pushInstalled(ui, inv, skill, a.selected);
      else if (action === "s" || action === "S") {
        if (inv.scope === "project") {
          await ui.notice("Global sync only", [
            "Press p to use global scope. Share project lockfiles through Git.",
          ]);
          continue;
        }
        const from = action === "S";
        const home = await sync(
          ui,
          remote?.peer.host,
          from === !!remote ? "push" : "pull",
          from ? [] : selected,
        );
        if (home) await switchTo("");
      } else if (action === "a") await add(ui, inv, remote);
      else if (
        action === "U" ||
        ((action === "r" || action === "u") && (remote || selected.length))
      ) {
        const names =
          action === "U"
            ? (remote
                ? remote.manifest.skills.filter((s) => s.problem !== "Missing files")
                : inv.skills.filter((s) => s.status !== "missing")
              ).map((s) => s.name)
            : selected.length
              ? selected
              : focus
                ? [focus]
                : [];
        const op = action === "r" ? "remove" : "update";
        if (remote) await remoteBatch(ui, remote, { action: op, selected: names });
        else await batch(ui, inv, names, op);
      } else if (action !== "R" && !remote) await manage(ui, inv, action, skill);
      if (
        ["s", "S", "push", "R"].includes(action) ||
        (!remote && !selected.length && ["u", "r"].includes(action))
      ) {
        cache.close();
        warmed = false;
      }
    } catch (e) {
      if (e instanceof Quit) return;
      if (e instanceof Back) continue;
      await ui.notice("Could not complete action", [message(e)], "yellow");
    }
    selected = [];
    if (remote) {
      cache.drop(remote.peer.host);
      try {
        await switchTo(remote.peer.host);
      } catch (e) {
        remote = undefined;
        reset();
        if (!(e instanceof Back))
          await ui.notice("Could not refresh machine", [message(e)], "yellow");
      }
    }
    inv = await ui.busy("Refreshing inventory", () => inventory(inv.scope, inv.cwd), false);
  }
}

export async function runTui(initial: Inventory) {
  const ui = new Terminal();
  const cache = new Inventories(ui.redraw);
  const app = render(<App ui={ui} />, {
    alternateScreen: true,
    exitOnCtrlC: false,
    interactive: true,
  });
  try {
    await browse(ui, initial, cache);
  } catch (e) {
    if (!(e instanceof Quit)) throw e;
  } finally {
    cache.close();
    app.unmount();
    await app.waitUntilExit();
  }
}
