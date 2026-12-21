import { Ledger, ledger } from "./ledger.tsx";
import {
  Comparison,
  missingOn,
  comparisonPage,
  comparisonTabAt,
  comparisonTabs,
  actionMenu,
  ActionDialog,
  Panel,
  Navigation,
  geometry,
  windowStart,
} from "./panes.tsx";
import { crop, shorten, wrap } from "./text.ts";
import { canRepair } from "../skills/repair.ts";
import { SkillPane, openTab, skillPage, tabAt, tabs, type Inspection } from "./inspector.tsx";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Box, Text, useApp, useInput, useWindowSize } from "ink";
import stringWidth from "string-width";
import { clean } from "../common.ts";
import type { Item, Machines, Menu, Screen, Terminal } from "./terminal.ts";

// Shortcut labels start a column. Preserve the spaces so styling never
// changes wrapping, alignment or the number of visible commands.
const shortcutPattern =
  /(?:^|(?<=  ))(↑↓ or j\/k|PgUp \/ PgDn|Tab \/ Esc|[a-z] \/ [A-Z]|↑↓|Tab|Enter|Space|Esc|Ctrl\+U|[a-zA-Z/?+])(?= |$)/;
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

function machineName(m: Machines, host: string) {
  return host === "+"
    ? "Add a peer…"
    : (m.labels?.[host] ?? host) +
        (host && m.labels?.[host] === host ? "" : " · " + (host || m.local));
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
  missing?: number;
  width: number;
};

function Row({ item, active, checked, width, missing }: RowProps) {
  const marker =
    checked === undefined ? "" : item.selectable ? (checked ? "[x] " : "[ ] ") : "  · ";
  const count = missing ? "−" + missing + " " : "";
  const { tag, meta, name } = columnsFor(width - stringWidth(count), checked !== undefined, item);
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
        {item.skill ? crop(shorten(clean(item.label), name), name) : crop(item.label, name)}
      </Text>
      {meta > 0 && <Text dimColor>{crop(revisions ?? item.meta ?? "", meta)}</Text>}
      <Text color="magenta">{count}</Text>
      <Text color={item.tone} dimColor={!item.tone}>
        {crop(item.tag ?? "", tag)}
      </Text>
    </Text>
  );
}
function choicePage(menu: Menu, index: number, width: number, height: number) {
  const current = menu.items[index];
  const side = !!menu.split && width >= 100;
  const header = !!menu.comparison && !!menu.selected && height >= 7 && width >= 50 && !!current;
  const bodyHeight = height - Number(header);
  const left = side ? Math.floor(width * 0.59) : width;
  const info = current?.details ?? [];
  const absent = current && missingOn(menu, current.id);
  const detail = absent ? [absent, ...info] : info;
  const below =
    !side && detail.length ? Math.min(header ? 4 : detail.length + 1, 4, bodyHeight - 2) : 0;
  const lines = bodyHeight - below;

  return { current, side, header, left, info: detail, below, lines };
}

type ChoicesProps = {
  menu: Menu;
  index: number;
  selected: string[];
  width: number;
  height: number;
};

