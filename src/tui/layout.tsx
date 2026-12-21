import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import stringWidth from "string-width";
import { clean } from "../common.ts";
import type { Item, Machines, Menu, Screen, Terminal } from "./terminal.ts";

// Shortcut labels start a column. Preserve the spaces so styling never
// changes wrapping, alignment or the number of visible commands.
const shortcutPattern =
  /(?:^|(?<=  ))(↑↓ or j\/k|PgUp \/ PgDn|Tab \/ Esc|[a-z] \/ [A-Z]|↑↓|Tab|Enter|Space|Esc|Ctrl\+U|[a-zA-Z/?])(?= |$)/;
function shortcuts(text: string) {
  return text.split(shortcutPattern).map((part, i) =>
    i % 2 ? (
      <Text key={i} bold color="cyan">
        {part}
      </Text>
    ) : (
      part
    ),
  );
}

function crop(raw: string, width: number) {
  const value = clean(raw);
  if (width <= 0) return "";
  const size = stringWidth(value);
  if (size <= width) return value + " ".repeat(width - size);
  let result = "",
    used = 0;
  for (const char of value) {
    const w = stringWidth(char);
    if (used + w >= width) break;
    result += char;
    used += w;
  }
  return result + "…" + " ".repeat(width - used - 1);
}
function shorten(value: string, limit: number) {
  if (stringWidth(value) <= limit) return value;
  const prefix = crop(value, Math.min(12, Math.floor(limit / 2))).trimEnd();
  let tail = "";
  for (const char of Array.from(value).toReversed()) {
    if (stringWidth(prefix + char + tail) > limit) break;
    tail = char + tail;
  }
  return prefix + tail;
}

function wrap(lines: string[], width: number) {
  const out: string[] = [];
  for (const raw of lines) {
    let row = "",
      size = 0;
    for (const char of clean(raw)) {
      const w = stringWidth(char);
      if (size + w > width) {
        out.push(row);
        row = "";
        size = 0;
      }
      row += char;
      size += w;
    }
    out.push(row);
  }
  return out;
}
function windowStart(count: number, active: number, height: number) {
  return Math.max(0, Math.min(count - height, active - Math.floor(height / 2)));
}

function machineName(m: Machines, host: string) {
  return host === "+" ? "Add a peer…" : host || "This Mac · " + m.local;
}

function machinePage(m: Machines, height: number) {
  const limit = Math.max(0, Math.min(3, height - 7));
  const agents = m.agents.slice(0, limit);
  if (limit && m.agents.length > limit)
    agents[limit - 1] = "+" + (m.agents.length - limit + 1) + " more";
  const lines = height - 1 - (agents.length ? agents.length + 2 : 0);
  return { agents, lines };
}

type MachinePaneProps = {
  machines: Machines;
  cursor?: number;
  width: number;
  height: number;
  compact: boolean;
};

function MachinePane({ machines: m, cursor, width, height, compact }: MachinePaneProps) {
  const focused = cursor !== undefined;
  const active = m.hosts.indexOf(m.active);
  const room = width - (compact ? 0 : 3);
  const { agents, lines } = machinePage(m, height);
  const start = windowStart(m.hosts.length, cursor ?? active, lines);
  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="single"
      borderColor="gray"
      borderLeft={false}
      borderRight={!compact}
      borderTop={false}
      borderBottom={false}
      paddingRight={compact ? 0 : 1}
    >
      <Text bold color={focused ? "cyan" : undefined} dimColor={!focused}>
        MACHINES
      </Text>
      <Box height={lines} flexDirection="column">
        {m.hosts.slice(start, start + lines).map((host, i) => {
          const pointed = start + i === cursor;
          const current = host === m.active;
          return (
            <Text
              key={host}
              color={current || pointed ? "cyan" : undefined}
              bold={current}
              wrap="truncate-end"
            >
              {pointed ? "❯ " : "  "}
              {current ? "● " : "  "}
              {shorten(clean(machineName(m, host)), room - 4)}
            </Text>
          );
        })}
      </Box>
      {agents.length > 0 && (
        <>
          <Text dimColor>{"─".repeat(room)}</Text>
          <Text bold dimColor>
            TARGET AGENTS
          </Text>
          {agents.map((id, i) => (
            <Text key={i} wrap="truncate-end">
              {crop(id, room)}
            </Text>
          ))}
        </>
      )}
    </Box>
  );
}

