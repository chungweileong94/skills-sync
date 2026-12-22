import pty from "@lydell/node-pty";
import { stripVTControlCharacters } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { app, type Machine } from "./machines.ts";

export function terminal(machine: Pick<Machine, "cwd" | "env">, columns = 80, command?: string) {
  const proc = pty.spawn(command ?? process.execPath, command ? [] : [app], {
    cwd: machine.cwd,
    env: machine.env,
    cols: columns,
    rows: 24,
    name: "xterm-256color",
  });
  let buffer = "",
    closed = false;
  const exit = new Promise<number>((resolve) =>
    proc.onExit((e) => {
      closed = true;
      resolve(e.exitCode);
    }),
  );
  proc.onData((chunk) => {
    buffer += chunk;
  });
  function text() {
    // PTYs can split an Ink redraw across reads. Respect the terminal's
    // synchronized-output markers so assertions see complete frames.
    const start = buffer.lastIndexOf("\x1b[?2026h");
    const visible = start > buffer.lastIndexOf("\x1b[?2026l") ? buffer.slice(0, start) : buffer;
    return stripVTControlCharacters(visible).replaceAll("\r", "");
  }
  // A resize can deliver an older redraw after press() clears the buffer.
  // Ink prints the app header at the start of every full frame.
  function frame() {
    const output = text();
    return output.slice(
      Math.max(output.lastIndexOf("\n skills-sync "), output.lastIndexOf("\n ⇄ Skills Sync")) + 1,
    );
  }
  async function wait(fragment: string, read = text) {
    const until = Date.now() + 8500;
    while (!read().includes(fragment)) {
      if (closed || Date.now() > until)
        throw Error("Expected " + fragment + " in PTY output:\n" + text().slice(-2000));
      await delay(15);
    }
    return read();
  }
  async function press(key: string, expected: string) {
    buffer = "";
    proc.write(key);
    // Overlays keep the workspace title and rows visible. Require its own
    // shortcuts in the same redraw before driving that workspace again.
    const footer = ["Installed", "No skills here", "no commit"].includes(expected)
      ? "q quit"
      : ["Push ·", "Pull ·"].includes(expected)
        ? "Space mark"
        : undefined;
    if (footer)
      return wait(expected, () => {
        const current = frame();
        return current.includes(footer) ? current : "";
      });
    return wait(expected);
  }
  async function finish() {
    if (!closed) proc.write("q");
    const limit = setTimeout(() => proc.kill(), 2500);
    const code = await exit;
    clearTimeout(limit);
    if (code !== 0) throw Error("The terminal exited abnormally. " + text().slice(-500));
  }
  return {
    press,
    wait,
    waitFrame: (fragment: string) => wait(fragment, frame),
    finish,
    text,
    raw: () => buffer,
    resize: (cols: number, rows = 24) => {
      buffer = "";
      proc.resize(cols, rows);
    },
    stop: () => {
      if (!closed) proc.kill();
    },
  };
}
