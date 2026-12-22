import { Box, Text } from "ink";
import stringWidth from "string-width";
import { clean } from "../common.ts";
import type { Menu, Item } from "./terminal.ts";
import { crop, shorten, wrap } from "./text.ts";
import { missingOn, windowStart } from "./panes.tsx";

// Leave foreground and background to the terminal so profile changes apply live.
type Cell = {
  text: string;
  color?: string;
  inverse?: boolean;
  key?: string;
  bold?: boolean;
  underline?: boolean;
};
type Hit = { row: number; start: number; end: number; key: string };
const size = (cells: Cell[]) => cells.reduce((n, c) => n + stringWidth(c.text), 0);
const cell = (text: string, color?: string, key?: string): Cell => ({ text, color, key });
const button = (text: string, key: string, primary = false): Cell => ({
  text: " " + text + " ",
  key,
  color: "cyan",
  inverse: primary,
  bold: primary,
});
const gap = cell("  ");
const mark = (checked: boolean) => (checked ? "[×]" : "[ ]");
export function matches(items: Item[], query: string) {
  if (!query) return items;
  const needle = query.toLowerCase();
  return items.filter(({ label, meta, tag, skill }) =>
    [
      label,
      meta,
      tag,
      skill?.status,
      ...(skill?.agents ?? []),
      ...(skill?.targets.map((t) => t.agent) ?? []),
    ]
      .join(" ")
      .toLowerCase()
      .includes(needle),
  );
}

export const comparisonTabs = ["o Overview", "v Revisions", "t Agents"];
type Detail = { tab: number; offset: number };

