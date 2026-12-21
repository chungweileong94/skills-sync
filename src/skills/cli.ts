import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { clean, literalName } from "../common.ts";
import type { Context } from "./inventory.ts";

const script = fileURLToPath(import.meta.resolve("skills/bin/cli.mjs"));
export type Suspend = (job: () => void) => Promise<void>;
export type CliResult = { status: number; output: string };

export async function runCli(
  ctx: Context,
  args: string[],
  options: { signal?: AbortSignal; suspend?: Suspend } = {},
): Promise<CliResult> {
  let output = "";
  let status = 1;
  const settings = {
    cwd: ctx.cwd,
    env: { ...process.env, NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" },
  };
  if (options.suspend) {
    // Only the interactive updater owns stdin. Even after Ink detaches its
    // listeners a pending TTY read can race Vercel's prompt on macOS. Keep
    // the parent event loop out of the terminal until the child returns.
    await options.suspend(() => {
      const child = spawnSync(process.execPath, [script, ...args], {
        ...settings,
        stdio: "inherit",
      });
      if (child.error) throw child.error;
      if (child.signal) throw new Error("Skills process interrupted");
      status = child.status ?? 1;
    });
  } else {
    const child = spawn(process.execPath, [script, ...args], {
      ...settings,
      stdio: ["ignore", "pipe", "pipe"],
      signal: options.signal,
    });
    const capture = (chunk: string) => {
      output = (output + chunk).slice(-32768);
    };
    child.stdout?.setEncoding("utf8").on("data", capture);
    child.stderr?.setEncoding("utf8").on("data", capture);
    status = await new Promise<number>((res, rej) => {
      child.once("error", rej);
      child.once("close", (code, signal) =>
        signal ? rej(new Error("Skills process interrupted")) : res(code ?? 1),
      );
    });
  }
  return { status, output: output.split(/\r?\n/).map(clean).filter(Boolean).join("\n") };
}

export async function checkUpdates(ctx: Context, name?: string, signal?: AbortSignal) {
  return runCli(
    ctx,
    ["check", ctx.scope === "global" ? "-g" : "-p", ...(name ? [literalName(name)] : [])],
    { signal },
  );
}
