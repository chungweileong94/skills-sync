import { Box, Text } from "ink";
import type { ReactNode } from "react";
import stringWidth from "string-width";
import { clean } from "../common.ts";
import { crop, shorten, wrap } from "./text.ts";
import type { Menu } from "./terminal.ts";

export function missingOn(menu: Menu, name: string) {
  if (!name) return "";
  const hosts = menu.absent?.(name) ?? [];
  return hosts.length
    ? "Missing on " + hosts.map((h) => menu.machines?.labels?.[h] ?? h).join(", ")
    : "";
}

export function windowStart(count: number, active: number, height: number) {
  return Math.max(0, Math.min(count - height, active - Math.floor(height / 2)));
}

type PanelProps = {
  width: number;
  height: number;
  title: string;
  active?: boolean;
  counter?: string;
  children: ReactNode;
  dialog?: boolean;
};
export function Panel({
  width,
  height,
  title,
  active,
  counter = "",
  children,
  dialog,
}: PanelProps) {
  const color = active ? "cyan" : "gray";
  const end = counter ? " " + counter + " ─╮" : "─╮";
  const caption = shorten(clean(title), Math.max(1, width - stringWidth(end) - 5));
  const line = "─".repeat(Math.max(0, width - stringWidth(end) - stringWidth(caption) - 4));
  return (
    <Box flexDirection="column" width={width} height={height}>
      {/* Cover the workspace with unstyled cells so the terminal supplies its background. */}
      {dialog && (
        <Box position="absolute" top={0} left={0} width={width} height={height}>
          <Text>{Array(height).fill(" ".repeat(width)).join("\n")}</Text>
        </Box>
      )}
      <Text color={color} wrap="truncate-end">
        ╭─{" "}
        <Text bold color={active ? color : "magenta"}>
          {caption}
        </Text>{" "}
        {line}
        {end}
      </Text>
      <Box
        height={height - 1}
        flexDirection="column"
        borderStyle="round"
        borderTop={false}
        borderColor={color}
        paddingX={1}
      >
        {children}
      </Box>
    </Box>
  );
}

export function geometry(width: number, height: number, menu: Menu) {
  const left = Math.min(48, Math.floor(width * 0.36));
  const hosts = menu.machines?.hosts ?? [];
  const machines = Math.min(hosts.length, Math.floor(height * 0.36));
  const top = machines ? machines + 3 : 0;
  return { left, machines, top, skills: height - top };
}
type NavProps = {
  menu: Menu;
  index: number;
  machine?: number;

  selected: string[];
  grid: ReturnType<typeof geometry>;
};
export function Navigation({ menu, index, machine, grid, selected }: NavProps) {
  const { left, machines, top, skills } = grid;
  const width = left - 1;
  const hosts = menu.machines?.hosts ?? [];
  const start = windowStart(
    hosts.length,
    machine ?? hosts.indexOf(menu.machines?.active ?? ""),
    machines,
  );
  const first = windowStart(menu.items.length, index, skills);
  return (
    <Box flexDirection="column" width={left}>
      {top > 0 && (
        <Box height={top}>
          <Panel
            width={width}
            height={machines + 2}
            active={machine !== undefined}
            title="MACHINES"
            counter={machine !== undefined ? machine + 1 + "/" + hosts.length : ""}
          >
            {hosts.slice(start, start + machines).map((host, i) => {
              const active = machine === start + i;
              const label =
                host === "+"
                  ? "Add a peer…"
                  : (menu.machines?.labels?.[host] ?? (host || "This Mac"));
              const local = host === menu.machines?.active && width >= 25;
              const room = width - 8 - (local ? 6 : 0);
              return (
                <Text key={host} bold={active} inverse={active}>
                  <Text color="cyan">{active ? "❯ " : "  "}</Text>
                  <Text color={host === menu.machines?.active ? "green" : "gray"}>
                    {host === "+" ? "+ " : "● "}
                  </Text>
                  {crop(shorten(label, room), room)}
                  {local ? (host ? "   SSH" : " Local") : ""}
                </Text>
              );
            })}
          </Panel>
        </Box>
      )}
      <Panel
        title="Skills"
        active={machine === undefined}
        width={width}
        height={skills + 2}
        counter={menu.items.length ? index + 1 + "/" + menu.items.length : ""}
      >
        {!menu.items.length && <Text>{"No skills"}</Text>}
        {menu.items.slice(first, first + skills).map((item, i) => {
          const active = first + i === index;
          const room = width - 6;

          const marker = menu.selected
            ? item.selectable
              ? selected.includes(item.id)
                ? "[x] "
                : "[ ] "
              : "  · "
            : "";
          const tag = item.tag
            ? " " + shorten(clean(item.tag), Math.max(1, room - marker.length - 7))
            : "";
          const size = room - stringWidth(tag) - marker.length;
          return (
            <Text
              key={item.id}
              bold={active}

              inverse={active}
            >
              <Text color="cyan">{active ? "❯ " : "  "}</Text>
              {marker}
              {crop(shorten(clean(item.label), size), size)}
              <Text color={item.tone}>{tag}</Text>
            </Text>
          );
        })}
      </Panel>
    </Box>
  );
}

