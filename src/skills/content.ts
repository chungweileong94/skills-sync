import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { check, fingerprint, mapConcurrent, statEntry, unique } from "../common.ts";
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
    if (!info) return false;
    check(info.isDirectory(), "Unsafe parent directory: " + cursor);
  }
  return true;
}

export async function treeDigest(root: string) {
  const hash = createHash("sha256");
  const flag = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let files = 0,
    bytes = 0;
  const length = Buffer.alloc(8);
  const addLength = (size: number) => {
    length.writeBigUInt64BE(BigInt(size));
    hash.update(length);
  };
  const add = (value: string) => {
    addLength(Buffer.byteLength(value));
    hash.update(value);
  };
  async function streamFile(file: string, expected: Stats) {
    const handle = await open(file, flag);
    try {
      const info = await handle.stat();
      check(
        info.isFile() &&
          info.nlink === 1 &&
          info.dev === expected.dev &&
          info.ino === expected.ino &&
          info.mode === expected.mode &&
          info.size === expected.size,
        "File changed during verification",
      );
      let read = 0;
      const stream = handle.createReadStream({ autoClose: false, highWaterMark: 512 * 1024 });
      for await (const chunk of stream) {
        read += chunk.length;
        check(read <= info.size, "File changed during verification");
        hash.update(chunk);
      }
      check(read === info.size, "File changed during verification");
    } finally {
      await handle.close();
    }
  }
  async function readEntry(file: string) {
    const info = await lstat(file);
    check(++files <= 10000, "Too many entries in skill");
    if (info.isDirectory()) return { file };
    check(info.isFile() && info.nlink === 1, "Nested links and special files cannot be verified");
    bytes += info.size;
    check(bytes <= 128 * 1024 * 1024, "Skill exceeds the 128 MiB verification limit");
    const data = info.size <= 64 * 1024 ? await readFile(file, { flag }) : undefined;
    check(!data || data.length === info.size, "File changed during verification");
    return { file, info, data };
  }
  async function walk(dir: string, depth: number) {
    check(depth <= 40, "Skill directory is too deep");
    const names = (await readdir(dir, { encoding: "buffer" })).toSorted((a, b) =>
      Buffer.compare(a, b),
    );
    // Read ahead only a small window. Feed the hash in the same byte-sorted,
    // depth-first order on every machine, streaming large files one at a time.
    for (let i = 0; i < names.length; i += 8) {
      const paths = names.slice(i, i + 8).map((name) => join(dir, name.toString()));
      for (const { file, info, data } of await mapConcurrent(paths, readEntry)) {
        if (!info) {
          check((await lstat(file)).isDirectory(), "Directory changed during verification");
          await walk(file, depth + 1);
          continue;
        }
        add(relative(root, file).split(sep).join("/"));
        add(String(info.mode & 0o111));
        addLength(info.size);
        if (data) hash.update(data);
        else await streamFile(file, info);
      }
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
    if (!(await safeParent(ctx.cwd, path))) continue;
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
