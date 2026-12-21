import { strict as assert } from "node:assert";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, expect, test, vi } from "vite-plus/test";
import { fixture, gitRepo, sandbox, suiteRoot } from "./sandbox.ts";
import { treeDigest } from "../src/skills/content.ts";
import { stateDir } from "../src/config.ts";
import * as sources from "../src/skills/sources.ts";
import { serialize } from "../src/skills/recovery.ts";
import {
  compare,
  selectedRows,
  snapshot,
  type Manifest,
  type Entry,
} from "../src/sync/inventory.ts";
import { RemovalPlan } from "../src/sync/removal.ts";
import { Destination } from "../src/sync/plan.ts";

const names = ["alpha", "beta", "gamma"];
let origin: Manifest;
beforeAll(async () => {
  const home = suiteRoot();
  const repo = sandbox("origin");
  const commit = gitRepo(repo);
  await mkdir(join(home, ".codex"));
  await mkdir(join(home, ".claude"));
  await writeFile(
    join(home, ".gitconfig"),
    '[url "' + pathToFileURL(repo).href + '"]\n  insteadOf = https://github.com/demo/skills.git\n',
  );
  const fixtures = names.map((name) => ({ name, dir: fixture(repo, name) }));
  const sha = commit();
  origin = {
    token: "1".repeat(64),
    agents: ["codex"],
    omitted: 0,
    skills: await Promise.all(
      fixtures.map(async ({ name, dir }) => ({
        name,
        present: true,
        pin: {
          repo: "demo/skills",
          original: name,
          commit: sha,
          digest: await treeDigest(dir),
        },
      })),
    ),
  };
});

test("comparison keeps destination-only skills, requires explicit changes and blocks conflicting identities", () => {
  const base = origin.skills[0];
  assert(base?.pin);
  const pin = base.pin;
  const action = (entry: Entry) => compare(origin, { ...origin, skills: [entry] })[0]?.action;
  expect(action(base)).toBe("match");
  const { repo, original, digest, commit } = pin;
  const candidate = { name: base.name, present: true, missingCommit: { repo, original, digest } };
  expect(action(candidate)).toBe("repair");
  for (const patch of [
    { repo: "different/source" },
    { original: "another" },
    { digest: "f".repeat(64) },
    { requiredCommit: "b".repeat(40) },
  ]) {
    expect(action({ ...candidate, missingCommit: { ...candidate.missingCommit, ...patch } })).toBe(
      "conflict",
    );
  }
  expect(
    action({ ...candidate, missingCommit: { ...candidate.missingCommit, requiredCommit: commit } }),
  ).toBe("repair");
  expect(action({ ...base, present: false })).toBe("repair");
  expect(action({ ...base, pin: { ...pin, repo: "other/skills" } })).toBe("conflict");
  expect(action({ ...base, pin: { ...pin, original: "other" } })).toBe("conflict");
  expect(action({ ...base, pin: { ...pin, commit: "b".repeat(40) } })).toBe("change");
  expect(action({ ...base, pin: { ...pin, digest: "b".repeat(64) } })).toBe("conflict");
  expect(action({ name: "alpha", present: false, problem: "Untracked" })).toBe("conflict");
  expect(compare({ ...origin, skills: [] }, origin).map((r) => r.action)).toEqual([
    "keep",
    "keep",
    "keep",
  ]);
  expect(() => selectedRows(origin, origin, ["alpha"])).toThrow();
  expect(() => selectedRows(origin, { ...origin, skills: [] }, ["alpha", "alpha"])).toThrow();
});

test("rejects an old plan ID, arbitrary rows, expired previews and a second writer", async () => {
  const dest = new Destination();
  const { manifest } = await snapshot();
  try {
    const review = await dest.prepare(origin, manifest.token, ["alpha"]);
    expect(review.rows).toEqual([{ name: "alpha" }]);
    await expect(dest.apply(review.id, ["beta"])).rejects.toThrow(/unverified/);
    await dest.cancel();
    await expect(dest.apply(review.id, ["alpha"])).rejects.toThrow(/expired/);
    const again = await dest.prepare(origin, manifest.token, ["alpha"]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(again.expires + 1);
    try {
      await expect(dest.apply(again.id, ["alpha"])).rejects.toThrow(/expired/);
    } finally {
      clock.mockRestore();
    }
    await serialize(async () => {
      await expect(serialize(async () => true)).rejects.toThrow(/in progress/);
    });
    expect((await snapshot()).manifest.skills).toEqual([]);
  } finally {
    await dest.cancel();
  }
});

test("a partial write keeps the verified first result and retry only offers outstanding skills", async () => {
  const dest = new Destination();
  const { manifest } = await snapshot();
  const install = sources.installPrepared;
  const spy = vi.spyOn(sources, "installPrepared").mockImplementation(async (inv, op) => {
    if (op.name === "beta") throw Error("simulated write failure");
    return install(inv, op);
  });
  try {
    const review = await dest.prepare(origin, manifest.token, names);
    const result = await dest.apply(review.id, names);
    expect(result.map((row) => row.ok)).toEqual([true, false, false]);
    expect(result[2]?.detail).toMatch(/Not attempted/);
    expect(JSON.parse(await readFile(join(stateDir(), "last-operation.json"), "utf8")).status).toBe(
      "incomplete",
    );
    await expect(dest.apply(review.id, names)).rejects.toThrow(/expired/);
    const after = (await snapshot()).manifest;
    expect(compare(origin, after).map((r) => r.action)).toEqual(["match", "install", "install"]);
    spy.mockRestore();
    const outstanding = names.slice(1);
    const retry = await dest.prepare(origin, after.token, outstanding);
    expect((await dest.apply(retry.id, outstanding)).every((row) => row.ok)).toBe(true);
    const complete = await snapshot();
    expect(compare(origin, complete.manifest).every((r) => r.action === "match")).toBe(true);
    expect(complete.inv.skills.every((s) => s.lock?.ref === s.lock?.commit)).toBe(true);
    const removal = new RemovalPlan();
    const token = complete.manifest.token;
    const first = await removal.prepare("alpha", token);
    await expect(removal.apply(first.id, "beta")).rejects.toThrow(/Unverified/);
    await expect(removal.apply("wrong-id", "alpha")).rejects.toThrow(/Unverified/);
    await removal.cancel();
    await expect(removal.apply(first.id, "alpha")).rejects.toThrow(/Unverified/);
    const second = await removal.prepare("alpha", token);
    const clock = vi.spyOn(Date, "now").mockReturnValue(second.expires + 1);
    try {
      await expect(removal.apply(second.id, "alpha")).rejects.toThrow(/expired/);
    } finally {
      clock.mockRestore();
    }
    expect((await snapshot()).manifest.token).toBe(token);
    const link = join(suiteRoot(), ".claude/skills/alpha");
    await rm(link);
    const missing = (await snapshot()).manifest;
    expect(compare(origin, missing)[0]?.action).toBe("repair");
    const repair = await dest.prepare(origin, missing.token, ["alpha"]);
    expect((await dest.apply(repair.id, ["alpha"]))[0]?.ok).toBe(true);
    expect(compare(origin, (await snapshot()).manifest)[0]?.action).toBe("match");
  } finally {
    spy.mockRestore();
    await dest.cancel();
  }
});
