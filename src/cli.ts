#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { check, clean, message, unique } from "./common.ts";
import type { Peer } from "./config.ts";

function packageVersion(url: URL) {
  return (JSON.parse(readFileSync(url, "utf8")) as { version: string }).version;
}
const appVersion = packageVersion(new URL("../package.json", import.meta.url));
const usage = () =>
  [
    "skills-sync  " +
      appVersion +
      "   ·   Vercel skills " +
      packageVersion(new URL(import.meta.resolve("skills/package.json"))),
    "",
    "  skills-sync [--project]                 Open the terminal interface",
    "  skills-sync list [--project] [--json]   List local skills",
    "  skills-sync check [name] [--project]    Check for updates",
    "  skills-sync agents [id ... | --reset]   Show or choose global sync agents",
    "  skills-sync peers                       List saved SSH aliases",
    "  skills-sync peers add <host> [--launcher]",
    "  skills-sync peers remove <host>",
    "  skills-sync compare <host> [--pull] [--json]   Compare without writing",
    "  skills-sync doctor [host]               Check local or remote prerequisites",
    "  skills-sync setup-peer                  Create or refresh the local SSH launcher",
    "",
    "Alias: ss (for example, ss doctor)",
    "Use a verified SSH alias or user@host. Press ? in the app for shortcuts.",
  ].join("\n");

