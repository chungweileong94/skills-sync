import { Readable, Writable } from "node:stream";
import { version } from "skills";
import { test, expect } from "vite-plus/test";
import { clean } from "../src/common.ts";
import { hostSchema } from "../src/config.ts";
import { sshArgs } from "../src/peer/ssh.ts";
import { encode, frames, maxFrame, protocol, requestSchema, serve } from "../src/peer/protocol.ts";
import { manifestSchema } from "../src/sync/inventory.ts";
import { suiteRoot } from "./sandbox.ts";

const hello = { type: "hello", engine: version, protocol };
async function exchange(...requests: unknown[]) {
  let transcript = "";
  const output = new Writable({
    write(chunk, _encoding, done) {
      transcript += chunk.toString();
      done();
    },
  });
  await serve(Readable.from(requests.map(encode)), output);
  expect(transcript).not.toContain(suiteRoot());
  return transcript
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

test("the peer fails closed before a compatible handshake and rejects untrusted command fields", async () => {
  const [failure] = await exchange({ type: "inventory" });
  expect(failure.error).toMatch(/rejected/);
  for (const changed of [{ protocol: protocol + 1 }, { engine: "0.0.0" }, { cmd: "unexpected" }]) {
    const errors = await exchange({ ...hello, ...changed }, { type: "inventory" });
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toMatch(/incompatible/);
  }
  const [info, view, cancel] = await exchange(hello, { type: "inventory" }, { type: "cancel" });
  expect(info.data.engine).toBe(version);
  expect(view.data.skills).toEqual([]);
  expect(cancel.data).toBe(true);
  expect(requestSchema.safeParse({ type: "apply", id: "bad", selected: [] }).success).toBe(false);
});

test("split messages are accepted, oversized messages and incomplete frames fail", async () => {
  const received = frames(Readable.from(['{"na', 'me":"a"}\ntrue\n']));
  expect((await received.next()).value).toEqual({ name: "a" });
  expect((await received.next()).value).toBe(true);
  expect(() => encode("x".repeat(maxFrame))).toThrow(/too large/);
  await expect(
    frames(Readable.from([Buffer.alloc(maxFrame), Buffer.alloc(1)])).next(),
  ).rejects.toThrow(/too large/);
  await expect(frames(Readable.from(["{}"])).next()).rejects.toThrow(/Incomplete/);
  await expect(frames(Readable.from(["banner\n"])).next()).rejects.toThrow(/startup/);
});

test("transport takes only a validated alias, a fixed command and narrow inventory values", () => {
  for (const host of [
    "-oProxyCommand=x",
    "x;echo hi",
    "a/b",
    "user@@host",
    "host\n",
    "--",
    "$(date)",
  ]) {
    expect(hostSchema.safeParse(host).success).toBe(false);
    expect(() => sshArgs({ host, launcher: false })).toThrow();
  }
  const args = sshArgs({ host: "dev@work-mac", launcher: false });
  expect(args.slice(-3, -1)).toEqual(["--", "dev@work-mac"]);
  expect(args.at(-1)).toContain("/opt/homebrew/bin:/usr/local/bin");
  expect(args.at(-1)).toBe(sshArgs({ host: "desktop", launcher: false }).at(-1));
  expect(sshArgs({ host: "desktop", launcher: true }).at(-1)).toBe(
    'exec "$HOME/.local/bin/skills-sync-peer"',
  );
  expect(args).toEqual(
    expect.arrayContaining(["ForwardAgent=no", "BatchMode=yes", "StrictHostKeyChecking=yes"]),
  );
  const pin = {
    repo: "org/repo",
    commit: "a".repeat(40),
    digest: "0".repeat(64),
    original: "test",
  };
  const parse = (patch: Record<string, string | undefined>) =>
    manifestSchema.safeParse({
      token: pin.digest,
      agents: ["codex"],
      omitted: 0,
      skills: [{ name: "test", present: true, pin: { ...pin, ...patch } }],
    }).success;
  expect(parse({})).toBe(true);
  for (const value of [
    { commit: "main" },
    { repo: "file:///path" },
    { original: "*" },
    { original: "../test" },
    { path: "/private" },
  ])
    expect(parse(value)).toBe(false);
  expect(clean(" \x1b[31mred\x1b[0m https://user:token@example.invalid/skill?a=secret")).toBe(
    "red https://[redacted]@example.invalid/skill?[redacted]",
  );
});