function columnsFor(width: number, checked: boolean, item: Item) {
  const available = width - (checked ? 6 : 2);
  const tag = item.tag ? Math.min(15, Math.max(10, Math.floor(available * 0.22))) : 0;
  const meta =
    item.revisions && available >= 44
      ? 20
      : item.meta && available >= 51
        ? Math.min(34, Math.floor(available * 0.38))
        : 0;
  return { tag, meta, name: available - meta - tag };
}

type RowProps = {
  item: Item;
  active: boolean;
  checked?: boolean;
  width: number;
};

function Row({ item, active, checked, width }: RowProps) {
  const marker =
    checked === undefined ? "" : item.selectable ? (checked ? "[x] " : "[ ] ") : "  · ";
  const { tag, meta, name } = columnsFor(width, checked !== undefined, item);
  const revisions = item.revisions?.map((v) => crop(v, 10)).join("");
  return (
    <Text wrap="truncate-end">
      <Text bold color="cyan">
        {active ? "❯ " : "  "}
      </Text>
      <Text color={checked ? "green" : undefined} dimColor={!checked}>
        {marker}
      </Text>
      <Text bold={active} color={active ? "cyan" : undefined}>
        {crop(item.label, name)}
      </Text>
      {meta > 0 && <Text dimColor>{crop(revisions ?? item.meta ?? "", meta)}</Text>}
      <Text color={item.tone} dimColor={!item.tone}>
        {crop(item.tag ?? "", tag)}
      </Text>
    </Text>
  );
}
function railWidth(menu: Menu, width: number) {
  return width >= 100 && menu.machines ? 25 : 0;
}

function choicePage(menu: Menu, index: number, width: number, height: number) {
  const current = menu.items[index];
  const side = !!menu.split && width >= 100;
  const header = !!menu.machines && !!menu.selected && height >= 7 && width >= 50 && !!current;
  const bodyHeight = height - Number(header);
  const left = side ? Math.floor(width * 0.59) : width;
  const info = current?.details ?? [];
  const below =
    !side && info.length ? Math.min(header ? 4 : info.length + 1, 4, bodyHeight - 2) : 0;
  const lines = bodyHeight - below;

  return { current, side, header, left, info, below, lines };
}

type ChoicesProps = {
  focused: boolean;
  menu: Menu;
  index: number;
  selected: string[];
  width: number;
  height: number;
};

