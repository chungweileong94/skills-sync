import type { Skill } from "../skills/inventory.ts";
import type { Suspend } from "../skills/cli.ts";

export type Tone = "green" | "yellow" | "cyan" | "red" | "magenta";
export type Item = {
  id: string;
  label: string;
  meta?: string;
  revisions?: [string, string];
  tag?: string;
  tone?: Tone;
  skill?: Skill;
  details?: string[];
  selectable?: boolean;
};
type Base = { title: string; hint: string; actions?: string; note?: string; tone?: Tone };
export type Machines = {
  local: string;
  labels?: Record<string, string>;
  hosts: string[];
  active: string;
  agents: string[];
};
export type Menu = Base & {
  kind: "menu";
  items: Item[];
  focus?: string;
  empty?: string;
  selected?: string[];
  bulk?: string[];
  split?: boolean;
  machines?: Machines;
  comparison?: { direction: "Push" | "Pull"; from: string; to: string };
  inventory?: boolean;
  summary?: string;
  machineTitle?: string;
  query?: string;
  filtering?: boolean;
  absent?: (name: string) => string[];
  warnings?: string[];
};
export type Panel = Base & { kind: "text"; lines: string[]; shortcuts?: boolean };
export type Prompt = Base & { kind: "prompt"; initial?: string; lines?: string[] };
export type Screen = Menu | Panel | Prompt | { kind: "busy"; title: string; cancel?: () => void };
export type Answer = {
  key: string;
  machine?: string;
  id?: string;
  selected: string[];
  text?: string;
};

export class Quit extends Error {}
export class Back extends Error {}

type View = { id: number; scope: string; screen: Screen };

export class Terminal {
  private listeners = new Set<() => void>();
  private active?: { resolve: (a: Answer) => void; reject: (e: Error) => void };
  private current: View & { background?: View } = {
    id: 0,
    scope: "",
    screen: { kind: "busy", title: "Reading inventory" },
  };
  scope = "";
  suspend?: Suspend;
  setSuspend(handler: Suspend | undefined) {
    this.suspend = handler;
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  read = () => this.current;
  redraw = () => {
    this.current = { ...this.current };
    for (const fn of this.listeners) fn();
  };
  private show(screen: Screen) {
    // Keep just the last workspace mounted. A new dialog replaces the previous
    // one so a completed prompt or progress indicator never leaks through.
    const { id, scope, screen: previous, background } = this.current;
    const workspace = screen.kind === "menu" && (screen.inventory || screen.comparison);
    this.current = {
      id: id + 1,
      scope: this.scope,
      screen,
      background: workspace
        ? undefined
        : previous.kind === "menu" && (previous.inventory || previous.comparison)
          ? { id, scope, screen: previous }
          : background,
    };

    for (const fn of this.listeners) fn();
  }
  answer = (value: Answer) => {
    const req = this.active;
    this.active = undefined;
    if (value.key === "quit") req?.reject(new Quit());
    else req?.resolve(value);
  };
  ask(screen: Menu | Panel | Prompt) {
    return new Promise<Answer>((resolve, reject) => {
      this.active = { resolve, reject };
      this.show(screen);
    });
  }
  async busy<T>(
    title: string,
    task: (signal: AbortSignal) => Promise<T>,
    cancellable: boolean | ((late: T) => Promise<void>) = true,
  ) {
    const controller = new AbortController();
    const cancel = cancellable
      ? () => {
          controller.abort(new Back());
          this.show({ kind: "busy", title: "Cancelling · finishing current step" });
        }
      : undefined;
    this.show({ kind: "busy", title, cancel });
    try {
      const result = await task(controller.signal);
      if (controller.signal.aborted && typeof cancellable === "function") await cancellable(result);
      controller.signal.throwIfAborted();
      return result;
    } catch (e) {
      if (controller.signal.aborted) throw new Back();
      throw e;
    }
  }
  async notice(title: string, lines: string[], tone: Tone = "cyan") {
    await this.ask({ kind: "text", title, lines, tone, hint: "↑↓ scroll   Enter back   Esc back" });
  }
}
