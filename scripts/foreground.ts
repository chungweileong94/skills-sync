import { spawn } from "node:child_process";

// Exit only after the child has released its files. Catching a terminal hangup
// here allows the owner of the temporary directory to run its finally block.
export async function foreground(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) {
  const child = spawn(command, args, { ...options, stdio: "inherit" });
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  const stop = (signal: NodeJS.Signals) => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  };
  for (const sig of signals) process.on(sig, stop);
  try {
    return await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    });
  } finally {
    for (const sig of signals) process.off(sig, stop);
  }
}
