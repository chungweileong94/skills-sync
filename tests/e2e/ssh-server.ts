// OpenSSH starts this test-only ProxyCommand over pipes. No TCP port or SSH daemon.
import { appendFileSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import type { Socket } from "node:net";
import { join } from "node:path";
import ssh2 from "ssh2";

const [root, target] = process.argv.slice(2);
if (!root?.includes("/skills-sync-suite-")) throw Error("Expected private fixture paths");
const studio = target === "studio";
const remote = join(root, studio ? "studio" : "desktop");
const clientKey = ssh2.utils.parseKey(readFileSync(join(root, "client.pub")));
if (clientKey instanceof Error || Array.isArray(clientKey)) throw Error("Invalid test key");
const server = new ssh2.Server({ hostKeys: [readFileSync(join(root, "host"))] }, (client) => {
  client.on("authentication", (ctx) => {
    if (
      ctx.method === "publickey" &&
      ctx.key.data.equals(clientKey.getPublicSSH()) &&
      (!ctx.signature || (ctx.blob && clientKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo)))
    )
      ctx.accept();
    else ctx.reject(["publickey"]);
  });
  client.on("ready", () =>
    client.on("session", (acceptSession) => {
      const session = acceptSession();
      session.on("exec", (accept, reject, info) => {
        const launcher = 'exec "$HOME/.local/bin/skills-sync-peer"';
        const standard = `exec /bin/sh -c 'export PATH="\${PATH:+$PATH:}/opt/homebrew/bin:/usr/local/bin"; command -v skills-sync >/dev/null || { echo "skills-sync not found on PATH or in Homebrew. Install Skills Sync on the remote machine or configure --launcher." >&2; exit 127; }; exec skills-sync peer --stdio'`;
        if (info.command !== launcher && info.command !== standard) return reject();
        const channel = accept();
        const env = JSON.parse(
          readFileSync(join(root, studio ? "studio-env.json" : "remote-env.json"), "utf8"),
        ) as NodeJS.ProcessEnv;
        // Run the fixed command with both Homebrew prefixes inside the disposable home.
        const command = info.command
          .replace("/opt/homebrew/bin", "$HOME/opt/homebrew/bin")
          .replace("/usr/local/bin", "$HOME/usr/local/bin");
        const child = spawn("/bin/sh", ["-c", command], { cwd: remote, env });
        let failed = false;
        if (studio)
          channel.on("data", (chunk: Buffer) =>
            appendFileSync(join(root, "studio-requests.jsonl"), chunk),
          );
        channel.pipe(child.stdin);
        child.stdout.pipe(channel, { end: false });
        child.stderr.pipe(channel.stderr, { end: false });
        child.on("close", (code) => {
          channel.exit(failed ? 127 : (code ?? 1));
          channel.end();
        });
        child.on("error", () => {
          failed = true;
          channel.stderr.write("skills-sync command not found on peer PATH\n");
        });
        child.stdin.on("error", () => {});
        channel.on("close", () => {
          child.stdin.end();
        });
        client.on("close", () => {
          child.stdin.end();
        });
      });
    }),
  );
  client.on("error", () => {});
});
const socket = Duplex.from({ readable: process.stdin, writable: process.stdout });
// ssh2 accepts the in-memory Duplex here to keep the test off the network.
// oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment
server.injectSocket(socket as Socket);
