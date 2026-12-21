import { EventEmitter, once } from "node:events";
import { expect, test, vi } from "vite-plus/test";
import { saveSettings } from "../src/config.ts";
import { Terminal } from "../src/tui/terminal.ts";
import { offerSync } from "../src/tui/update-sync.ts";

const connect = vi.hoisted(() => vi.fn());
vi.mock("../src/sync/session.ts", () => ({ SyncSession: { connect } }));

test("a slow peer cannot block a second preview or write, and expired plans are skipped", async () => {
  const skill = {
    name: "notes",
    original: "notes",
    repo: "fixture/tools",
    commit: "a".repeat(40),
    digest: "b".repeat(64),
  };
  const hosts = ["slow", "fast", "expired"];
  await saveSettings({ agents: [], peers: hosts.map((host) => ({ host, launcher: false })) });
  const events = new EventEmitter();
  const prepared = once(events, "prepared");
  const applied = once(events, "applied");
  const close = vi.fn();
  const writes: string[] = [];
  connect.mockImplementation(({ host }: { host: string }) => ({
    rows: [{ name: skill.name, from: { pin: skill }, action: "install" }],
    to: { agents: ["codex"] },
    prepare: async () => {
      if (host === "slow") await prepared;
      if (host === "fast") events.emit("prepared");
      return {
        mode: "copy",
        expires: host === "expired" ? 0 : Date.now() + 60_000,
        rows: [{ name: skill.name }],
      };
    },
    apply: async () => {
      if (host === "slow") await applied;
      if (host === "fast") events.emit("applied");
      writes.push(host);
      return [{ ok: true, detail: "Verified" }];
    },
    close,
  }));
  const ui = new Terminal();
  const ask = vi
    .spyOn(ui, "ask")
    .mockResolvedValueOnce({ key: "s", selected: [] })
    .mockResolvedValueOnce({ key: "enter", selected: hosts })
    .mockResolvedValueOnce({ key: "y", selected: [] })
    .mockResolvedValue({ key: "enter", selected: [] });
  await offerSync(ui, skill, "Updated");
  expect(ask.mock.calls[2]?.[0].note).toBe("2 verified · 1 skipped");
  expect(writes).toEqual(["fast", "slow"]);
  expect(close).toHaveBeenCalledTimes(3);
  expect(ask.mock.calls[3]?.[0]).toMatchObject({
    lines: [
      "2 synced · 1 skipped · 0 failed",
      "",
      "slow · Verified",
      "fast · Verified",
      "expired · Skipped · Review expired. Compare again.",
    ],
  });
}, 3000);
