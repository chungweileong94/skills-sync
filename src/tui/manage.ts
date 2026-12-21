import { remoteBatch, type Remote } from "./machines.ts";
import { searchSkills, type SkillSource } from "skills";
import { check, clean, namePattern, slugPattern, unique } from "../common.ts";
import { checkUpdates } from "../skills/cli.ts";
import {
  agentRoot,
  requireSkill,
  suggestedAgents,
  type Inventory,
  type Skill,
} from "../skills/inventory.ts";
import {
  follow,
  prepareAdd,
  prepareChange,
  prepareBatch,
  prepareRestore,
  prepareRepair,
  type Review,
} from "../skills/manage.ts";
import { canRepair } from "../skills/repair.ts";
import { githubUrl, openSource } from "../skills/sources.ts";
import { offerSync } from "./update-sync.ts";
import { Back, type Terminal } from "./terminal.ts";

async function pickAgents(ui: Terminal, inv: Inventory, remote?: Remote) {
  if (remote) {
    const ids = remote.manifest.agents.filter((id) => id !== "eve");
    check(ids.length, "No supported agents on this machine.");
    const a = await ui.ask({
      kind: "menu",
      title: "Choose agents",
      note: ui.scope,
      selected: ids,
      bulk: ids,
      items: ids.map((id) => ({ id, label: id, selectable: true })),
      hint: "Space select   x all   Enter review   Esc cancel",
    });
    if (a.key === "esc") throw new Back();
    check(a.selected.length, "Choose at least one agent.");
    return a.selected;
  }
  const supported = inv.allowed.filter((id) => id !== "eve");
  check(
    supported.length,
    "No supported agent is allowed. Use the stock CLI for Eve flat files and subagents.",
  );
  let selected = suggestedAgents(inv).filter((id) => supported.includes(id));
  let focus = selected[0];
  for (;;) {
    const ids = unique([
      ...selected,
      ...inv.detected.filter((id) => supported.includes(id)),
      ...supported,
    ]);
    const answer = await ui.ask({
      kind: "menu",
      title: "Choose agents",
      selected,
      focus,
      note: selected.length
        ? "Shared readers use the same copy. Review paths before installing."
        : "Select at least one target with Space.",
      items: ids.map((id) => ({
        id,
        label: id,
        meta: inv.detected.includes(id) ? "Detected" : "",
        tag: agentRoot(inv, id) === agentRoot(inv, "universal") ? "Shared" : "",
        details: [agentRoot(inv, id)],
        selectable: true,
      })),
      hint: "↑↓ move   Space select   Enter review   Esc cancel",
    });
    if (answer.key === "esc") throw new Back();
    if (answer.selected.length) return answer.selected;
    selected = [];
    focus = answer.id;
  }
}

