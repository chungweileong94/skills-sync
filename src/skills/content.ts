import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { check, fingerprint, statEntry, unique } from "../common.ts";
import { agentRoot, type Context, type Skill } from "./inventory.ts";

export function contains(parent: string, child: string) {
  const rel = relative(parent, child);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

// Never traverse a symlink in a parent directory when inspecting a prospective write.
export async function safeParent(root: string, target: string) {
  const parent = dirname(target);
  check(contains(root, parent), "Target outside the selected scope: " + target);
  let cursor = root;
  for (const part of relative(root, parent).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    const info = await statEntry(cursor);
    if (!info) break;
    check(info.isDirectory(), "Unsafe parent directory: " + cursor);
  }
}

export async function treeDigest(root: string) {
  const hash = createHash("sha256");
  let files = 0,
    bytes = 0;
  const add = (v: Buffer | string) => {
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(Buffer.byteLength(v)));
    hash.update(length).update(v);
  };
  async function walk(dir: string, depth: number) {
    check(depth <= 40, "Skill directory is too deep");
    const names = (await readdir(dir)).toSorted((a, b) =>
      Buffer.compare(Buffer.from(a), Buffer.from(b)),
    );
    for (const name of names) {
      const file = join(dir, name);
      const info = await lstat(file);
      check(++files <= 10000, "Too many entries in skill");
      if (info.isDirectory()) {
        await walk(file, depth + 1);
        continue;
      }
      check(info.isFile() && info.nlink === 1, "Nested links and special files cannot be verified");
      bytes += info.size;
      check(bytes <= 128 * 1024 * 1024, "Skill exceeds the 128 MiB verification limit");
      add(relative(root, file).split(sep).join("/"));
      add(String(info.mode & 0o111));
      add(await readFile(file));
    }
  }
  check((await lstat(root)).isDirectory(), "Expected a regular skill directory");
  check((await statEntry(join(root, "SKILL.md")))?.isFile(), "No regular SKILL.md in " + root);
  await walk(root, 0);
  return hash.digest("hex");
}

export type Footprint = { paths: string[]; copies: string[]; digest?: string; stamp: string };

export function installedPaths(skill: Skill) {
  return unique([skill.path, ...skill.targets.map((t) => t.path)]).map((p) => resolve(p));
}

export async function inspect(
  ctx: Context,
  name: string,
  skill?: Skill,
  prospective: string[] = [],
): Promise<Footprint> {
  const canonical = join(agentRoot(ctx, "universal"), name);
  const actual = skill ? installedPaths(skill) : [];
  const paths: string[] = [],
    copies = new Map<string, string>(),
    placements: string[][] = [];
  for (const path of unique([...actual, ...prospective, canonical]).toSorted()) {
    await safeParent(ctx.cwd, path);
    const entry = await statEntry(path);
    if (!entry) continue;
    check(
      skill && actual.includes(path) && skill.status !== "missing",
      "Unmanaged path already exists: " + path,
    );
    check(
      path === canonical ||
        skill.targets.some((t) => t.path === path && join(agentRoot(ctx, t.agent), name) === path),
      "Unexpected target for " + name + ": " + path,
    );
    let dest = path;
    if (entry.isSymbolicLink()) {
      check(path !== canonical, "Shared skill is an external link: " + name);
      await safeParent(ctx.cwd, canonical);
      check((await statEntry(canonical))?.isDirectory(), "Broken or external agent link: " + path);
      check((await realpath(path)) === (await realpath(canonical)), "External agent link: " + path);
      dest = canonical;
    }
    if (!copies.has(dest)) copies.set(dest, await treeDigest(dest));
    paths.push(path);
    placements.push([path, dest]);
  }
  if (skill && skill.status !== "missing") {
    check(
      paths.length > 0 && skill.targets.every((t) => paths.includes(t.path)),
      "A skill placement is missing. Refresh the inventory.",
    );
  }
  check(
    new Set(copies.values()).size <= 1,
    "Agent copies differ. Review them before making changes.",
  );
  const digest = copies.values().next().value;
  const stamp = fingerprint([
    placements,
    digest,
    skill?.source,
    skill?.renamedFrom,
    skill?.lock,
    skill?.status,
  ]);
  return { paths, copies: [...copies.keys()], digest, stamp };
}
