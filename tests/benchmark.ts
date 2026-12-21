import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installSkills } from "skills";
import { PeerBatch } from "../src/peer/batch.ts";
import { inspect } from "../src/skills/content.ts";
import { remember } from "../src/skills/recovery.ts";
import { snapshot } from "../src/sync/inventory.ts";
import { Destination } from "../src/sync/plan.ts";
import { fixture, gitRepo, sandbox, suiteRoot } from "./sandbox.ts";
import "./e2e/offline.ts";

// Run through scripts/test.ts so all Git, agent, and lock paths are disposable.
const home = suiteRoot();
const count = Number(process.argv[2] ?? 40);
const groups = Number(process.argv[3] ?? Math.min(8, count));
assert(Number.isInteger(count) && count > 0 && count <= 500);
assert(Number.isInteger(groups) && groups > 0 && groups <= count);
const selected = Array.from({ length: count }, (_, i) => "skill-" + String(i).padStart(3, "0"));
const agents = join(home, ".agents");
const links = join(home, ".claude", "skills");
mkdirSync(join(home, ".codex"));
mkdirSync(links, { recursive: true });
const lock = new Map<string, { source: string; sourceType: string; commit?: string }>();
const routes: string[] = [];
for (let i = 0; i < groups; i++) {
  const root = sandbox("repo");
  const commit = gitRepo(root);
  const source = "fixture/tools-" + i;
  routes.push(
    '[url "' + pathToFileURL(root).href + '"]',
    "  insteadOf = https://github.com/" + source + ".git",
  );
  const names = selected.filter((_, index) => Math.floor((index * groups) / count) === i);
  for (const name of names) {
    fixture(root, name);
    symlinkSync(fixture(agents, name), join(links, name));
  }
  const sha = commit();
  for (const name of names) lock.set(name, { source, sourceType: "github", commit: sha });
}
writeFileSync(join(home, ".gitconfig"), routes.join("\n") + "\n");
const writeLock = () =>
  writeFileSync(
    join(agents, ".skill-lock.json"),
    JSON.stringify({ version: 3, skills: Object.fromEntries(lock) }),
  );
writeLock();

function report(label: string, samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b);
  console.info(label, sorted[Math.floor(sorted.length / 2)]?.toFixed(2), "ms");
}
async function time(label: string, run: () => void | Promise<void>, runs = 5) {
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await run();
    samples.push(performance.now() - start);
  }
  report(label, samples);
}
const cli = (...args: string[]) =>
  execFileSync(process.execPath, [resolve("dist/skills-sync"), ...args], {
    cwd: home,
    encoding: "utf8",
  });

console.info(
  count,
  count === 1 ? "skill across" : "skills across",
  groups,
  groups === 1 ? "local Git repository." : "local Git repositories.",
  "Median times on",
  process.version,
);
await time("CLI version", () => {
  assert(cli("--version").trim());
});
await time("CLI list", () => {
  assert.equal(JSON.parse(cli("list", "--json")).length, count);
});
const { inv, manifest } = await snapshot();
assert.equal(manifest.skills.length, count);
assert(manifest.skills.every((item) => item.pin));
await time("Verified snapshot", async () => {
  assert.deepEqual((await snapshot()).manifest, manifest);
});
async function preview() {
  const batch = new PeerBatch();
  try {
    const result = await batch.prepare({
      type: "previewBatch",
      operation: { action: "update", selected },
      token: manifest.token,
    });
    assert.deepEqual(result.ready, selected);
  } finally {
    await batch.cancel();
  }
}
await time("Update preview without receipts", preview, 3);
for (const skill of inv.skills) await remember(inv, skill, await inspect(inv, skill.name, skill));
await time("Update preview with receipts", preview);

async function syncPreview(label: string) {
  const { manifest: target } = await snapshot();
  await time(
    label,
    async () => {
      const destination = new Destination();
      try {
        const result = await destination.prepare(manifest, target.token, selected);
        assert.deepEqual(
          result.rows.map((row) => row.name),
          selected,
        );
        assert(result.rows.every((row) => !row.problem));
      } finally {
        await destination.cancel();
      }
    },
    3,
  );
}
for (const entry of lock.values()) delete entry.commit;
writeLock();
await syncPreview("Sync preview for missing commits");
renameSync(links, join(home, "saved-links"));
renameSync(agents, join(home, "saved-skills"));
await syncPreview("Sync preview for new installs");

// Measure a complete change separately from the read-only previews. Each sample
// starts with a fresh revision installed by Vercel, without Skills Sync receipts.
const repo = sandbox("updates");
const commit = gitRepo(repo);
const url = "https://github.com/fixture/updates.git";
writeFileSync(
  join(home, ".gitconfig"),
  '[url "' + pathToFileURL(repo).href + '"]\n  insteadOf = ' + url + "\n",
);
process.env.NODE_OPTIONS = "--import=" + new URL("./e2e/offline.ts", import.meta.url).href;
const names = selected.slice(0, 10);
const totals: number[] = [];
for (let i = 0; i < 3; i++) {
  for (const name of names) fixture(repo, name, "Before " + i);
  const before = commit();
  const installed = await installSkills(url, {
    cwd: home,
    scope: "global",
    agents: ["codex", "claude-code"],
    telemetry: false,
    lockfile: true,
  });
  assert.equal(installed.failed.length, 0);
  const { manifest: current } = await snapshot();
  assert.equal(current.skills.length, names.length);
  assert(current.skills.every((s) => s.pin?.commit === before));
  for (const name of names) fixture(repo, name, "After " + i);
  const after = commit();
  const batch = new PeerBatch();
  try {
    const start = performance.now();
    const review = await batch.prepare({
      type: "previewBatch",
      operation: { action: "update", selected: names },
      token: current.token,
    });
    assert.deepEqual(review.ready, names);
    await batch.apply(review.id, names);
    totals.push(performance.now() - start);
    const { manifest: result } = await snapshot();
    assert.equal(result.skills.length, names.length);
    assert(
      result.skills.every(
        (s, index) =>
          s.pin?.commit === after && s.pin.digest !== current.skills[index]?.pin?.digest,
      ),
    );
  } finally {
    await batch.cancel();
  }
}
report("Review and apply (" + names.length + " from one repo)", totals);