async function resolveInput(
  ui: Terminal,
  inv: Inventory,
  remote = false,
): Promise<{ source: SkillSource; focus?: string }> {
  const reply = await ui.ask({
    kind: "prompt",
    title: "Add a skill",
    note: remote
      ? ui.scope + " · Search or enter a GitHub repository"
      : "Enter a search query or a source",
    lines: [
      "",
      "  react                Search skills.sh",
      "  owner/repository     Browse a GitHub repository",
      remote ? "  Default-branch GitHub sources only" : "  ./my-skills          Browse local files",
      remote ? "" : "  https://…            Resolve a URL",
    ],
    hint: "Enter continue   Ctrl+U clear   Esc cancel",
  });
  if (reply.key === "esc" || !reply.text) throw new Back();
  let input = reply.text;
  let focus: string | undefined;
  if (!input.includes("/") && !input.startsWith(".")) {
    const { skills } = await ui.busy("Searching skills.sh", (signal) =>
      searchSkills(input, { cwd: inv.cwd, config: inv.config, signal, limit: 40 }),
    );
    const picked = await ui.ask({
      kind: "menu",
      title: "Search · " + input,
      items: skills.map((s, index) => ({
        id: String(index),
        label: s.name,
        meta: s.source,
        details: [s.source, s.url ?? ""],
        tag: s.installs?.toLocaleString(),
      })),
      empty: "No results. Try another query.",
      hint: "↑↓ move   Enter inspect source   Esc back",
    });
    if (!picked.id || picked.key === "esc") throw new Back();
    const hit = skills[Number(picked.id)];
    check(hit, "Choose a valid search result.");
    const [repo, selector, ...extra] = hit.source.split("@");
    check(
      repo && slugPattern.test(repo) && !extra.length && (!selector || namePattern.test(selector)),
      "Enter this source directly to inspect it.",
    );
    input = remote ? repo : githubUrl(repo) + (selector ? "#@" + selector : "");
    focus = hit.name;
  }
  if (remote) {
    const repo = input
      .replace(/^https:\/\/github\.com\//, "")
      .replace(/\.git(?=@|$)/, "")
      .split("@");
    check(
      repo[0] &&
        slugPattern.test(repo[0]) &&
        repo.length <= 2 &&
        (!repo[1] || namePattern.test(repo[1])),
      "Use owner/repository or owner/repository@skill.",
    );
    focus = focus ?? repo[1];
    input = githubUrl(repo[0]);
  }
  const source = await ui.busy(
    "Resolving " + input,
    (signal) => openSource(inv, input, signal),
    (handle) => handle.dispose(),
  );
  return { source, focus: focus ?? input.split("@").at(1) };
}

export async function add(ui: Terminal, inv: Inventory, remote?: Remote) {
  const handles: SkillSource[] = [];
  const basket = new Map<string, SkillSource>();
  const installed = new Set(
    (remote ? remote.manifest.skills : inv.skills).map((s) => s.name.toLowerCase()),
  );
  try {
    for (;;) {
      const { source, focus } = await resolveInput(ui, inv, !!remote);
      handles.push(source);
      const available = source.skills
        .filter((s) => !s.duplicates && !installed.has(s.name.toLowerCase()))
        .map((s) => s.name);
      const answer = await ui.ask({
        kind: "menu",
        title: "Choose a skill",
        note: source.source.input + " · " + basket.size + " queued",
        split: true,
        focus,
        selected: available.filter((n) => basket.get(n)?.source.input === source.source.input),
        bulk: available,
        items: source.skills.map((s) => ({
          id: s.name,
          label: s.name,
          meta: s.path,
          selectable: available.includes(s.name),
          tag: s.duplicates ? "Ambiguous" : available.includes(s.name) ? "" : "Installed",
          details: [s.name, s.description, s.path ?? "", ...inv.warnings],
        })),
        empty: "No skills found in this source.",
        hint: "Space mark  x all  + search more  Enter choose agents  Esc cancel",
        actions: "+",
      });
      if (answer.key === "esc") throw new Back();
      for (const n of available)
        if (basket.get(n)?.source.input === source.source.input && !answer.selected.includes(n))
          basket.delete(n);
      const selected = answer.selected.length
        ? answer.selected
        : answer.id && available.includes(answer.id)
          ? [answer.id]
          : [];
      for (const name of selected) {
        const previous = basket.get(name);
        check(
          !previous || previous.source.input === source.source.input,
          "Duplicate skill · " + name,
        );
        basket.set(name, source);
      }
      if (answer.key !== "+") break;
    }
    check(basket.size, "Select an available skill.");
    const agents = await pickAgents(ui, inv, remote);
    if (remote) {
      const sources = [...basket].map(([name, handle]) => {
        const { type, url, commit, ref } = handle.source;
        const repo = url.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
        check(
          type === "github" && commit && !ref && url === githubUrl(repo),
          "Remote installs require a default-branch GitHub repository.",
        );
        return { repo, commit, name };
      });
      return await remoteBatch(ui, remote, { action: "install", agents, sources });
    }
    const jobs = [...basket].map(([name, source]) => ({
      name,
      prepare: () => prepareAdd(inv, source, name, agents),
    }));
    const review = await ui.busy("Verifying staged files", async (signal) =>
      jobs.length === 1 && jobs[0]
        ? jobs[0].prepare()
        : (await prepareBatch(inv, jobs, "Install", signal)).review,
    );
    await confirm(ui, review);
  } finally {
    await Promise.all(handles.map((s) => s.dispose()));
  }
}

export async function batch(
  ui: Terminal,
  inv: Inventory,
  names: string[],
  action: "remove" | "update",
) {
  const { review } = await ui.busy("Verifying " + names.length + " skills", (signal) =>
    prepareBatch(
      inv,
      names.map((name) => ({
        name,
        prepare: (pool) => prepareChange(inv, requireSkill(inv, name), action, signal, pool),
      })),
      action === "update" ? "Update" : "Remove",
      signal,
    ),
  );
  await confirm(ui, review);
}
async function confirm(ui: Terminal, review: Review) {
  try {
    const answer = await ui.ask({
      kind: "text",
      title: review.title,
      note: "Review changes before continuing.",
      tone: "yellow",
      lines: review.details,
      hint: "y confirm   ↑↓ scroll   Esc cancel",
      actions: "y",
    });
    if (answer.key !== "y") return;
    const result = await ui.busy(review.title, () => review.apply(ui.suspend), false);
    if (typeof result !== "string") return await offerSync(ui, result.updated, result.message);
    if (review.removal) return await offerSync(ui, review.removal, result, "remove");
    await ui.notice("Result", result.split("\n"), "green");
  } finally {
    await review.dispose();
  }
}

export async function manage(ui: Terminal, inv: Inventory, action: string, skill?: Skill) {
  if (action === "a") return add(ui, inv);
  if (action === "c" && !skill) return;
  if (action === "c" || action === "C") {
    const result = await ui.busy("Checking for updates", (signal) =>
      checkUpdates(inv, action === "c" ? skill?.name : undefined, signal),
    );
    await ui.notice(
      result.status ? "Check · needs attention" : "Check complete",
      [
        ...result.output.split("\n"),
        ...(result.status === 1
          ? ["", "Exit 1 can mean updates, local edits or an unreachable source."]
          : []),
      ],
      result.status ? "yellow" : "green",
    );
    return;
  }
  if (action === "i" && inv.scope === "project") {
    const agents = await pickAgents(ui, inv);
    return confirm(
      ui,
      await ui.busy("Preparing project restore", (signal) => prepareRestore(inv, agents, signal)),
    );
  }
  if (!skill) return;
  if (action === "m") {
    check(canRepair(skill), "Select a tracked global GitHub skill with no recorded commit.");
    const answer = await ui.ask({
      kind: "prompt",
      title: "Find matching commit · " + skill.name,
      note:
        "Press Enter to check " +
        (skill.lock?.ref ?? "the default branch") +
        ", or enter a full commit SHA.",
      lines: ["", "Only an exact match can be recorded. You will review it first."],
      hint: "Enter verify   Esc cancel",
    });
    if (answer.key === "esc") return;
    return confirm(
      ui,
      await ui.busy(
        "Verifying installed files",
        (signal) => prepareRepair(inv, skill, answer.text, signal),
        (review) => review.dispose(),
      ),
    );
  }
  if (action === "f") {
    return confirm(
      ui,
      await ui.busy(
        "Checking upstream",
        (signal) => follow(inv, skill, signal),
        (review) => review.dispose(),
      ),
    );
  }
  if (action === "r" || action === "u") {
    const op = action === "r" ? "remove" : "update";
    const review = await ui.busy("Checking for local edits", (signal) =>
      prepareChange(inv, skill, op, signal),
    );
    await confirm(ui, review);
  }
}

export const quickHelp = [
  "Installed skills",
  "  ↑↓ or j/k   Move   ·   g / G   First / last   ·   PgUp / PgDn   Page",
  "  /           Filter by name, source, status or agent",
  "  Enter       Inspect paths and descriptions",
  "  ← / →       Switch details tabs (o Overview, p Paths, s Sync)",
  "  Esc         Return to the skills list",
  "  p           Switch global / current project",
  "  a           Search skills.sh or enter a source",
  "  c / C       Check the selected skill / all skills",
  "  u           Update the selected skill through Vercel",
  "  Space / x   Mark one / all visible skills · Enter for batch actions",
  "  U           Review updating every installed skill",
  "  M           Edit machine label or remove the saved connection",
  "  S           Sync from another machine",
  "  m           Repair a missing commit for a global GitHub skill",
  "  f           Follow the original upstream of a pinned skill",
  "  r           Remove all local placements after review",
  "  i           Restore from the project lockfile",
  "  Tab         Choose a machine in global inventory or sync",
  "  s           Compare global skills over SSH",
  "  R           Refresh inventory",
  "  q           Quit",
  "",
  "Sync",
  "  d           Reverse direction and clear selection",
  "  Space       Select an install, revision change or repair",
  "  x           Toggle all installs and repairs",
  "  Enter       Verify selected revisions and review",
  "  y           Confirm the reviewed changes",
  "  Esc         Cancel or go back",
].map(clean);
