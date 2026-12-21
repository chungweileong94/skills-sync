import { searchSkills, type SkillSource } from "skills";
import { check, clean, namePattern, slugPattern, unique } from "../common.ts";
import { checkUpdates } from "../skills/cli.ts";
import { agentRoot, suggestedAgents, type Inventory, type Skill } from "../skills/inventory.ts";
import {
  follow,
  prepareAdd,
  prepareChange,
  prepareRestore,
  prepareRepair,
  type Review,
} from "../skills/manage.ts";
import { canRepair } from "../skills/repair.ts";
import { githubUrl, openSource } from "../skills/sources.ts";
import { offerSync } from "./update-sync.ts";
import { Back, type Terminal } from "./terminal.ts";

export function describe(skill: Skill) {
  const agents = unique([...skill.agents, ...skill.targets.map((t) => t.agent)]);
  return [
    skill.name + " · " + skill.status,
    ...(canRepair(skill) ? ["Press m to repair the missing commit."] : []),
    agents.length ? "Agents · " + agents.join(", ") : "No detected agent placements",
    skill.source ?? "Local skill · untracked",
    skill.lock?.commit ?? "No recorded commit",
    ...(skill.status === "tracked" && !skill.lock?.commit && !canRepair(skill)
      ? ["Sync needs a recorded GitHub commit. Protect local edits before reimporting."]
      : []),
    ...(skill.lock?.ref
      ? [
          skill.lock.ref === skill.lock.commit
            ? "Pinned to this revision"
            : "Ref · " + skill.lock.ref,
        ]
      : []),
    ...(skill.renamedFrom ? ["Published as " + skill.renamedFrom] : []),
    "",
    skill.description,
    "",
    skill.path,
    ...skill.targets.map((t) => t.agent + " · " + t.mode + " · " + t.path),
    ...(skill.status === "untracked"
      ? [
          "",
          "To share your own skill, track it in a private GitHub repository and import the source on each Mac.",
        ]
      : []),
  ];
}

async function pickAgents(ui: Terminal, inv: Inventory) {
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
): Promise<{ source: SkillSource; focus?: string }> {
  const reply = await ui.ask({
    kind: "prompt",
    title: "Add a skill",
    note: "Enter a search query or a source",
    lines: [
      "",
      "  react                Search skills.sh",
      "  owner/repository     Browse a GitHub repository",
      "  ./my-skills          Browse local files",
      "  https://…            Resolve a URL",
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
    input = githubUrl(repo) + (selector ? "#@" + selector : "");
    focus = hit.name;
  }
  const source = await ui.busy(
    "Resolving " + input,
    (signal) => openSource(inv, input, signal),
    (handle) => handle.dispose(),
  );
  return { source, focus: focus ?? input.split("@").at(1) };
}

async function add(ui: Terminal, inv: Inventory) {
  const { source, focus } = await resolveInput(ui, inv);
  try {
    const answer = await ui.ask({
      kind: "menu",
      title: "Choose a skill",
      note: source.source.input,
      split: true,
      focus,
      items: source.skills.map((s) => ({
        id: s.name,
        label: s.name,
        meta: s.path,
        tag: s.duplicates ? "Ambiguous" : "",
        tone: s.duplicates ? "yellow" : undefined,
        details: [s.name, s.description, s.path ?? "", ...inv.warnings],
      })),
      empty: "No skills found in this source.",
      hint: "↑↓ move   Enter choose agents   Esc cancel",
    });
    if (answer.key === "esc" || !answer.id) throw new Back();
    const name = answer.id;
    const agents = await pickAgents(ui, inv);
    const review = await ui.busy("Verifying staged files", () =>
      prepareAdd(inv, source, name, agents),
    );
    await confirm(ui, review);
  } finally {
    await source.dispose();
  }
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
  "  p           Switch global / current project",
  "  a           Search skills.sh or enter a source",
  "  c / C       Check the selected skill / all skills",
  "  u           Update the selected skill through Vercel",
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
