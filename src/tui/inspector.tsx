import { shorten, wrap } from "./text.ts";
import { Panel, missingOn } from "./panes.tsx";
import { Text, Box } from "ink";
import { clean, unique } from "../common.ts";
import type { Skill } from "../skills/inventory.ts";
import { canRepair } from "../skills/repair.ts";
import type { Menu, Tone } from "./terminal.ts";

export const tabs = ["o Overview", "p Paths", "s Sync"];
export type Inspection = { tab: number; offset: number; marked: string[] };
export function openTab(tab = 0): Inspection {
  return { tab, offset: 0, marked: [] };
}

export function tabAt(x: number, width: number) {
  for (const [i, label] of labels(width).entries()) {
    if (x >= 0 && x < label.length) return i;
    x -= label.length + 2;
  }
}
function labels(width: number) {
  return width < 27 ? ["o Info", "p Paths", "s Sync"] : tabs;
}

type Line = {
  hint?: boolean;
  label?: string;
  text: string;
  tone?: Tone;
  bold?: boolean;
  host?: string;
};
export function skillPage(
  skill: Skill,
  menu: Menu,
  inspection: Inspection | undefined,
  width: number,
  height: number,
  left: number,
) {
  const room = width - left - (left ? 4 : 0);
  const title = clean(skill.name) + " · " + skill.status;
  const heading = shorten(title, room);
  const tab = inspection?.tab ?? 0;
  const rows: Line[] = [];
  function add(text: string, tone?: Tone, bold = false) {
    for (const part of wrap([text], room)) rows.push({ text: part, tone, bold });
  }
  function addHint(message: string, label?: string) {
    const parts = wrap([message], room - (label ? 11 : 0));
    for (const [i, text] of parts.entries())
      rows.push({
        text,
        hint: true,
        label: label && i ? "" : label,
        tone: label ? undefined : "yellow",
      });
  }
  const agents = unique([...skill.agents, ...skill.targets.map((t) => t.agent)]);
  const { commit, ref } = skill.lock ?? {};
  const peers = menu.machines?.hosts.filter((h) => h && h !== "+") ?? [];
  const blocked =
    skill.scope !== "global"
      ? "Project skills sync through Git. Share skills-lock.json."
      : canRepair(skill)
        ? "Press m to repair the missing commit before syncing."
        : skill.status !== "tracked" || skill.lock?.sourceType !== "github" || !commit
          ? "Sync needs a tracked GitHub skill with a recorded commit."
          : !menu.machines
            ? "Check your saved machine settings."
            : !peers.length
              ? "Press Tab and choose Add a peer. No machines saved."
              : "";
  const picking = tab === 2 && !blocked;
  if (picking) {
    for (const host of peers)
      rows.push({ text: shorten(menu.machines?.labels?.[host] ?? host, room - 6), host });
  } else if (tab === 2) {
    addHint(blocked);
  } else if (tab === 1) {
    add("Installation", "magenta", true);
    add(skill.path);
    for (const target of skill.targets) {
      add("");
      add(target.agent + " · " + target.mode, "magenta", true);
      add(target.path);
    }
    if (!skill.targets.length) add("No detected agent placements", "yellow");
  } else {
    if (title !== heading) add(title, undefined, true);
    const field = (label: string, value: string, tone?: Tone) => {
      const parts = wrap([value], room - 11);
      for (const [i, text] of parts.entries()) rows.push({ label: i ? "" : label, text, tone });
    };
    const absent = missingOn(menu, skill.name);
    if (absent) add(absent, "magenta");
    if (skill.description) add(skill.description);
    add("");
    field("Source", skill.source ?? "Local skill · untracked");
    if (skill.renamedFrom) field("Published", skill.renamedFrom);
    field("Scope", skill.scope === "global" ? "Global · This Mac" : "Project");
    add("Agents · " + (agents.join(", ") || "None detected"));
    add("");
    add("Revision " + "─".repeat(Math.max(0, room - 9)), "magenta", true);
    field("Installed", commit ?? "no commit recorded", commit ? "cyan" : "yellow");
    if (canRepair(skill)) addHint("Press m to repair the missing commit.");
    if (ref) field("Tracking", ref === commit ? "Pinned to this revision" : ref);
    else if (skill.lock?.sourceType === "github") field("Tracking", "Default branch");
    if (skill.status === "tracked" && skill.lock?.sourceType === "github")
      addHint("Press c to check", "Upstream");
    if (skill.status === "untracked")
      add("Import a verified GitHub source to share this skill.", "yellow");
    for (const warning of menu.warnings ?? []) add(warning, "yellow");
  }
  const gap = height >= 14 ? 1 : 0;
  const size = height - 3 - gap;
  const max = Math.max(0, rows.length - (picking ? 1 : size));
  const offset = Math.min(inspection?.offset ?? 0, max);
  const start = picking
    ? Math.max(0, Math.min(rows.length - size, offset - Math.floor(size / 2)))
    : offset;
  return {
    gap,
    heading,
    left,
    room,
    tab,
    picking,
    rows,
    peers,
    offset,
    max,
    start,
    size,
    skill,
    inspection,
  };
}
function pressHint(text: string) {
  const match = /^Press (c|m|Tab)\b/.exec(text);
  if (!match) return text;
  return (
    <>
      Press{" "}
      <Text bold color="cyan">
        {match[1]}
      </Text>
      {text.slice(match[0].length)}
    </>
  );
}

type PaneProps = { page: ReturnType<typeof skillPage>; height: number };
export function SkillPane({ page, height }: PaneProps) {
  const { left, room, tab, picking, rows, offset, start, size, heading, inspection } = page;
  const visible = rows.slice(start, start + size);
  const progress =
    rows.length > size
      ? " " + (start + 1) + "–" + (start + visible.length) + "/" + rows.length
      : "";
  const content = (
    <>
      <Text wrap="truncate-end">
        {labels(room).map((label, i) => (
          <Text
            key={label}
            bold={tab === i}
            color={tab === i ? "cyan" : undefined}
            underline={tab === i}
          >
            {i ? "  " : ""}
            {inspection ? (
              <Text bold color="cyan">
                {label[0]}
              </Text>
            ) : (
              " "
            )}
            <Text dimColor={tab !== i}>{label.slice(1)}</Text>
          </Text>
        ))}
      </Text>
      <Text dimColor wrap="truncate-end">
        {"─".repeat(Math.max(0, room - progress.length))}
        {progress}
      </Text>
      {page.gap > 0 && <Text> </Text>}
      <Text bold wrap="truncate-end">
        {heading}
      </Text>
      {visible.map(({ text, tone, bold, host, label, hint }, i) => {
        const pointed = picking && start + i === offset;
        return (
          <Text
            key={i}
            wrap="truncate-end"
            bold={bold || pointed}
            color={pointed ? "cyan" : undefined}
          >
            {label !== undefined && <Text dimColor>{label.padEnd(11)}</Text>}
            {host
              ? (pointed ? "❯ " : "  ") + (inspection?.marked.includes(host) ? "[x] " : "[ ] ")
              : ""}
            <Text color={tone}>{hint ? pressHint(text) : text || " "}</Text>
          </Text>
        );
      })}
    </>
  );
  return left ? (
    <Panel width={room + 4} height={height + 2} title="Skill details" active={!!inspection}>
      {content}
    </Panel>
  ) : (
    <Box flexDirection="column" height={height}>
      {content}
    </Box>
  );
}