function savedPeer(peers: Peer[], name?: string) {
  const peer = peers.find((p) => p.host === name);
  check(peer, "Unknown host. Save it first with skills-sync peers add <host>.");
  return peer;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      project: { type: "boolean", short: "p" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      pull: { type: "boolean" },
      reset: { type: "boolean" },
      launcher: { type: "boolean" },
      stdio: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const [command, ...args] = positionals;
  if (values.help || command === "help") return console.info(usage());
  if (values.version) return console.info(appVersion);
  const allowedFlags = new Map<string, string[]>([
    ["tui", ["project"]],
    ["list", ["project", "json"]],
    ["check", ["project"]],
    ["compare", ["pull", "json"]],
    ["agents", ["reset"]],
    ["peers", args[0] === "add" ? ["launcher"] : []],
    ["peer", ["stdio"]],
  ]);
  const supported = allowedFlags.get(command ?? "tui");
  for (const flag of Object.keys(values))
    check(supported?.includes(flag), "Unexpected --" + flag + " here. Use skills-sync --help.");
  if (command === "peer" && values.stdio && !args.length) {
    const { serve } = await import("./peer/protocol.ts");
    const controller = new AbortController();
    const stop = () => {
      controller.abort();
      process.stdin.destroy();
    };
    process.once("SIGTERM", stop);
    process.once("SIGHUP", stop);
    process.stdin.once("end", () => controller.abort());
    try {
      await serve(process.stdin, process.stdout, controller.signal);
    } finally {
      process.off("SIGTERM", stop);
      process.off("SIGHUP", stop);
    }
    return;
  }
  const scope = values.project ? "project" : "global";
  if (!command) {
    check(
      process.stdin.isTTY && process.stdout.isTTY,
      "An interactive terminal is required. Use skills-sync list or --help.",
    );
    const [initial, { runTui }] = await Promise.all([
      import("./skills/inventory.ts").then(({ inventory }) => inventory(scope)),
      import("./tui/index.tsx"),
    ]);
    await runTui(initial);
    return;
  }
  if (command === "list" && !args.length) {
    const { inventory } = await import("./skills/inventory.ts");
    const inv = await inventory(scope);
    if (inv.issue) {
      console.error("Writes paused · " + inv.issue);
      process.exitCode = 1;
    }
    if (values.json) return console.info(JSON.stringify(inv.skills));
    for (const s of inv.skills)
      console.info(
        [
          s.name,
          s.status,
          s.source ?? "local",
          s.lock?.commit?.slice(0, 10) ?? "-",
          s.agents.join(", "),
        ]
          .map(clean)
          .join("\t"),
      );
    if (!inv.skills.length) console.info("No " + scope + " skills installed.");
    return;
  }
  if (command === "check" && args.length <= 1) {
    const { context } = await import("./skills/inventory.ts");
    const { checkUpdates } = await import("./skills/cli.ts");
    const result = await checkUpdates(await context(scope), args[0]);
    console.info(result.output);
    process.exitCode = result.status;
    return;
  }
  if (command === "setup-peer" && !args.length) {
    const { installLauncher } = await import("./peer/ssh.ts");
    console.info("SSH launcher · " + (await installLauncher(fileURLToPath(import.meta.url))));
    return;
  }
  const { configPath, hostSchema, saveSettings, settings, stateDir } = await import("./config.ts");
  const config = await settings();
  if (command === "peers") {
    if (!args.length) {
      console.info(
        config.peers.map((p) => p.host + (p.launcher ? " · launcher" : "")).join("\n") ||
          "No peers saved.",
      );
      return;
    }
    const [action, host] = args;
    check(
      args.length === 2 &&
        host &&
        hostSchema.safeParse(host).success &&
        (action === "add" || action === "remove"),
      "Use peers add or peers remove with a valid SSH alias.",
    );
    const label = config.peers.find((p) => p.host === host)?.label;
    config.peers = config.peers.filter((p) => p.host !== host);
    if (action === "add") config.peers.push({ host, label, launcher: !!values.launcher });
    await saveSettings(config);
    console.info((action === "add" ? "Saved " : "Removed ") + host);
    return;
  }
  if (command === "agents") {
    const { configuredAgents, context } = await import("./skills/inventory.ts");
    const inv = await context("global");
    if (args.length || values.reset) {
      check(!values.reset || !args.length, "Use --reset by itself.");
      config.agents = values.reset ? [] : configuredAgents(inv, unique(args));
      await saveSettings(config);
    }
    console.info("Sync targets · " + configuredAgents(inv, config.agents).join(", "));
    console.info("Allowed · " + inv.allowed.join(", "));
    return;
  }
  if (command === "doctor" && args.length <= 1) {
    const { configuredAgents, inventory } = await import("./skills/inventory.ts");
    const { hello } = await import("./peer/protocol.ts");
    const local = hello();
    console.info(
      "Skills Sync " +
        appVersion +
        " · Node " +
        local.node +
        " · skills " +
        local.engine +
        " · " +
        local.git,
    );
    console.info("Config · " + configPath() + "\nState · " + stateDir());
    const inv = await inventory("global");
    check(!inv.issue, inv.issue ?? "Unreadable global lock");
    console.info(
      "Global · " +
        inv.skills.length +
        " skills · " +
        configuredAgents(inv, config.agents).join(", "),
    );
    if (args[0]) {
      const { SshConnection } = await import("./peer/ssh.ts");
      const ssh = new SshConnection(savedPeer(config.peers, args[0]));
      try {
        const remote = await ssh.handshake();
        const view = await ssh.call({ type: "inventory" });
        console.info(
          clean(
            args[0] +
              " · Node " +
              remote.node +
              " · skills " +
              remote.engine +
              " · " +
              remote.git +
              " · protocol " +
              remote.protocol,
          ),
        );
        console.info("Remote targets · " + view.agents.join(", "));
      } finally {
        ssh.close();
      }
    }
    return;
  }
  if (command === "compare" && args.length === 1) {
    const { SyncSession } = await import("./sync/session.ts");
    const session = await SyncSession.connect(
      savedPeer(config.peers, args[0]),
      new AbortController().signal,
    );
    try {
      session.direction = values.pull ? "pull" : "push";
      const rows = session.rows;
      const omitted = session.from.omitted + session.to.omitted;
      if (values.json)
        return console.info(
          JSON.stringify({
            direction: session.direction,
            agents: session.to.agents,
            omitted,
            rows,
          }),
        );
      if (omitted)
        console.info(omitted + " nonstandard names skipped. Inspect each machine locally.");
      console.info(session.direction + " · " + args[0] + " · " + session.to.agents.join(", "));
      for (const r of rows) console.info([r.action, r.name, r.reason].join("\t"));
    } finally {
      await session.close();
    }
    return;
  }
  throw new Error("Unknown command or invalid arguments. Use skills-sync --help.");
}

main().catch((e) => {
  console.error("skills-sync · " + message(e));
  process.exitCode = 1;
});
