import pty from "@lydell/node-pty";
import { stripVTControlCharacters } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { app, type Machine } from "./machines.ts";

export function terminal(machine: Machine, columns = 80) {
  const proc = pty.spawn(process.execPath, [app], {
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
  const text = () => stripVTControlCharacters(buffer).replaceAll("\r", "");
  async function wait(fragment: string, timeout = 8500) {
    const until = Date.now() + timeout;
    while (!text().includes(fragment)) {
      if (closed || Date.now() > until)
        throw Error("Expected " + fragment + " in PTY output:\n" + text().slice(-2000));
      await delay(15);
    }
    return text();
  }
  async function press(key: string, expected: string) {
    buffer = "";
    proc.write(key);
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
    finish,
    text,
    raw: () => buffer,
    resize: (cols: number) => {
      buffer = "";
      proc.resize(cols, 24);
    },
    stop: () => {
      if (!closed) proc.kill();
    },
  };
}
