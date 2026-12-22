import { Box, Text } from "ink";
import type { ReactNode } from "react";
import stringWidth from "string-width";
import { clean } from "../common.ts";
import { shorten } from "./text.ts";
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