function Choices({ menu, index, selected, width, height }: ChoicesProps) {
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
              missing={menu.absent?.(item.id)?.length}
              active={start + i === index}
              checked={menu.selected ? selected.includes(item.id) : undefined}
              width={left}
            />
          ))}
        </Box>
        {below > 0 && (
          <Box flexDirection="column">
            <Text dimColor>{"─".repeat(left)}</Text>
            {detail.slice(0, below - 1).map((line, i) => (
              <Text
                key={i}

                dimColor={i > 0}
                wrap="truncate-end"
              >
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
            <Text
              key={i}
              bold={i === 0}
              color={i === 0 ? "cyan" : undefined}
              dimColor={i !== 0}
              wrap="truncate-end"
            >
              {line || " "}
            </Text>
          ))}
        </Box>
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
  const next = new Set(marked);
  if (ids.every((id) => next.has(id))) {
    for (const id of ids) next.delete(id);
  } else {
    for (const id of ids) next.add(id);
  }
  return [...next];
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

type FrameProps = {
  ui: Terminal;
  screen: Screen;
  scope: string;
  covered?: boolean;
  overlay?: boolean;
};

function Frame({ ui, screen, scope, covered = false, overlay = false }: FrameProps) {
  const { columns, rows } = useWindowSize();
  const width = Math.max(25, columns - 2),
    height = Math.max(4, rows - 8);

  const [frame, setFrame] = useState(() => ({
    comparisonTab: 0,
    offset: 0,
    action: undefined as number | undefined,
    inspection: undefined as Inspection | undefined,
    machine: undefined as number | undefined,
    cursor:
      screen.kind === "menu"
        ? Math.max(
            0,
            screen.items.findIndex((i) => i.id === screen.focus),
          )
        : 0,
    selected: screen.kind === "menu" ? (screen.selected ?? []) : [],
    input:
      screen.kind === "prompt"
        ? (screen.initial ?? "")
        : screen.kind === "menu" && screen.filtering
          ? (screen.query ?? "")
          : "",
  }));
  // Ink may dispatch several keys before React commits a frame. A following
  // Enter must act on the cursor and selection from the preceding keystroke.
  const pending = useRef(frame);
  const { input, selected, machine } = frame;
  const machines = screen.kind === "menu" ? screen.machines : undefined;
  const grid =
    screen.kind === "menu" && screen.comparison && width >= 68 && height >= 9
      ? geometry(width, height, screen)
      : undefined;
  const available = overlay && width >= 48 ? width - (width >= 76 ? 8 : 4) : width;
  const dialogWidth =
    screen.kind === "menu"
      ? Math.min(overlay ? 108 : width, available)
      : Math.min(screen.kind === "busy" ? 56 : 78, available);
  const left = Math.floor((width - dialogWidth) / 2);
  const inner = dialogWidth - 4;
  const options =
    overlay && (screen.kind !== "busy" || screen.cancel)
      ? wrap([screen.kind === "busy" ? "Esc cancel" : screen.hint], inner).slice(
          0,
          Math.min(3, height - 2),
        )
      : [];
  const noteLine = overlay && screen.kind !== "busy" && screen.note && height >= 7 ? 1 : 0;
  const room = height - options.length - noteLine;
  const lines = useMemo(
    () => (screen.kind === "text" ? wrap(screen.lines, inner) : []),
    [screen, inner],
  );
  const visible =
    overlay && screen.kind === "menu"
      ? Math.min(
          room,
          Math.max(1, screen.items.length) +
            (screen.items.some((item) => item.details?.length) ? 4 : 0),
        )
      : room;
  const bodyHeight =
    screen.kind === "text"
      ? Math.min(room, Math.max(1, lines.length))
      : screen.kind === "busy"
        ? Math.min(room, Math.max(2, wrap([screen.title + "  00s"], inner).length))
        : screen.kind === "prompt"
          ? Math.min(room, 3 + (screen.lines?.length ?? 0))
          : visible;
  const panelHeight = bodyHeight + options.length + noteLine;
  const top = Math.floor((height - panelHeight) / 2);
  const contentTop = top + noteLine;

  const max =
    screen.kind === "menu"
      ? Math.max(0, screen.items.length - 1)
      : Math.max(0, lines.length - visible);
  const index = Math.min(max, frame.cursor);
  const choosing = machines && machine !== undefined;
  const list =
    screen.kind === "menu" && screen.inventory && !frame.inspection && !choosing
      ? ledger(screen, width, Math.max(11, rows - 1), index, selected, input, covered)
      : undefined;
  const wide = width >= 58 && height >= 9;

  function pageFor(cursor: number, inspection?: Inspection) {
    if (screen.kind !== "menu") return;
    const skill = screen.items[cursor]?.skill;
    if (!skill || !inspection) return;
    return skillPage(skill, screen, inspection, inner, height, 0);
  }
  const detailPage = pageFor(index, frame.inspection);
  const inspecting = detailPage?.inspection;
  const actions =
    wide && detailPage && frame.action !== undefined
      ? actionMenu(width, height, canRepair(detailPage.skill))
      : undefined;
  const hint = actions
    ? "↑↓ move   Enter choose   Esc back"
    : inspecting
      ? detailPage.picking
        ? "Space select  x all  Enter review  Esc back"
        : canRepair(detailPage.skill)
          ? "m repair commit   c check   u update   r remove   Esc back"
          : "c check   u update   r remove   f follow upstream   Esc back"
      : choosing
        ? "↑↓ move   Enter choose   " +
          (screen.kind === "menu" && screen.inventory ? "M manage   " : "") +
          "Tab / Esc back   q quit"
        : screen.kind === "busy"
          ? screen.cancel
            ? "Esc cancel"
            : "Working · please wait"
          : (machines ? (width < 84 ? "Tab Macs  " : "Tab machines   ") : "") + screen.hint;
  useInput(
    (value, key) => {
      if (ui.read().screen !== screen) return;
      const change = (patch: Partial<typeof frame>) => {
        if (patch.cursor !== undefined || patch.comparisonTab !== undefined) patch.offset = 0;
        pending.current = { ...pending.current, ...patch };
        setFrame(pending.current);
      };
      const { selected: marked, input: text } = pending.current;
      const cursor = Math.min(max, pending.current.cursor);
      const item = screen.kind === "menu" ? screen.items[cursor] : undefined;
      const answer = (action: string, id = item?.id) =>
        ui.answer({
          key: action,
          id,
          selected: pending.current.inspection ? [] : marked,
          text: text.trim(),
        });
      const chooseHost = (host: string) => {
        if (host === machines?.active) return change({ machine: undefined });
        return ui.answer({ key: "machine", machine: host, id: item?.id, selected: marked });
      };
      const scrollComparison = (delta: number) => {
        if (!grid || screen.kind !== "menu") return;
        const page = comparisonPage(
          screen,
          cursor,
          pending.current.comparisonTab,
          width - grid.left,
          height,
        );
        change({
          offset: Math.max(
            0,
            Math.min(page.max, Math.min(page.max, pending.current.offset) + delta),
          ),
        });
      };
      const position = pending.current.machine;
      const inspection = pending.current.inspection;
      const current = pageFor(cursor, inspection);
      const inspect = (tab: number) => {
        if (tab !== inspection?.tab)
          change({
            inspection: { ...openTab(tab), marked: inspection?.marked ?? [] },
            machine: undefined,
          });
      };
      const mark = (host: string, offset: number) => {
        if (inspection)
          change({
            inspection: {
              ...inspection,
              offset,
              marked: toggleSelection(inspection.marked, [host]),
            },
          });
      };
      const scroll = (delta: number) => {
        if (current && inspection)
          change({
            inspection: {
              ...inspection,
              offset: Math.max(0, Math.min(current.max, current.offset + delta)),
            },
          });
      };

      // Ink strips ESC and delivers each SGR mouse report as a single input.
      const mouse = /^\[<(\d+);(\d+);(\d+)([Mm])$/.exec(value);
      if (screen.kind === "menu" && screen.filtering) {
        if (key.ctrl && value === "c") return answer("quit");
        if (key.escape || key.return) return answer(key.escape ? "esc" : "enter");
        if (mouse) return;
        if (key.backspace || key.delete)
          return change({ input: Array.from(text).slice(0, -1).join("") });
        if (key.ctrl && value === "u") return change({ input: "" });
        if (
          !key.ctrl &&
          !key.meta &&
          !key.leftArrow &&
          !key.rightArrow &&
          !key.upArrow &&
          !key.downArrow
        )
          change({ input: (text + value.replace(/[\p{Cc}\p{Cf}]/gu, "")).slice(0, 1024) });
        return;
      }
      if (list && mouse && screen.kind === "menu") {
        if (mouse[4] !== "M") return;
        const button = Number(mouse[1]);
        const x = Number(mouse[2]) - 2,
          y = Number(mouse[3]) - 1;
        if (button === 64 || button === 65)
          return change({ cursor: Math.min(max, Math.max(0, cursor + (button === 64 ? -1 : 1))) });
        if (button !== 0) return;
        const target = list.hits.find((h) => h.row === y && x >= h.start && x < h.end)?.key;
        if (!target) return;
        if (target.startsWith("host:")) return chooseHost(target.slice(5));
        if (target.startsWith("row:")) {
          const next = Number(target.slice(4)),
            row = screen.items[next];
          if (row?.selectable)
            change({ cursor: next, selected: toggleSelection(marked, [row.id]) });
          return;
        }
        if (target === "Tab" && machines)
          return change({ machine: machines.hosts.indexOf(machines.active) });
        if (target === "x" || target === " ")
          return change({
            selected: toggleSelection(
              marked,
              target === "x" ? (screen.bulk ?? []) : item ? [item.id] : [],
            ),
          });
        if (target === "enter" && item?.skill && !marked.length) return inspect(0);
        return answer(target === "enter" && marked.length ? "batch" : target);
      }
      const focus = pending.current.action;
      if (wide && current && focus !== undefined) {
        const menu = actionMenu(width, height, canRepair(current.skill));
        const move = (delta: number) =>
          change({ action: (focus + delta + menu.entries.length) % menu.entries.length });
        if (key.escape) return change({ action: undefined });
        if (value === "q" || (key.ctrl && value === "c")) return answer("quit");
        if (key.upArrow || value === "k") return move(-1);
        if (key.downArrow || value === "j") return move(1);
        let command = key.return ? menu.entries[focus]?.[0] : value;
        if (mouse) {
          if (mouse[4] !== "M") return;
          const button = Number(mouse[1]);
          if (button === 64 || button === 65) return move(button === 64 ? -1 : 1);
          if (button !== 0) return;
          const x = Number(mouse[2]) - 2;
          const y = Number(mouse[3]) - 5;
          if (y === menu.y + menu.entries.length) {
            const shortcut = footerKey(menu.hint, x - menu.x - 2, menu.width - 4);
            if (shortcut === "Esc") return change({ action: undefined });
            if (shortcut === "↑" || shortcut === "↓") return move(shortcut === "↑" ? -1 : 1);
            if (shortcut !== "Enter") return;
            command = menu.entries[focus]?.[0];
          } else {
            if (x < menu.x + 2 || x >= menu.x + menu.width - 2) return;
            command = menu.entries[y - menu.y]?.[0];
          }
        }
        if (!command || !menu.entries.some((entry) => entry[0] === command)) return;
        change({ action: undefined });
        if (command === "p" || command === "s") return inspect(command === "p" ? 1 : 2);
        return answer(command);
      }
      if (!wide && focus !== undefined) change({ action: undefined });
      if (mouse) {
        const button = Number(mouse[1]);
        const x = Number(mouse[2]) - 2; // one-based coordinates, one column of padding
        const y = Number(mouse[3]) - 5; // four rows above the browser
        if (mouse[4] !== "M" || x < 0 || x >= width || columns < 27 || rows < 12) return;
        const wheel = button === 64 ? -1 : button === 65 ? 1 : 0;
        if (button !== 0 && !wheel) return;
        const optionRow = y - contentTop - bodyHeight;
        if (
          !wheel &&
          ((!overlay && y === height + 1) || (optionRow >= 0 && optionRow < options.length))
        ) {
          const shortcut = overlay
            ? footerKey(options[optionRow] ?? "", x - left - 2, inner)
            : footerKey(hint, x, width);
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
          if (y < contentTop || y >= contentTop + bodyHeight || x < left || x >= left + dialogWidth)
            return;
          if (screen.kind === "menu") {
            if (current && (grid || position === undefined) && x >= current.left) {
              if (wheel) {
                if (inspection) scroll(wheel);
                else if (current.max)
                  change({
                    inspection: { ...openTab(), offset: wheel > 0 ? 1 : 0 },
                    machine: undefined,
                  });
                return;
              }
              if (y === 0) {
                const tab = tabAt(x - current.left - 2, current.room);
                if (tab !== undefined) inspect(tab);
              } else if (current.picking && y >= 3 + current.gap) {
                const row = current.start + y - 3 - current.gap;
                const host = current.peers[row];
                if (host) mark(host, row);
              } else if (!inspection) inspect(0);
              return;
            }
            if (grid) {
              if (screen.comparison && x >= grid.left) {
                if (wheel) return scrollComparison(wheel);
                const tab = comparisonTabAt(x - grid.left - 2);
                if (y === 0 && tab !== undefined)
                  change({ comparisonTab: tab, machine: undefined });
                return;
              }
              if (x >= grid.left - 2 || x === 0) return;
              if (machines && y < grid.machines) {
                const pos = position ?? machines.hosts.indexOf(machines.active);
                if (wheel)
                  return change({
                    inspection: undefined,
                    machine: Math.max(0, Math.min(machines.hosts.length - 1, pos + wheel)),
                  });
                const host =
                  machines.hosts[windowStart(machines.hosts.length, pos, grid.machines) + y];
                if (host !== undefined) chooseHost(host);
                return;
              }
              if (y < grid.top) return;
              if (!wheel) {
                const next = windowStart(screen.items.length, index, grid.skills) + y - grid.top;
                const target = screen.items[next];
                if (target)
                  change({
                    cursor: next,
                    machine: undefined,
                    selected: target.selectable ? toggleSelection(marked, [target.id]) : marked,
                  });
                return;
              }
            }
            if (!grid && machines && position !== undefined) {
              const { hosts, active } = machines;
              const hostIndex = position ?? hosts.indexOf(active);
              const page = height;
              if (wheel)
                return change({
                  inspection: undefined,
                  machine: Math.max(0, Math.min(hosts.length - 1, hostIndex + wheel)),
                });
              if (x < 2 || x >= width - 2) return;
              const host = hosts[windowStart(hosts.length, hostIndex, page) + y];
              if (host !== undefined) chooseHost(host);
              return;
            }
            if (!wheel) {
              const page = choicePage(screen, index, inner, visible);
              const row = y - contentTop - Number(page.header);
              if (row < 0 || row >= page.lines || x < left + 2 || x - left - 2 >= page.left) return;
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
            change({
              inspection: undefined,
              machine: undefined,
              cursor: Math.max(0, Math.min(max, cursor + wheel)),
            });
          return;
        }
      }
      const ctrlC = key.ctrl && value === "c";
      if (screen.kind === "busy") {
        if (ctrlC || key.escape) screen.cancel?.();
        return;
      }
      if (ctrlC) return answer("quit");
      if (inspection && current) {
        if (key.escape) return change({ inspection: undefined });
        if (key.tab && machines)
          return change({
            inspection: undefined,
            machine: machines.hosts.indexOf(machines.active),
          });
        if (value === "q") return answer("quit");
        if (key.leftArrow || key.rightArrow)
          return inspect((inspection.tab + (key.leftArrow ? -1 : 1) + tabs.length) % tabs.length);
        const tab = tabs.findIndex((label) => value === label[0]);
        if (tab >= 0) return inspect(tab);
        if (key.upArrow || value === "k") return scroll(-1);
        if (key.downArrow || value === "j") return scroll(1);
        if (key.pageUp || key.pageDown) return scroll(key.pageUp ? -current.size : current.size);
        if (key.home || value === "g") return scroll(-current.max);
        if (key.end || value === "G") return scroll(current.max);
        if (current.picking) {
          const host = current.peers[current.offset];
          if (value === " " && host) return mark(host, current.offset);
          if (value === "x")
            return change({
              inspection: {
                ...inspection,
                marked: toggleSelection(inspection.marked, current.peers),
              },
            });
          if (key.return && inspection.marked.length)
            ui.answer({ key: "push", id: item?.id, selected: inspection.marked });
          return;
        }
        if (key.return) return change(wide ? { action: 0 } : { inspection: undefined });
        if (value.length === 1 && (canRepair(current.skill) ? "curfm" : "curf").includes(value))
          answer(value);
        return;
      }
      if (
        screen.kind === "menu" &&
        screen.inventory &&
        position === undefined &&
        marked.length &&
        key.return
      )
        return answer("batch");
      if (item?.skill && position === undefined && (key.return || key.rightArrow || value === "o"))
        return inspect(0);
      if (machines && key.tab) {
        return change({
          machine: position === undefined ? machines.hosts.indexOf(machines.active) : undefined,
        });
      }
      if (machines && position !== undefined) {
        if (key.escape) return change({ machine: undefined });
        if (value === "q") return answer("quit");
        const host = machines.hosts[position];
        if (
          value === "M" &&
          host !== undefined &&
          host !== "+" &&
          screen.kind === "menu" &&
          screen.inventory
        )
          return ui.answer({ key: "M", machine: host, selected: marked, id: item?.id });
        if (key.return && host !== undefined) return chooseHost(host);
        const n = machines.hosts.length;
        if (key.upArrow || key.leftArrow || value === "k")
          change({ machine: (position + n - 1) % n });
        if (key.downArrow || key.rightArrow || value === "j")
          change({ machine: (position + 1) % n });
        if (key.home || value === "g") change({ machine: 0 });
        if (key.end || value === "G") change({ machine: n - 1 });
        if (key.pageUp || key.pageDown) {
          const page = grid?.machines ?? Math.min(5, height);
          change({
            machine: key.pageUp ? Math.max(0, position - page) : Math.min(n - 1, position + page),
          });
        }
        return;
      }
      if (grid && screen.kind === "menu" && screen.comparison) {
        if (key.leftArrow || key.rightArrow)
          return change({
            comparisonTab: (pending.current.comparisonTab + (key.leftArrow ? 2 : 1)) % 3,
          });
        if (value === "J" || value === "K") return scrollComparison(value === "J" ? 1 : -1);
        const tab = comparisonTabs.findIndex((label) => label[0] === value);
        if (tab >= 0) return change({ comparisonTab: tab });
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
            ? (list?.page ?? grid?.skills ?? choicePage(screen, cursor, inner, visible).lines)
            : visible;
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
    },
    { isActive: !covered },
  );
  const count =
    inspecting && detailPage.picking
      ? inspecting.marked.length + " selected"
      : machines && machine !== undefined
        ? machine + 1 + "/" + machines.hosts.length
        : screen.kind === "menu" && screen.items.length
          ? (screen.selected ? selected.length + " selected  " : "") +
            (index + 1) +
            "/" +
            screen.items.length
          : screen.kind === "text" && max > 0
            ? index + 1 + "–" + (index + visible) + " / " + lines.length
            : "";

  const note = actions
    ? "Choose an action for " + detailPage?.skill.name
    : inspecting
      ? detailPage.picking
        ? detailPage.peers[detailPage.offset]
        : wide
          ? "← → switch tabs   ↑↓ scroll   Enter actions   Esc back"
          : "← → switch tabs   ↑↓ scroll   Esc back"
      : choosing
        ? machineName(machines, machines.hosts[machine] ?? machines.active)
        : screen.kind === "busy"
          ? ""
          : screen.note;

  const prompt = Array.from(input)
    .slice(-Math.max(1, inner - 4))
    .join("");
  if (list) return <Ledger view={list} width={width} height={Math.max(11, rows - 1)} />;
  if (grid && screen.kind === "menu")
    return (
      <Box flexDirection="column" paddingX={1} width={columns} height={rows - 1}>
        <Box justifyContent="space-between">
          <Text bold color="cyan">
            skills-sync <Text dimColor>/ {shorten(clean(screen.title), width - 16)}</Text>
          </Text>
        </Box>
        <Text> </Text>
        <Text dimColor>{!covered && shorten(clean(note ?? ""), width - count.length - 3)}</Text>
        <Box height={height + 2}>
          <Navigation
            selected={selected}
            grid={grid}
            menu={screen}
            index={index}
            machine={machine}
          />
          <Comparison
            menu={screen}
            index={index}
            selected={selected}
            tab={frame.comparisonTab}
            offset={frame.offset}
            width={width - grid.left}
            height={height}
          />
        </Box>
        <Text wrap="truncate-end">{covered || actions ? " " : shortcuts(hint)}</Text>
      </Box>
    );
  const title = choosing
    ? "MACHINES"
    : inspecting
      ? "Skill details"
      : screen.kind === "busy"
        ? "In progress"
        : screen.title;
  const panel = (
    <Panel
      dialog={overlay}
      active
      title={title}
      width={dialogWidth}
      height={panelHeight + 2}
      counter={count}
    >
      {noteLine === 1 && (
        <Text dimColor wrap="truncate-end">
          {clean(note ?? "")}
        </Text>
      )}
      <Box flexDirection="column" height={bodyHeight} overflow="hidden">
        {screen.kind === "busy" ? (
          <Waiting screen={screen} />
        ) : screen.kind === "menu" ? (
          choosing ? (
            machines.hosts
              .slice(
                windowStart(machines.hosts.length, machine, height),
                windowStart(machines.hosts.length, machine, height) + height,
              )
              .map((host) => (
                <Text key={host} color={host === machines.hosts[machine] ? "cyan" : undefined}>
                  {host === machines.hosts[machine] ? "❯ " : "  "}
                  {host === machines.active ? "● " : "  "}
                  {shorten(clean(machineName(machines, host)), inner - 4)}
                </Text>
              ))
          ) : detailPage ? (
            <SkillPane page={detailPage} height={height} />
          ) : (
            <Choices
              menu={screen}
              width={inner}
              height={visible}
              index={index}
              selected={selected}
            />
          )
        ) : screen.kind === "prompt" ? (
          <>
            <Text wrap="truncate-start">
              <Text color="cyan">❯ </Text>
              {prompt}
              <Text inverse> </Text>
            </Text>
            {screen.lines?.slice(0, bodyHeight - 1).map((line, i) => (
              <Text key={i} dimColor wrap="truncate-end">
                {clean(line)}
              </Text>
            ))}
          </>
        ) : (
          lines.slice(index, index + bodyHeight).map((line, i) => (
            <Text key={i} wrap="truncate-end">
              {screen.shortcuts ? shortcuts(line || " ") : line || " "}
            </Text>
          ))
        )}
      </Box>
      {options.map((line, i) => (
        <Text key={"hint" + i} wrap="truncate-end">
          {shortcuts(line)}
        </Text>
      ))}
    </Panel>
  );
  const message = (
    <Text dimColor wrap="truncate-end">
      {covered ? " " : shorten(clean(note ?? ""), width) || " "}
    </Text>
  );
  const footer = <Text wrap="truncate-end">{covered || actions ? " " : shortcuts(hint)}</Text>;
  if (overlay)
    return (
      <>
        <Box position="absolute" left={left + 1} top={top + 3}>
          {panel}
        </Box>
      </>
    );
  return (
    <Box flexDirection="column" paddingX={1} width={columns} height={Math.max(11, rows - 1)}>
      <Box justifyContent="space-between">
        <Text bold color="cyan">
          skills-sync
        </Text>
        <Text dimColor>{shorten(clean(scope), width - 13)}</Text>
      </Box>
      <Text> </Text>
      {message}
      <Box height={height + 2} alignItems="center" justifyContent="center">
        {panel}
        {actions && detailPage && (
          <ActionDialog menu={actions} cursor={frame.action ?? 0} name={detailPage.skill.name} />
        )}
      </Box>
      {footer}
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
  const base = view.background ?? view;
  return (
    <Box flexDirection="column">
      <Frame
        key={base.id}
        ui={ui}
        screen={base.screen}
        scope={base.scope}
        covered={!!view.background}
      />
      {view.background && (
        <Frame key={view.id} ui={ui} screen={view.screen} scope={view.scope} overlay />
      )}
    </Box>
  );
}
