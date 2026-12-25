import { expect, test, beforeAll } from "vite-plus/test";
import {
  appendFile,
  chmod,
  link,
  mkdir,
  readFile,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fixture, sandbox, suiteRoot } from "./sandbox.ts";
import { inventory, requireSkill } from "../src/skills/inventory.ts";
import { prepareAdd, prepareBatch, prepareChange, prepareRestore } from "../src/skills/manage.ts";
import { inspect, treeDigest } from "../src/skills/content.ts";
import { openSource } from "../src/skills/sources.ts";
import { stateDir } from "../src/config.ts";

beforeAll(() => {
  suiteRoot();
});
const cli = fileURLToPath(import.meta.resolve("skills/bin/cli.mjs"));

async function prepare(project: string, name = "review-test") {
  const repo = sandbox("repo");
  const dir = fixture(repo, name);
  const inv = await inventory("project", project);
  const source = await openSource(inv, repo);
  const review = await prepareAdd(inv, source, name, ["codex", "claude-code"]);
  return { inv, dir, source, review };
}

test("install and remove round trip through the official CLI with both agent placements", async () => {
  const project = sandbox();
  const { review } = await prepare(project);
  const path = join(project, ".agents/skills/review-test/SKILL.md");
  await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
  await review.apply();
  await review.dispose();
  expect(
    JSON.parse(
      execFileSync(process.execPath, [cli, "list", "--json"], { cwd: project, encoding: "utf8" }),
    ),
  ).toContainEqual(expect.objectContaining({ name: "review-test", status: "tracked" }));
  const after = await inventory("project", project);
  const skill = requireSkill(after, "review-test");
  const shape = await inspect(after, skill.name, skill);
  expect(shape.copies).toHaveLength(1);
  expect(shape.paths).toHaveLength(2);
  const remove = await prepareChange(after, skill, "remove");
  await remove.apply();
  expect((await inventory("project", project)).skills).toHaveLength(0);
  const record = JSON.parse(await readFile(join(stateDir(), "last-operation.json"), "utf8"));
  expect(record.status).toBe("verified");
  expect(
    await readFile(join(stateDir(), "backups", record.id, "copy-0", "SKILL.md"), "utf8"),
  ).toContain("A clean fixture");
});