// The same cell measurements drive the terminal output and the mouse targets.
export function ledger(
  menu: Menu,
  width: number,
  height: number,
  cursor: number,
  selected: string[],
  input: string,
  covered: boolean,
  detail: Detail,
) {
  const lines: Cell[][] = [],
    hits: Hit[] = [];
  const add = (...cells: Cell[]) => {
    let x = 0;
    const row: Cell[] = [];
    for (const c of cells) {
      if (x >= width) break;
      const text = shorten(c.text, width - x);
      const end = x + stringWidth(text);
      if (c.key) hits.push({ row: lines.length, start: x, end, key: c.key });
      row.push({ ...c, text });
      x = end;
    }
    lines.push(row);
  };
  const spread = (a: Cell[], b: Cell[]) =>
    add(...a, cell(" ".repeat(Math.max(1, width - size(a) - size(b)))), ...b);
  const machines = menu.machines,
    host = machines?.active ?? "";
  const title = clean(menu.machineTitle ?? "Project");
  const short = height < 16;
  const logo = { ...cell(width < 35 ? "⇄" : "⇄ Skills Sync", "cyan"), bold: true };
  const tabs: Cell[] = [];
  if (machines) {
    const saved = machines.hosts.filter((h) => h !== "+");
    const addMac = cell(width < 49 ? "+ Mac" : "+ Add machine", "cyan", "host:+");
    const limit = width - size([logo, gap, addMac, gap]);
    const tab = (h: string): Cell => ({
      ...cell(
        (h === host ? "● " : "") +
          shorten(clean(machines.labels?.[h] ?? h), Math.max(4, Math.min(22, limit - 2))),
        h === host ? "cyan" : undefined,
        "host:" + h,
      ),
      underline: h === host,
      bold: h === host,
    });
    for (const h of saved) tabs.push(tab(h), gap);
    if (size(tabs) > limit) {
      const more = cell(" ▾ " + saved.length, "cyan", "Tab");
      tabs.splice(
        0,
        tabs.length,
        {
          ...tab(host),
          text: shorten(tab(host).text, Math.max(0, limit - size([more]))),
          key: "Tab",
        },
        more,
        gap,
      );
    }
    if (machines.hosts.includes("+")) tabs.push(addMac);
  }
  spread([logo], tabs.length ? tabs : [cell("p  Switch scope", "cyan", "p")]);
  add(cell("─".repeat(width), "gray"));
  if (!short) add();
  const visible = menu.filtering ? matches(menu.items, input) : menu.items;
  const index = menu.filtering
    ? Math.max(
        0,
        visible.findIndex((i) => i.id === menu.focus),
      )
    : cursor;
  const marked = new Set(selected);
  const sync = menu.comparison;
  const showRevisions = width >= 58;
  const nameRoomSync = width - 9 - 10 - (showRevisions ? 20 : 0);
  if (sync) {
    const routeRoom = width - 10;
    const fromRoom = Math.max(Math.floor(routeRoom / 2), routeRoom - stringWidth(sync.to));
    const from = shorten(clean(sync.from), fromRoom);
    const to = shorten(clean(sync.to), routeRoom - stringWidth(from));
    add({ ...cell(sync.direction + " · " + from + " → " + to), bold: true });
    // Reserve a scrollable detail line even on a twelve-row terminal.
    if (height > 11)
      add(
        cell(
          crop(
            menu.filtering ? "Filter comparison · Hidden marks clear on apply" : (menu.note ?? ""),
            width,
          ),
        ),
      );
    if (menu.filtering) add(cell("Enter apply   Esc cancel", "cyan"));
    else if (covered) add();
    else {
      const controls = [
        button("d reverse", "d"),
        gap,
        button("Enter review", "enter", !!selected.length),
      ];
      if (width >= 62)
        spread(
          [
            cell("Space mark", "cyan", " "),
            gap,
            cell("x bulk", "cyan", "x"),
            gap,
            cell("Esc back", "cyan", "esc"),
          ],
          controls,
        );
      else if (width >= 39) spread([cell("Space mark", "cyan", " ")], controls);
      else add(cell("d flip", "cyan", "d"), gap, cell("Enter review", "cyan", "enter"));
    }
    const bulk = menu.filtering
      ? visible.filter((i) => i.tag === "install" || i.tag === "repair").map((i) => i.id)
      : (menu.bulk ?? []);
    const checked = bulk.length > 0 && bulk.every((id) => marked.has(id));
    const select = cell(
      mark(checked) + (width >= 55 ? " Installs & repairs" : ""),
      bulk.length ? "cyan" : "gray",
      "x",
    );
    spread(
      [select, gap, cell(selected.length + " selected", "cyan")],
      [
        button(
          menu.filtering
            ? "/ " + shorten(input + "▌", Math.max(3, width - size([select]) - 21))
            : menu.query
              ? "/ " + shorten(menu.query, Math.max(4, width - size([select]) - 21))
              : "/ Filter",
          "/",
        ),
      ],
    );
    if (!short)
      add(
        cell(
          "       " +
            crop("Skill", nameRoomSync) +
            (showRevisions ? "From      To        " : "") +
            "Action",
          "gray",
        ),
      );
  } else {
    const manage = machines ? cell(host ? "Manage…" : "Edit label", "cyan", "M") : undefined;
    const tools = [
      button(width < 32 ? "+" : width < 48 ? "+ Add" : "+ Add skills", "a"),
      cell(" "),
      ...(machines
        ? [button(width < 32 ? "↓" : width < 48 ? "↓ From" : "↓ Sync from…", "S"), cell(" ")]
        : []),
      button("↑ Update all", "U", true),
    ];
    const stacked = width < 74;
    const nameRoom = width - (stacked ? 0 : size(tools) + 2) - (manage ? size([manage, gap]) : 0);
    const heading = [
      { ...cell(shorten(title, Math.max(5, nameRoom))), bold: true },
      ...(manage ? [gap, manage] : []),
    ];
    if (stacked) add(...heading);
    else spread(heading, tools);
    const sub = menu.summary ?? "";
    add(cell(crop(sub, width)));
    if (stacked) add(...tools);
    if (!short) add();
    const keys = selected.length ? "Enter actions" : "Enter inspect";
    if (menu.filtering) add(cell("Filter installed skills   Enter apply   Esc cancel", "cyan"));
    else if (menu.warnings?.length) add(cell(clean(menu.warnings[0] ?? ""), "yellow"));
    else if (!covered)
      add(
        cell("↑↓ ", "cyan"),
        cell("Move  "),
        cell("Space ", "cyan", " "),
        cell("Select  ", undefined, " "),
        cell(keys, "cyan", "enter"),
        ...(width >= 64 && machines ? [cell("   − Missing on other Macs", "magenta")] : []),
      );
    else add();

    const all = visible.length > 0 && visible.every((s) => marked.has(s.id));
    const query = menu.filtering ? input : (menu.query ?? "");
    const filter = menu.filtering ? "/ " + query + "▌" : query ? "/ " + query : "/ Filter";
    const choose = cell(
      mark(all) + (width < 42 ? " All" : query ? " All matches" : " Select all"),
      all ? "cyan" : undefined,
      "x",
    );
    const n = selected.length;
    if (n && !menu.filtering) {
      const controls = [
        button("u Update", "u"),
        ...(machines ? [cell(" "), button("s Sync to…", "s")] : []),
        cell(" "),
        { ...button("r Remove", "r"), color: "red" },
        cell(" "),
        cell("Clear", undefined, "esc"),
      ];
      if (size(controls) > width)
        add(cell("Enter actions", "cyan", "batch"), gap, cell("Clear", undefined, "esc"));
      else add(...controls);
    } else if (!short) add();
    spread(
      [choose, ...(n ? [gap, cell(n + (width < 36 ? "" : " selected"), "cyan", "batch")] : [])],
      [button(shorten(filter, Math.max(5, width - (n ? 34 : 20))), "/")],
    );
  }
  const detailHeight = sync ? Math.min(4, Math.max(0, height - lines.length - 4)) : 0;
  const page = Math.max(1, height - lines.length - 3 - detailHeight);
  const start = windowStart(visible.length, index, page);
  add(cell("╭" + "─".repeat(width - 2) + "╮", "gray"));

  for (const [i, item] of visible.slice(start, start + page).entries()) {
    const active = start + i === index,
      checked = marked.has(item.id);

    const row = (cells: Cell[]) =>
      add(
        cell("│", "gray"),
        ...cells.map((c) => ({
          ...c,
          color: active ? undefined : c.color,
          inverse: active,
          key: "row:" + String(start + i),
        })),
        cell("│", "gray"),
      );
    if (sync) {
      row([
        cell(active ? "❯ " : "  ", "cyan"),
        cell(item.selectable ? mark(checked) + " " : " ·  ", checked ? "cyan" : undefined),
        {
          ...cell(crop(shorten(clean(item.label), nameRoomSync - 1), nameRoomSync)),
          bold: active || checked,
        },
        ...(showRevisions ? (item.revisions ?? ["-", "-"]).map((rev) => cell(crop(rev, 10))) : []),
        cell(crop(item.tag ?? "", 10), item.tone),
        cell(" "),
      ]);
      continue;
    }
    const missing = menu.absent?.(item.id) ?? [];
    const badge = missing.length
      ? "− " +
        (missing.length === 1
          ? (machines?.labels?.[missing[0] ?? ""] ?? missing[0])
          : missing.length + " Macs")
      : "";
    const status = shorten(
      clean(item.tag ?? ""),
      Math.min(18, Math.max(6, Math.floor(width * 0.18))),
    );
    const statusWidth = Math.max(stringWidth(status), Math.min(12, Math.floor(width * 0.16)));
    const badgeWidth = machines ? Math.max(0, Math.min(22, Math.floor(width * 0.24))) : 0;
    const sourceWidth = width >= 74 ? Math.floor(width * 0.24) : 0;
    const nameWidth = width - 9 - statusWidth - badgeWidth - sourceWidth;
    const label = clean(item.label);
    const badgeText = shorten(clean(badge), Math.max(0, badgeWidth - 1));
    const cells = [
      cell(active ? "❯ " : "  ", "cyan"),
      cell(mark(checked) + " ", checked ? "cyan" : undefined),
      {
        ...cell(crop(shorten(label, nameWidth - 1), nameWidth), checked ? "cyan" : undefined),
        bold: active || checked,
      },
      cell(crop(shorten(clean(item.meta ?? ""), Math.max(0, sourceWidth - 1)), sourceWidth)),
      cell(" ".repeat(badgeWidth - stringWidth(badgeText)) + badgeText, "magenta"),
      cell(
        " ".repeat(statusWidth - stringWidth(status)) + status,
        item.tone === "yellow" ? "yellow" : undefined,
      ),
      cell(" "),
    ];
    row(cells);
  }
  if (!visible.length)
    add(
      cell("│ ", "gray"),
      cell(
        crop(
          (menu.filtering ? input : menu.query)
            ? "No matches. Esc clears the filter."
            : (menu.empty ?? "No skills here."),
          width - 4,
        ),
      ),
      cell(" │", "gray"),
    );
  add(cell("╰" + "─".repeat(width - 2) + "╯", "gray"));
  const current = visible[index];
  if (sync) {
    const detailTop = lines.length;
    const agents = machines?.agents ?? [];
    const parts = current?.details ?? [];
    const body = wrap(
      detail.tab === 2
        ? ["Target agents · " + agents.join(", ")]
        : detail.tab === 1
          ? parts.length > 1
            ? parts.slice(1)
            : ["No recorded revision", ...parts]
          : [
              "TARGET AGENTS  " + agents.join(", "),
              ...(!showRevisions && current?.revisions
                ? ["From " + current.revisions[0] + "  To " + current.revisions[1]]
                : []),
              ...parts,
            ],
      width,
    );
    const room = Math.max(0, detailHeight - 1);
    const maxOffset = Math.max(0, body.length - room);
    const startLine = Math.min(detail.offset, maxOffset);
    if (detailHeight && current && !covered) {
      const detailTabs = comparisonTabs.map((label, i) => ({
        ...cell(
          (i ? "  " : "") + (width < 38 ? label.slice(0, 1) : label),
          i === detail.tab ? "cyan" : undefined,
          "tab:" + i,
        ),
        underline: i === detail.tab,
      }));
      spread(detailTabs, maxOffset ? [cell("J/K scroll", "gray")] : []);
      for (const line of body.slice(startLine, startLine + room)) add(cell(line));
    }
    if (!covered && !menu.filtering)
      spread(
        [
          cell(visible.length ? index + 1 + "/" + visible.length : ""),
          gap,
          cell(width < 84 ? "Tab Macs" : "Tab machines", "cyan", "Tab"),
        ],
        [cell("Esc back", "cyan", "esc")],
      );
    return { lines, hits, page, detailTop, maxOffset };
  }
  const info = current && missingOn(menu, current.id);
  if (!covered && !menu.filtering) {
    const nav = [
      ...(machines ? [cell(width < 84 ? "Tab Macs" : "Tab machines", undefined, "Tab"), gap] : []),
      cell("? help", undefined, "?"),
      gap,
      cell("q quit", undefined, "quit"),
    ];
    const status = visible.length ? index + 1 + "/" + visible.length : "";
    const footerDetail = info || current?.details?.find((s) => s.startsWith("Sync agents")) || "";
    spread(
      [
        cell(status),
        gap,
        cell(
          shorten(footerDetail, Math.max(0, width - size(nav) - stringWidth(status) - 5)),
          info ? "magenta" : undefined,
        ),
      ],
      nav,
    );
  }
  return { lines, hits, page };
}
type LedgerProps = { view: ReturnType<typeof ledger>; width: number; height: number };
export function Ledger({ view, width, height }: LedgerProps) {
  return (
    <Box width={width + 2} height={height} paddingX={1} overflow="hidden" flexDirection="column">
      {view.lines.map((row, i) => (
        <Text key={i} wrap="truncate-end">
          {row.length
            ? row.map((c, j) => (
                <Text
                  key={j}
                  color={c.color}
                  inverse={c.inverse}
                  bold={c.bold}
                  underline={c.underline}
                >
                  {c.text}
                </Text>
              ))
            : " "}
        </Text>
      ))}
    </Box>
  );
}
