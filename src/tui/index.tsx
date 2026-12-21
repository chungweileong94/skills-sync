import { hostname } from "node:os";
import { render } from "ink";
import { message } from "../common.ts";
import { inventory, type Inventory } from "../skills/inventory.ts";
import { canRepair } from "../skills/repair.ts";
import { App } from "./layout.tsx";
import { describe, manage, quickHelp } from "./manage.ts";
import { machineList, sync } from "./sync.ts";
import { Back, Quit, Terminal, type Item } from "./terminal.ts";

async function browse(ui: Terminal, initial: Inventory) {
  let inv = initial,
    refreshed = false,
    query = "",
    focus: string | undefined;
  for (;;) {
    ui.scope = inv.scope === "global" ? hostname() + " · Global" : "Project · " + inv.cwd;
    const filtered = inv.skills.filter((s) =>
      [s.name, s.source, s.status, ...s.agents, ...s.targets.map((t) => t.agent)]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
    );
    const items: Item[] = filtered.map((s) => ({
      id: s.name,
      label: s.name,
      meta: s.source ?? "Local",
      tag: s.status === "tracked" ? (s.lock?.commit?.slice(0, 8) ?? "no commit") : s.status,
      tone: s.status === "tracked" && s.lock?.commit ? "green" : "yellow",
      details: describe(s),
    }));
    try {
      // A broken sync configuration must not block local skill management.
      const machines =
        inv.scope === "global" ? await machineList().catch(() => undefined) : undefined;
      const a = await ui.ask({
        machines,
        kind: "menu",
        title: "Installed" + (query ? " / " + query : "") + (refreshed ? " · Refreshed" : ""),
        focus,
        split: true,
        items,
        note: inv.issue
          ? "Writes paused · " + inv.issue
          : (inv.warnings[0] ??
            (inv.scope === "global"
              ? "User-wide skills   ·   p switch to project"
              : "Project   ·   i restore lock   ·   p switch to global")),
        empty: query
          ? "No matches. Esc clears the filter."
          : "No skills here. Press a to add a skill.",
        hint:
          "/ filter  a add  c check  u update  r remove  " +
          (inv.scope === "project" ? "i restore" : "s sync") +
          "  ? help  q quit",
        actions: "/acuCrpifsm?R",
      });
      refreshed = a.key === "R";
      focus = a.id;
      const skill = filtered.find((s) => s.name === focus);
      let action = a.key;
      if (action === "esc") {
        query = "";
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
        const reply = await ui.ask({
          kind: "prompt",
          title: "Filter installed skills",
          initial: query,
          note: "Search by name, source, status or agent",
          hint: "Enter filter   Ctrl+U clear   Esc cancel",
        });
        if (reply.key === "enter") query = reply.text ?? "";
        continue;
      }
      if (action === "p") {
        inv = await ui.busy("Reading inventory", () =>
          inventory(inv.scope === "global" ? "project" : "global"),
        );
        query = "";
        focus = undefined;
        continue;
      }
      if (action === "enter" && skill) {
        const reply = await ui.ask({
          kind: "text",
          title: "Skill details",
          lines: [...describe(skill), ...(inv.issue ? ["", inv.issue] : []), ...inv.warnings],
          actions: canRepair(skill) ? "curfm" : "curf",
          hint: canRepair(skill)
            ? "m repair commit   c check   u update   r remove   Esc back"
            : "c check   u update   r remove   f follow upstream   Esc back",
        });
        if (["esc", "enter"].includes(reply.key)) continue;
        action = reply.key;
      }
      if (action === "s" || action === "machine") {
        if (inv.scope === "project") {
          await ui.notice("Global sync only", [
            "Press p to use global scope. Share project lockfiles through Git.",
          ]);
          continue;
        }
        await sync(ui, a.machine);
      } else if (action !== "R") await manage(ui, inv, action, skill);
    } catch (e) {
      if (e instanceof Quit) return;
      if (!(e instanceof Back))
        await ui.notice("Could not complete action", [message(e)], "yellow");
    }
    inv = await ui.busy("Refreshing inventory", () => inventory(inv.scope, inv.cwd), false);
  }
}

export async function runTui(initial: Inventory) {
  const ui = new Terminal();
  const app = render(<App ui={ui} />, {
    alternateScreen: true,
    exitOnCtrlC: false,
    interactive: true,
  });
  try {
    await browse(ui, initial);
  } catch (e) {
    if (!(e instanceof Quit)) throw e;
  } finally {
    app.unmount();
    await app.waitUntilExit();
  }
}