test("untracked removal rechecks local files and backs up the reviewed contents", async () => {
  const project = sandbox();
  const dir = fixture(join(project, ".agents"), "local-only");
  const file = join(dir, "SKILL.md");
  const inv = await inventory("project", project);
  const skill = requireSkill(inv, "local-only");
  expect(skill.status).toBe("untracked");
  await expect(prepareChange(inv, skill, "update")).rejects.toThrow(/Missing source details/);
  const stale = await prepareChange(inv, skill, "remove");
  await appendFile(file, "local edits");
  await expect(stale.apply()).rejects.toThrow(/changed since review/);
  const review = await prepareChange(inv, skill, "remove");
  expect(review.details).toContain(dir);
  expect(review.removal).toBeUndefined();
  await review.apply();
  await expect(stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
  const record = JSON.parse(await readFile(join(stateDir(), "last-operation.json"), "utf8"));
  expect(
    await readFile(join(stateDir(), "backups", record.id, "copy-0", "SKILL.md"), "utf8"),
  ).toContain("local edits");
});

test("changed source, stale destination and untracked collisions never overwrite files", async () => {
  const project = sandbox();
  const { dir, review } = await prepare(project);
  await appendFile(join(dir, "SKILL.md"), "changed after preview");
  await expect(review.apply()).rejects.toThrow(/source changed/i);
  await review.dispose();
  const second = await prepare(project);
  const dest = join(project, ".agents/skills/review-test");
  await mkdir(dest, { recursive: true });
  await writeFile(join(dest, "mine"), "keep");
  await expect(second.review.apply()).rejects.toThrow(/Unmanaged/);
  await second.review.dispose();
  expect(await readFile(join(dest, "mine"), "utf8")).toBe("keep");
});

test("malformed lock pauses writes and protects local edits", async () => {
  const project = sandbox();
  const { review } = await prepare(project);
  await review.apply();
  await review.dispose();
  let inv = await inventory("project", project);
  const skill = requireSkill(inv, "review-test");
  const remove = await prepareChange(inv, skill, "remove");
  await appendFile(join(skill.path, "SKILL.md"), "my changes");
  await expect(remove.apply()).rejects.toThrow(/changed since review/);
  inv = await inventory("project", project);
  await expect(prepareChange(inv, requireSkill(inv, "review-test"), "update")).rejects.toThrow(
    /Local changes/,
  );
  await expect(prepareRestore(inv, ["codex"])).rejects.toThrow(/Local edits/);
  await writeFile(inv.lock, "{invalid");
  inv = await inventory("project", project);
  expect(inv.issue).toMatch(/invalid/i);
  await expect(prepareChange(inv, requireSkill(inv, "review-test"), "remove")).rejects.toThrow(
    /Writes paused/,
  );
  expect(await readFile(join(skill.path, "SKILL.md"), "utf8")).toContain("my changes");
});

test("digest covers executable bits and refuses links inside a skill", async () => {
  const root = sandbox(),
    dir = fixture(root, "hello");
  const script = join(dir, "script");
  await writeFile(script, "exit 0", { mode: 0o600 });
  const before = await treeDigest(dir);
  await chmod(script, 0o700);
  expect(await treeDigest(dir)).not.toBe(before);
  await symlink(join(dir, "SKILL.md"), join(dir, "alias"));
  await expect(treeDigest(dir)).rejects.toThrow(/links/);
});

test("parallel reads and streamed files preserve the original byte-ordered digest", async () => {
  const dir = sandbox();
  for (const name of [
    "SKILL.md",
    "README.md",
    "z",
    "a-1",
    "0",
    "zero",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "file.name",
    "Ωmega",
  ])
    await writeFile(join(dir, name), name === "zero" ? "" : name);
  await mkdir(join(dir, "a"));
  const run = join(dir, "a", "run");
  await writeFile(run, "echo hello");
  await chmod(run, 0o755);
  const data = join(dir, "a", "data.bin");
  await writeFile(data, Buffer.alloc(512 * 1024 + 17, 0xa5));
  // Captured with the original sequential implementation, including the empty file.
  const digest = "61769e228631dd7c4d8dd1fb0fceeeb476e11b816111f97ab4f62dbc00767442";
  expect(await treeDigest(dir)).toBe(digest);
  await appendFile(data, "modified");
  expect(await treeDigest(dir)).not.toBe(digest);
  await truncate(data, 128 * 1024 * 1024 + 1);
  await expect(treeDigest(dir)).rejects.toThrow(/128 MiB/);
  await truncate(data, 0);
  await link(run, join(dir, "also-run"));
  await expect(treeDigest(dir)).rejects.toThrow(/links/);
});

test("global changes stay in the test home, global tracked status cannot conceal an edit", async () => {
  const repo = sandbox();
  fixture(repo, "global-test");
  const inv = await inventory("global");
  expect(inv.cwd).toBe(suiteRoot());
  const source = await openSource(inv, repo);
  const review = await prepareAdd(inv, source, "global-test", ["codex", "claude-code"]);
  await review.apply();
  await review.dispose();
  const path = join(homedir(), ".agents/skills/global-test/SKILL.md");
  await appendFile(path, "local edit");
  const after = await inventory("global");
  const skill = requireSkill(after, "global-test");
  expect(skill.status).toBe("tracked");
  await expect(prepareChange(after, skill, "remove")).rejects.toThrow(/Local edits/);
  expect(await readFile(path, "utf8")).toContain("local edit");
});

test("project agent restrictions, skill exclusions and unsafe ignore files are respected", async () => {
  const project = sandbox(),
    repo = sandbox();
  fixture(repo, "review-test");
  const config = join(project, "skills.config.yaml");
  await writeFile(config, 'agents:\n  exclude: [claude-code]\nexclude: ["review-*"]\n');
  let inv = await inventory("project", project);
  const source = await openSource(inv, repo);
  try {
    await expect(prepareAdd(inv, source, "review-test", ["codex", "claude-code"])).rejects.toThrow(
      /allowed/,
    );
    await expect(prepareAdd(inv, source, "review-test", ["codex"])).rejects.toThrow(
      /exclu|matching|found/i,
    );
    await expect(stat(inv.lock)).rejects.toMatchObject({ code: "ENOENT" });
    const keep = join(repo, "mine");
    await writeFile(keep, "keep me");
    await symlink(keep, join(project, ".gitignore"));
    await writeFile(config, "gitignore: always\n");
    inv = await inventory("project", project);
    await expect(prepareAdd(inv, source, "review-test", ["codex"])).rejects.toThrow(
      /Unsafe project/,
    );
    expect(await readFile(keep, "utf8")).toBe("keep me");
  } finally {
    await source.dispose();
  }
});

test("project entries without content hashes cannot be trusted or changed", async () => {
  const project = sandbox();
  const { review, inv } = await prepare(project);
  await review.apply();
  await review.dispose();
  const raw = JSON.parse(await readFile(inv.lock, "utf8"));
  delete raw.skills["review-test"].computedHash;
  await writeFile(inv.lock, JSON.stringify(raw));
  const broken = await inventory("project", project);
  expect(broken.issue).toMatch(/content hash/);
  await expect(
    prepareChange(broken, requireSkill(broken, "review-test"), "remove"),
  ).rejects.toThrow(/Writes paused/);
  await expect(prepareRestore(broken, ["codex"])).rejects.toThrow(/Writes paused/);
});

test("a symlinked parent or divergent agent copy blocks local mutations", async () => {
  const project = sandbox(),
    outside = sandbox();
  await symlink(outside, join(project, ".agents"));
  await expect(prepare(project)).rejects.toThrow(/Unsafe parent/);
  const other = sandbox();
  await writeFile(join(other, "skills.config.yaml"), "mode: copy\n");
  const { review } = await prepare(other);
  await review.apply();
  await review.dispose();
  const file = join(other, ".claude/skills/review-test/SKILL.md");
  await appendFile(file, "private edit");
  const inv = await inventory("project", other);
  await expect(prepareChange(inv, requireSkill(inv, "review-test"), "remove")).rejects.toThrow(
    /copies differ/,
  );
  expect(await readFile(file, "utf8")).toContain("private edit");
});

test("a single agent using copy mode can install and remove without creating a shared copy", async () => {
  const project = sandbox(),
    repo = sandbox();
  fixture(repo, "one-target");
  await mkdir(join(project, ".claude"));
  const inv = await inventory("project", project);
  const source = await openSource(inv, repo);
  try {
    const review = await prepareAdd(inv, source, "one-target", ["claude-code"]);
    await review.apply();
    const after = await inventory("project", project);
    const only = requireSkill(after, "one-target");
    expect(only.path).toBe(join(project, ".claude/skills/one-target"));
    await expect(stat(join(project, ".agents/skills/one-target"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const remove = await prepareChange(after, only, "remove");
    await remove.apply();
    await expect(stat(only.path)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await source.dispose();
  }
});

test("an explicitly allowed shared target works before the agent creates its own user directory", async () => {
  const project = sandbox(),
    repo = sandbox();
  fixture(repo, "shared-test");
  await writeFile(
    join(project, "skills.config.yaml"),
    "agents:\n  include: [codex]\n  default: [codex]\n",
  );
  const inv = await inventory("project", project);
  const source = await openSource(inv, repo);
  try {
    const review = await prepareAdd(inv, source, "shared-test", ["codex"]);
    await review.apply();
    const after = await inventory("project", project);
    const remove = await prepareChange(after, requireSkill(after, "shared-test"), "remove");
    await remove.apply();
    expect((await inventory("project", project)).skills).toHaveLength(0);
  } finally {
    await source.dispose();
  }
});

test("updates reject a hidden or excluded agent copy before preview and again at apply", async () => {
  const project = sandbox(),
    repo = sandbox();
  fixture(repo, "hidden-copy");
  await writeFile(
    join(project, "skills.config.yaml"),
    "mode: copy\nagents:\n  exclude: [claude-code]\n",
  );
  const inv = await inventory("project", project);
  const source = await openSource(inv, repo);
  try {
    const review = await prepareAdd(inv, source, "hidden-copy", ["codex"]);
    await review.apply();
  } finally {
    await source.dispose();
  }
  const before = await inventory("project", project);
  const update = await prepareChange(before, requireSkill(before, "hidden-copy"), "update");
  const other = join(project, ".claude/skills/hidden-copy");
  await mkdir(other, { recursive: true });
  const file = join(other, "SKILL.md");
  await writeFile(file, "no valid frontmatter\nkeep my private copy\n");
  await expect(update.apply()).rejects.toThrow(/Unmanaged path/);
  const after = await inventory("project", project);
  await expect(prepareChange(after, requireSkill(after, "hidden-copy"), "update")).rejects.toThrow(
    /Unmanaged path/,
  );
  expect(await readFile(file, "utf8")).toContain("private copy");
});

test("project updates reject dynamically discovered subagent layouts before and after review", async () => {
  const project = sandbox();
  const { review } = await prepare(project);
  await review.apply();
  await review.dispose();
  const before = await inventory("project", project);
  const update = await prepareChange(before, requireSkill(before, "review-test"), "update");
  const other = join(project, "agent/subagents/another/skills/review-test");
  await mkdir(other, { recursive: true });
  const file = join(other, "notes");
  await writeFile(file, "private subagent data");
  await expect(update.apply()).rejects.toThrow(/subagents/);
  const after = await inventory("project", project);
  await expect(prepareChange(after, requireSkill(after, "review-test"), "update")).rejects.toThrow(
    /subagents/,
  );
  expect(await readFile(file, "utf8")).toBe("private subagent data");
});

test("unsupported flat files and subagent targets cannot be updated implicitly", async () => {
  const project = sandbox();
  const { review, inv } = await prepare(project);
  await review.apply();
  await review.dispose();
  const dir = join(project, "agent/skills");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "review-test.md"), "my flat file");
  const after = await inventory("project", project);
  await expect(prepareChange(after, requireSkill(after, "review-test"), "update")).rejects.toThrow(
    /Unmanaged path/,
  );
  const lock = JSON.parse(await readFile(inv.lock, "utf8"));
  lock.skills["review-test"].subagents = ["other"];
  await writeFile(inv.lock, JSON.stringify(lock));
  const another = await inventory("project", project);
  await expect(
    prepareChange(another, requireSkill(another, "review-test"), "update"),
  ).rejects.toThrow(/subagents/);
  await expect(prepareRestore(another, ["codex"])).rejects.toThrow(/subagents/);
});

test("credentialed and signed URLs fail before resolving or writing in either scope", async () => {
  for (const scope of ["global", "project"] as const) {
    const inv = await inventory(scope, sandbox());
    const before = await inventory(scope, inv.cwd);
    for (const url of [
      "https://files.invalid/a.zip?sig=secret",
      "https://id:token@files.invalid/b.zip",
    ]) {
      await expect(openSource(inv, url)).rejects.toThrow(/without credentials or query/);
    }
    const after = await inventory(scope, inv.cwd);
    expect(after.generation).toBe(before.generation);
    expect(after.skills).toEqual(before.skills);
  }
});

test("a batch rechecks later files after an earlier write", async () => {
  const project = sandbox();
  for (const name of ["first", "later"]) {
    const { review } = await prepare(project, name);
    await review.apply();
    await review.dispose();
  }
  const inv = await inventory("project", project);
  const later = join(requireSkill(inv, "later").path, "SKILL.md");
  const { review } = await prepareBatch(
    inv,
    ["first", "later"].map((name) => ({
      name,
      prepare: async () => {
        const part = await prepareChange(inv, requireSkill(inv, name), "remove");
        if (name === "first") {
          const run = part.run;
          part.run = async (...args) => {
            const result = await run(...args);
            await appendFile(later, "concurrent edit");
            return result;
          };
        }
        return part;
      },
    })),
    "Remove",
  );
  await expect(review.apply()).rejects.toThrow(/changed since review|Local changes/);
  expect(await readFile(later, "utf8")).toContain("concurrent edit");
  await review.dispose();
});
