import { EventEmitter, once } from "node:events";
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Skills from "skills";
import { resolveSource } from "skills";
import { expect, test, vi } from "vite-plus/test";
import { mapConcurrent } from "../src/common.ts";
import { PeerBatch } from "../src/peer/batch.ts";
import { prepareBatch } from "../src/skills/manage.ts";
import { inventory } from "../src/skills/inventory.ts";
import { snapshot } from "../src/sync/inventory.ts";
import { Destination } from "../src/sync/plan.ts";
import { fixture, gitRepo, sandbox, suiteRoot } from "./sandbox.ts";

vi.mock("skills", async (load) => {
  const api = await load<typeof Skills>();
  return { ...api, resolveSource: vi.fn(api.resolveSource) };
});

test("a review shares only identical revisions, verifies each skill and releases checkouts", async () => {
  const home = suiteRoot();
  const repo = sandbox("shared");
  const commit = gitRepo(repo);
  const agents = join(home, ".agents");
  mkdirSync(join(home, ".codex"), { recursive: true });
  appendFileSync(
    join(home, ".gitconfig"),
    '[url "' + pathToFileURL(repo).href + '"]\n  insteadOf = https://github.com/demo/tools.git\n',
  );
  const selected = ["second", "edited", "first", "newer"];
  for (const name of selected) fixture(repo, name);
  const one = commit();
  fixture(repo, "newer", "Another revision");
  const two = commit();
  const skills = Object.fromEntries(
    selected.map((name) => {
      fixture(
        agents,
        name,
        name === "newer" ? "Another revision" : name === "edited" ? "My edit" : undefined,
      );
      return [
        name,
        { source: "demo/tools", sourceType: "github", commit: name === "newer" ? two : one },
      ];
    }),
  );
  writeFileSync(join(agents, ".skill-lock.json"), JSON.stringify({ version: 3, skills }));
  const { manifest } = await snapshot();
  const peer = new PeerBatch();
  const before = readdirSync(tmpdir());
  for (const action of ["remove", "update"] as const) {
    vi.mocked(resolveSource).mockClear();
    try {
      const result = await peer.prepare({
        type: "previewBatch",
        token: manifest.token,
        operation: { action, selected },
      });
      expect(result.ready).toEqual(["second", "first", "newer"]);
      expect(result.placements.map((p) => p.name)).toEqual(result.ready);
      expect(resolveSource).toHaveBeenCalledTimes(2);
      expect(new Set(vi.mocked(resolveSource).mock.calls.map(([, opts]) => opts?.ref))).toEqual(
        new Set([one, two]),
      );
      expect(readdirSync(tmpdir())).toEqual(before);
    } finally {
      await peer.cancel();
    }
  }
  expect((await snapshot()).manifest).toEqual(manifest);

  const missing = Object.fromEntries(
    selected.map((name) => [name, { source: "demo/tools", sourceType: "github" }]),
  );
  writeFileSync(join(agents, ".skill-lock.json"), JSON.stringify({ version: 3, skills: missing }));
  const target = await snapshot();
  const destination = new Destination();
  vi.mocked(resolveSource).mockClear();
  try {
    const review = await destination.prepare(manifest, target.manifest.token, selected);
    expect(review.rows).toEqual([
      { name: "edited", problem: expect.stringContaining("files differ from the GitHub revision") },
      { name: "first" },
      { name: "newer" },
      { name: "second" },
    ]);
    expect(resolveSource).toHaveBeenCalledTimes(2);
    expect(readdirSync(tmpdir())).toEqual(before);
  } finally {
    await destination.cancel();
  }
  expect((await snapshot()).manifest).toEqual(target.manifest);
});

test("an install retains one shared checkout through apply and updates verify the new commit once", async () => {
  const home = suiteRoot();
  const repo = sandbox("updates");
  const commit = gitRepo(repo);
  const selected = ["update-b", "update-a"];
  mkdirSync(join(home, ".codex"), { recursive: true });
  appendFileSync(
    join(home, ".gitconfig"),
    '[url "' + pathToFileURL(repo).href + '"]\n  insteadOf = https://github.com/demo/updates.git\n',
  );
  for (const name of selected) fixture(repo, name);
  const first = commit();
  const peer = new PeerBatch();
  vi.stubEnv("NODE_OPTIONS", "--import=" + new URL("./e2e/offline.ts", import.meta.url).href);
  try {
    const { manifest } = await snapshot();
    vi.mocked(resolveSource).mockClear();
    const install = await peer.prepare({
      type: "previewBatch",
      token: manifest.token,
      operation: {
        action: "install",
        agents: ["codex"],
        sources: selected.map((name) => ({ repo: "demo/updates", name, commit: first })),
      },
    });
    expect(install.ready).toEqual(selected);
    expect(resolveSource).toHaveBeenCalledTimes(1);
    await peer.apply(install.id, selected);
    const installed = await snapshot();
    for (const name of selected) fixture(repo, name, "Revision two");
    const second = commit();
    vi.mocked(resolveSource).mockClear();
    const update = await peer.prepare({
      type: "previewBatch",
      token: installed.manifest.token,
      operation: { action: "update", selected },
    });
    expect(update.ready).toEqual(selected);
    expect(resolveSource).not.toHaveBeenCalled();
    await peer.apply(update.id, selected);
    expect(resolveSource).toHaveBeenCalledTimes(1);
    expect(vi.mocked(resolveSource).mock.calls[0]?.[1]?.ref).toBe(second);
    const after = await snapshot();
    for (const name of selected) {
      const pin = (view: typeof after) =>
        view.manifest.skills.find((entry) => entry.name === name)?.pin;
      expect(pin(installed)?.commit).toBe(first);
      expect(pin(after)?.commit).toBe(second);
      expect(pin(after)?.digest).not.toEqual(pin(installed)?.digest);
    }
  } finally {
    vi.unstubAllEnvs();
    await peer.cancel();
  }
});

test("cancellation stops queued reviews and drains in-flight jobs before cleanup", async () => {
  const inv = await inventory("project", sandbox());
  const controller = new AbortController();
  const events = new EventEmitter();
  const release = once(events, "release");
  const active: number[] = [];
  const finished: number[] = [];
  const jobs = Array.from({ length: 10 }, (_, i) => ({
    name: "item-" + i,
    prepare: async () => {
      active.push(i);
      if (i === 0) {
        await Promise.resolve();
        controller.abort(new Error("cancelled"));
      } else await release;
      finished.push(i);
      throw new Error("ineligible");
    },
  }));
  const result = prepareBatch(inv, jobs, "Update", controller.signal).finally(() => {
    expect(finished).toEqual(active);
  });
  const rejected = expect(result).rejects.toThrow("cancelled");
  await new Promise<void>((done) => setImmediate(done));
  expect(active).toEqual([0, 1, 2, 3]);
  expect(finished).toEqual([0]);
  events.emit("release");
  await rejected;
});

test("interleaving sources and out-of-order reads leave results in selection order", async () => {
  const events = new EventEmitter();
  const release = once(events, "release");
  const items = ["a1", "a2", "a3", "a4", "b1", "c1", "c2", "d1"];
  const started: string[] = [];
  const result = await mapConcurrent(
    items,
    async (name) => {
      started.push(name);
      if (name === "a1") await release;
      if (name === "a2") events.emit("release");
      return name;
    },
    (name) => name[0],
  );
  expect(started.slice(0, 4)).toEqual(["a1", "b1", "c1", "d1"]);
  expect(result).toEqual(items);
});