function Choices({ focused, menu, index, selected, width, height }: ChoicesProps) {
  const { current, side, header, left, info, below, lines } = choicePage(
    menu,
    index,
    width,
    height,
  );
  const start = windowStart(menu.items.length, index, lines);
  const detail = wrap(info, side ? width - left - 3 : width - 2);
  return (
    <Box height={height} flexDirection="row">
      <Box width={left} flexDirection="column">
        {header && current && (
          <Text dimColor>
            {"      " +
              crop("Skill", columnsFor(left, true, current).name) +
              "From      To        Action"}
          </Text>
        )}
        <Box height={lines} flexDirection="column">
          {!current && <Text dimColor>{menu.empty ?? "No entries"}</Text>}
          {menu.items.slice(start, start + lines).map((item, i) => (
            <Row
              key={item.id}
              item={item}
              active={focused && start + i === index}
              checked={menu.selected ? selected.includes(item.id) : undefined}
              width={left}
            />
          ))}
        </Box>
        {below > 0 && (
          <Box flexDirection="column">
            <Text dimColor>{"─".repeat(left)}</Text>
            {detail.slice(0, below - 1).map((line, i) => (
              <Text key={i} dimColor={i > 0} wrap="truncate-end">
                {line || " "}
              </Text>
            ))}
          </Box>
        )}
      </Box>
      {side && (
        <Box
          flexDirection="column"
          width={width - left}
          paddingLeft={1}
          borderStyle="single"
          borderColor="gray"
          borderTop={false}
          borderBottom={false}
          borderRight={false}
        >
          {detail.slice(0, height).map((line, i) => (
            <Text key={i} bold={i === 0} color={i === 0 ? "cyan" : undefined} wrap="truncate-end">
              {line || " "}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  );
}

type BrowserProps = {
  menu: Menu;
  width: number;
  height: number;
  index: number;
  selected: string[];
  machine?: number;
};

function Browser({ menu, width, height, index, selected, machine }: BrowserProps) {
  const rail = railWidth(menu, width);
  const wide = rail > 0;
  return (
    <Box flexDirection="row" height={height}>
      {menu.machines && (wide || machine !== undefined) && (
        <MachinePane
          machines={menu.machines}
          cursor={machine}
          width={rail || width}
          height={height}
          compact={!wide}
        />
      )}
      {(wide || machine === undefined) && (
        <Choices
          focused={machine === undefined}
          menu={menu}
          width={width - rail}
          height={height}
          index={index}
          selected={selected}
        />
      )}
    </Box>
  );
}

type WaitingProps = { screen: Extract<Screen, { kind: "busy" }> };

function Waiting({ screen }: WaitingProps) {
  const [seconds, setSeconds] = useState(0);
  // oxlint-disable-next-line chungwei/no-use-effect -- Synchronize the timer with the busy screen lifetime.
  useEffect(() => {
    const id = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <Text color="cyan">
      {clean(screen.title)}
      {seconds > 0 ? "  " + seconds + "s" : ""}
    </Text>
  );
}

function toggleSelection(marked: string[], ids: string[]) {
  return ids.every((id) => marked.includes(id))
    ? marked.filter((id) => !ids.includes(id))
    : [...new Set([...marked, ...ids])];
}

// Commands are separated by two or more spaces. Include the label in the hit area.
function footerKey(hint: string, x: number, width: number) {
  if (x === width - 1 && stringWidth(hint) > width) return;
  for (const match of hint.matchAll(/\S+(?: \S+)*/g)) {
    const start = stringWidth(hint.slice(0, match.index));
    if (x < start || x >= start + stringWidth(match[0])) continue;
    const key = shortcutPattern.exec(match[0])?.[1];
    if (key === "↑↓") return x === start ? "↑" : "↓";
    return key === "Tab / Esc" ? "Tab" : key;
  }
}

type FrameProps = { ui: Terminal; screen: Screen; scope: string };

function Frame({ ui, screen, scope }: FrameProps) {
  const { columns, rows } = useWindowSize();
  const width = Math.max(25, columns - 2),
    height = Math.max(4, rows - 8);

  const [frame, setFrame] = useState(() => ({
    machine: undefined as number | undefined,
    cursor:
      screen.kind === "menu"
        ? Math.max(
            0,
            screen.items.findIndex((i) => i.id === screen.focus),
          )
        : 0,
    selected: screen.kind === "menu" ? (screen.selected ?? []) : [],
    input: screen.kind === "prompt" ? (screen.initial ?? "") : "",
  }));
  // Ink may dispatch several keys before React commits a frame. A following
  // Enter must act on the cursor and selection from the preceding keystroke.
  const pending = useRef(frame);
  const { input, selected, machine } = frame;
  const machines = screen.kind === "menu" ? screen.machines : undefined;
  const lines = screen.kind === "text" ? wrap(screen.lines, width) : [];
  const max =
    screen.kind === "menu"
      ? Math.max(0, screen.items.length - 1)
      : Math.max(0, lines.length - height);
  const index = Math.min(max, frame.cursor);
  const choosing = machines && machine !== undefined;
  const hint = choosing
    ? "↑↓ move   Enter choose   Tab / Esc back   q quit"
    : screen.kind === "busy"
      ? screen.cancel
        ? "Esc cancel"
        : "Working · please wait"
      : (machines ? (width < 84 ? "Tab Macs  " : "Tab machines   ") : "") + screen.hint;
  useInput((value, key) => {
    if (ui.read().screen !== screen) return;
    const change = (patch: Partial<typeof frame>) => {
      pending.current = { ...pending.current, ...patch };
      setFrame(pending.current);
    };
    const { selected: marked, input: text } = pending.current;
    const cursor = Math.min(max, pending.current.cursor);
    const item = screen.kind === "menu" ? screen.items[cursor] : undefined;
    const answer = (action: string, id = item?.id) =>
      ui.answer({ key: action, id, selected: marked, text: text.trim() });
    const chooseHost = (host: string) => {
      if (host === machines?.active) return change({ machine: undefined });
      return ui.answer({ key: "machine", machine: host, id: item?.id, selected: marked });
    };
    const position = pending.current.machine;

    // Ink strips ESC and delivers each SGR mouse report as a single input.
    const mouse = /^\[<(\d+);(\d+);(\d+)([Mm])$/.exec(value);
    if (mouse) {
      const button = Number(mouse[1]);
      const x = Number(mouse[2]) - 2; // one-based coordinates, one column of padding
      const y = Number(mouse[3]) - 5; // four rows above the browser
      if (mouse[4] !== "M" || x < 0 || x >= width || columns < 27 || rows < 12) return;
      const wheel = button === 64 ? -1 : button === 65 ? 1 : 0;
      if (button !== 0 && !wheel) return;
      if (y === height + 1 && !wheel) {
        const shortcut = footerKey(hint, x, width);
        if (!shortcut || shortcut === "y") return; // writes require keyboard confirmation
        value = shortcut === "Space" ? " " : shortcut === "Ctrl+U" ? "u" : shortcut;
        key = {
          ...key,
          return: shortcut === "Enter",
          escape: shortcut === "Esc",
          tab: shortcut === "Tab",
          ctrl: shortcut === "Ctrl+U",
          upArrow: shortcut === "↑",
          downArrow: shortcut === "↓",
        };
      } else {
        if (y < 0 || y >= height) return;
        if (screen.kind === "menu") {
          const rail = railWidth(screen, width);
          if (machines && (x < rail || (!rail && position !== undefined))) {
            const { hosts, active } = machines;
            const current = position ?? hosts.indexOf(active);
            const page = machinePage(machines, height).lines;
            if (wheel)
              return change({ machine: Math.max(0, Math.min(hosts.length - 1, current + wheel)) });
            if (y < 1 || y > page || (rail && x >= rail - 2)) return;
            const host = hosts[windowStart(hosts.length, current, page) + y - 1];
            if (host !== undefined) chooseHost(host);
            return;
          }
          if (!wheel) {
            const page = choicePage(screen, index, width - rail, height);
            const row = y - Number(page.header);
            if (row < 0 || row >= page.lines || x - rail >= page.left) return;
            const next = windowStart(screen.items.length, index, page.lines) + row;
            const target = screen.items[next];
            if (!target) return;
            if (!screen.selected) return answer("enter", target.id);
            return change({
              machine: undefined,
              cursor: next,
              selected: target.selectable ? toggleSelection(marked, [target.id]) : marked,
            });
          }
        }
        if (wheel && (screen.kind === "menu" || screen.kind === "text"))
          change({ machine: undefined, cursor: Math.max(0, Math.min(max, cursor + wheel)) });
        return;
      }
    }
    const ctrlC = key.ctrl && value === "c";
    if (screen.kind === "busy") {
      if (ctrlC || key.escape) screen.cancel?.();
      return;
    }
    if (ctrlC) return answer("quit");
    if (machines && key.tab) {
      return change({
        machine: position === undefined ? machines.hosts.indexOf(machines.active) : undefined,
      });
    }
    if (machines && position !== undefined) {
      if (key.escape) return change({ machine: undefined });
      if (value === "q") return answer("quit");
      const host = machines.hosts[position];
      if (key.return && host !== undefined) return chooseHost(host);
      const n = machines.hosts.length;
      if (key.upArrow || value === "k") change({ machine: (position + n - 1) % n });
      if (key.downArrow || value === "j") change({ machine: (position + 1) % n });
      if (key.home || value === "g") change({ machine: 0 });
      if (key.end || value === "G") change({ machine: n - 1 });
      if (key.pageUp || key.pageDown) {
        const page = machinePage(machines, height).lines;
        change({
          machine: key.pageUp ? Math.max(0, position - page) : Math.min(n - 1, position + page),
        });
      }
      return;
    }
    if (key.escape) return answer("esc");
    if (key.return) return answer("enter");
    if (screen.kind === "prompt") {
      if (key.backspace || key.delete) change({ input: Array.from(text).slice(0, -1).join("") });
      else if (key.ctrl && value === "u") change({ input: "" });
      else if (!key.ctrl && !key.meta && !key.leftArrow && !key.rightArrow)
        change({ input: (text + value.replace(/[\p{Cc}\p{Cf}]/gu, "")).slice(0, 1024) });
      return;
    }
    if (value === "q") return answer("quit");
    if (key.upArrow || value === "k")
      return change({
        cursor: cursor === 0 && screen.kind === "menu" ? max : Math.max(0, cursor - 1),
      });
    if (key.downArrow || value === "j")
      return change({
        cursor: cursor === max && screen.kind === "menu" ? 0 : Math.min(max, cursor + 1),
      });
    if (key.pageUp || key.pageDown) {
      const page =
        screen.kind === "menu"
          ? choicePage(screen, cursor, width - railWidth(screen, width), height).lines
          : height;
      return change({
        cursor: key.pageUp ? Math.max(0, cursor - page) : Math.min(max, cursor + page),
      });
    }
    if (key.home || value === "g") return change({ cursor: 0 });
    if (key.end || value === "G") return change({ cursor: max });
    if (screen.kind === "menu" && screen.selected) {
      const toggle =
        value === " " && item?.selectable ? [item.id] : value === "x" ? screen.bulk : undefined;
      if (toggle)
        return change({
          selected: toggleSelection(marked, toggle),
        });
    }
    if (value.length === 1 && screen.actions?.includes(value)) answer(value);
  });
  const count =
    machines && machine !== undefined
      ? machine + 1 + "/" + machines.hosts.length
      : screen.kind === "menu" && screen.items.length
        ? (screen.selected ? selected.length + " selected  " : "") +
          (index + 1) +
          "/" +
          screen.items.length
        : screen.kind === "text" && max > 0
          ? index + 1 + "–" + (index + height) + " / " + lines.length
          : "";
  const note = choosing
    ? machineName(machines, machines.hosts[machine] ?? machines.active)
    : screen.kind === "busy"
      ? ""
      : screen.note;
  const tone = screen.kind === "busy" ? "cyan" : screen.tone;
  const prompt = Array.from(input)
    .slice(-Math.max(1, width - 4))
    .join("");
  return (
    <Box flexDirection="column" paddingX={1} width={columns} height={Math.max(11, rows - 1)}>
      <Box justifyContent="space-between">
        <Text bold color="cyan">
          skills-sync
        </Text>
        <Text dimColor wrap="truncate-start">
          {shorten(clean(scope), width - 13)}
        </Text>
      </Box>
      <Text dimColor>{"─".repeat(width)}</Text>
      <Box justifyContent="space-between">
        <Text bold color={tone} wrap="truncate-end">
          {screen.kind === "busy"
            ? "In progress"
            : shorten(clean(screen.title), Math.max(8, width - count.length - 1))}
        </Text>
        <Text dimColor>{count}</Text>
      </Box>
      <Text dimColor wrap="truncate-end">
        {shorten(clean(note ?? ""), width) || " "}
      </Text>
      <Box height={height} flexDirection="column">
        {screen.kind === "busy" ? (
          <Waiting screen={screen} />
        ) : screen.kind === "menu" ? (
          <Browser
            machine={machine}
            menu={screen}
            width={width}
            height={height}
            index={index}
            selected={selected}
          />
        ) : screen.kind === "prompt" ? (
          <>
            <Text wrap="truncate-start">
              <Text color="cyan">❯ </Text>
              {prompt}
              <Text inverse> </Text>
            </Text>
            {screen.lines?.map((s, i) => (
              <Text key={i} dimColor>
                {clean(s)}
              </Text>
            ))}
          </>
        ) : (
          lines.slice(index, index + height).map((line, i) => (
            <Text key={i} wrap="truncate-end">
              {screen.shortcuts ? shortcuts(line || " ") : line || " "}
            </Text>
          ))
        )}
      </Box>
      <Text dimColor>{"─".repeat(width)}</Text>
      <Text wrap="truncate-end">{shortcuts(hint)}</Text>
    </Box>
  );
}

type AppProps = { ui: Terminal };

export function App({ ui }: AppProps) {
  const view = useSyncExternalStore(ui.subscribe, ui.read, ui.read);
  const { suspendTerminal } = useApp();
  // oxlint-disable-next-line chungwei/no-use-effect -- Restore terminal mouse mode on unmount.
  useEffect(() => {
    const tracking = (enabled: boolean) => {
      if (!process.stdout.isTTY || process.env.TERM === "dumb") return;
      process.stdout.write(enabled ? "\x1b[?1006h\x1b[?1000h" : "\x1b[?1000l\x1b[?1006l");
    };
    let active = true;
    tracking(true);
    ui.setSuspend(async (job) => {
      tracking(false);
      try {
        await suspendTerminal(job);
      } finally {
        if (active) tracking(true);
      }
    });
    return () => {
      active = false;
      tracking(false);
      ui.setSuspend(undefined);
    };
  }, [ui, suspendTerminal]);
  return <Frame key={view.id} ui={ui} screen={view.screen} scope={view.scope} />;
}