export function actionMenu(width: number, height: number, repair: boolean) {
  const entries = [
    ...(repair ? ["m  Repair missing commit"] : []),
    "c  Check for updates",
    "u  Review update",
    "p  Show installation paths",
    "s  Sync to other machines",
    "r  Review removal",
  ];
  const size = Math.min(54, width - 6);
  return {
    entries,
    hint: "↑↓ move   Enter choose   Esc back",
    width: size,
    x: Math.floor((width - size) / 2),
    y: Math.floor((height - entries.length - 1) / 2),
  };
}
type ActionProps = { menu: ReturnType<typeof actionMenu>; cursor: number; name: string };
export function ActionDialog({ menu, cursor, name }: ActionProps) {
  return (
    <Box position="absolute" left={menu.x} top={menu.y}>
      <Panel
        active
        dialog
        title={"Actions · " + name}
        height={menu.entries.length + 3}
        width={menu.width}
      >
        {menu.entries.map((entry, i) => (
          <Text key={entry} bold={i === cursor} color={i === cursor ? "cyan" : undefined}>
            <Text color="cyan">
              {i === cursor ? "❯ " : "  "}
              {entry[0]}
            </Text>
            {entry.slice(1)}
          </Text>
        ))}
        <Text color="cyan">{menu.hint}</Text>
      </Panel>
    </Box>
  );
}

export const comparisonTabs = ["o Overview", "v Revisions", "t Agents"];
export function comparisonTabAt(x: number) {
  for (const [i, label] of comparisonTabs.entries()) {
    if (x >= 0 && x < label.length) return i;
    x -= label.length + 2;
  }
}

type ComparisonProps = {
  menu: Menu;
  index: number;
  tab: number;
  width: number;
  height: number;
  selected: string[];
  offset: number;
};
export function comparisonPage(
  menu: Menu,
  index: number,
  tab: number,
  width: number,
  height: number,
) {
  const item = menu.items[index];
  const room = width - 4;
  const agents = menu.machines?.agents ?? [];
  const revisions = item?.revisions;
  const details = item?.details ?? [];
  const body = wrap(
    tab === 2
      ? agents
      : tab === 1
        ? details.length > 1
          ? details.slice(1)
          : ["No recorded revision", ...details]
        : [details[0] ?? "", "", ...details.slice(1)],
    room,
  );
  const size = height - (tab === 0 ? 8 : 4);
  return { item, room, agents, revisions, body, size, max: Math.max(0, body.length - size) };
}
export function Comparison({ menu, index, tab, width, height, selected, offset }: ComparisonProps) {
  const { item, room, agents, revisions, body, size, max } = comparisonPage(
    menu,
    index,
    tab,
    width,
    height,
  );
  const start = Math.min(offset, max);
  return (
    <Panel
      title="Skill details"
      width={width}
      height={height + 2}
      counter={selected.length + " selected"}
    >
      {item && revisions ? (
        <>
          <Text>
            {comparisonTabs.map((label, i) => (
              <Text key={label} underline={tab === i}>
                {i ? "  " : ""}
                <Text bold color="cyan">
                  {label[0]}
                </Text>
                <Text dimColor={tab !== i}>{label.slice(1)}</Text>
              </Text>
            ))}
          </Text>
          <Text dimColor>{"─".repeat(room)}</Text>
          <Text bold wrap="truncate-end">
            {shorten(clean(item.label), room - 12)} <Text color={item.tone}>· {item.tag}</Text>
          </Text>
          {tab === 0 && (
            <>
              <Text> </Text>
              <Text>
                <Text dimColor>From </Text>
                <Text color="cyan">{revisions[0]}</Text> <Text dimColor>To </Text>
                {revisions[1]}
              </Text>
              <Text wrap="truncate-end">
                <Text color="magenta">TARGET AGENTS </Text>
                {agents.join(", ")}
              </Text>
              <Text> </Text>
            </>
          )}
          <Text bold color="magenta">
            {["Comparison", "Revisions", "Target agents"][tab]}
            {body.length > size
              ? "  " + (start + 1) + "–" + (start + size) + "/" + body.length
              : ""}
          </Text>
          {body.slice(start, start + size).map((line, i) => (
            <Text key={i}>{line || " "}</Text>
          ))}
        </>
      ) : (
        <Text dimColor>{menu.empty}</Text>
      )}
    </Panel>
  );
}
