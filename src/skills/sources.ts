import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { installSkills, resolveSource, type SkillSource } from "skills";
import { check, commitPattern, literalName, slugPattern } from "../common.ts";
import { contains, inspect, treeDigest, type Footprint } from "./content.ts";
import {
  agentRoot,
  checkIncluded,
  effectivePaths,
  inventory,
  requireSkill,
  type Context,
  type Inventory,
  type Skill,
} from "./inventory.ts";
import { previousDigest, remember } from "./recovery.ts";

export type Selection = { original: string; name: string };
export type PreparedInstall = Selection & {
  source: SkillSource;
  agents: string[];
  digest: string;
};

export function githubUrl(repo: string) {
  check(slugPattern.test(repo), "Invalid GitHub repository.");
  return "https://github.com/" + repo + ".git";
}

export function checkSourceUrl(input: string) {
  const url = URL.parse(input);
  if (url) {
    const web = url.protocol === "http:" || url.protocol === "https:";
    check(
      !url.password && !(web && (url.username || url.search)),
      "Use a stable source URL without credentials or query parameters. Configure Git authentication separately.",
    );
  }
}

export function updateSelector(inv: Inventory, skill: Skill) {
  const lock = inv.guards.get(skill.name);
  check(lock && skill.source, "Missing source details for " + skill.name);
  const git = lock.sourceType === "git" || lock.sourceType === "gitlab";
  const value = git ? (lock.sourceUrl ?? skill.source) : skill.source;
  check(
    !value.startsWith("-") &&
      !/[\p{Cc}\p{Cf}]/u.test(value) &&
      (!git || value.includes(":") || /^[./]/.test(value)),
    "Cannot limit this update to the selected source. Review the source with the stock CLI.",
  );
  checkSourceUrl(value);
  return value;
}

export async function openSource(ctx: Context, input: string, signal?: AbortSignal) {
  const trimmed = input.trim();
  check(
    trimmed.length > 0 && !trimmed.startsWith("-") && !/[\p{Cc}\p{Cf}]/u.test(trimmed),
    "Enter a repository or a local path.",
  );
  checkSourceUrl(trimmed);
  const source = trimmed.startsWith(".")
    ? resolve(ctx.scope === "global" ? process.cwd() : ctx.cwd, trimmed)
    : trimmed;
  return resolveSource(source, { ...ctx, signal, onWarning: (w) => ctx.warnings.push(w.message) });
}

function select(handle: SkillSource, selection: Selection) {
  const { original, name } = selection;
  literalName(name);
  literalName(original);
  const info = handle.skills.find((s) => s.name === original);
  check(info && !info.duplicates, "Missing or ambiguous skill in source: " + original);
  return {
    skills: [original],
    rename: name === original ? undefined : { [original]: name },
    duplicates: "error" as const,
    symlinks: "reject" as const,
  };
}

function ensureResult(
  result: Awaited<ReturnType<typeof installSkills>>,
  name: string,
  agents: string[],
) {
  check(!result.failed.length, result.failed.map((f) => f.message).join(", "));
  check(!result.skipped.length, "Some target directories are missing");
  check(
    result.installed.length === agents.length &&
      agents.every((a) => result.installed.some((i) => i.agent === a && i.skill === name)),
    "No matching installation. Check agent settings and skill exclusions.",
  );
}

export async function stage(ctx: Context, source: SkillSource, selection: Selection) {
  checkSourceUrl(source.source.url);
  checkIncluded(ctx, selection.name, selection.original);
  const cwd = await mkdtemp(join(tmpdir(), "skills-sync-stage-"));
  try {
    const result = await installSkills(source, {
      cwd,
      scope: "project",
      config: { ...ctx.config, agents: undefined },
      ...select(source, selection),
      agents: ["universal"],
      mode: "copy",
      lockfile: false,
      gitignore: false,
      telemetry: false,
    });
    ensureResult(result, selection.name, ["universal"]);
    const [installed] = result.installed;
    check(installed, "No staged installation.");
    return await treeDigest(installed.path);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

// A source belongs to one review session and can be shared by several selected skills.
export class Sources {
  private handles = new Map<string, Promise<SkillSource>>();
  private ctx: Context;
  private signal?: AbortSignal;
  constructor(ctx: Context, signal?: AbortSignal) {
    this.ctx = ctx;
    this.signal = signal;
  }
  async pinned(repo: string, commit: string) {
    return this.revision(githubUrl(repo), commit, "github");
  }

  async revision(url: string, commit: string, type: string) {
    checkSourceUrl(url);
    check(commitPattern.test(commit), "Expected a full commit.");
    const key = JSON.stringify([type, url, commit]);
    let pending = this.handles.get(key);
    if (!pending) {
      pending = resolveSource(url, { ...this.ctx, ref: commit, signal: this.signal });
      this.handles.set(key, pending);
    }
    const source = await pending;
    check(
      source.source.type === type &&
        source.source.commit === commit &&
        (type === "github"
          ? source.source.url.toLowerCase() === url.toLowerCase()
          : source.source.url === url),
      "Could not verify the original repository and commit",
    );
    return source;
  }
  async dispose(keep?: ReadonlySet<SkillSource>) {
    const handles = [...this.handles];
    this.handles.clear();
    await Promise.allSettled(
      handles.map(async ([key, pending]) => {
        const source = await pending;
        if (keep?.has(source)) this.handles.set(key, pending);
        else await source.dispose();
      }),
    );
  }
}

export async function verifyOriginal(
  inv: Inventory,
  skill: Skill,
  footprint: Footprint,
  pool: Sources,
) {
  check(
    footprint.digest && skill.status !== "missing",
    "Missing installed files for " + skill.name,
  );
  check(
    skill.status !== "modified",
    "Local changes detected. Keep your edits to " + skill.name + " safe before continuing.",
  );
  check(
    skill.status === "tracked" && skill.lock,
    "Untracked skill. Keep it local or import a verified source.",
  );
  let old = await previousDigest(inv, skill);
  const { sourceType, commit } = skill.lock;
  if (!old && commit && skill.source && ["github", "gitlab", "git"].includes(sourceType)) {
    const handle =
      sourceType === "github"
        ? await pool.pinned(skill.source, commit)
        : await pool.revision(updateSelector(inv, skill), commit, sourceType);
    old = await stage(inv, handle, { name: skill.name, original: skill.renamedFrom ?? skill.name });
  }
  // Project tracking normalizes line endings and omits executable bits and
  // some files. A matching Vercel status alone cannot authorize replacement.
  check(
    old,
    "Cannot verify the previous contents of " +
      skill.name +
      ". Keep a backup and review the original with the stock CLI.",
  );
  check(
    old === footprint.digest,
    "Local edits detected in " + skill.name + ". Keep the edited copy and review it first.",
  );
}

export async function installPrepared(inv: Inventory, op: PreparedInstall) {
  const { source, name, agents } = op;
  if (source.source.type === "local") {
    const local = source.source.url;
    for (const path of effectivePaths(inv, name, agents))
      check(
        !contains(local, path) && !contains(path, local),
        "Source overlaps the installation directory",
      );
    check((await stage(inv, source, op)) === op.digest, "The local source changed during review.");
  }
  const result = await installSkills(source, {
    cwd: inv.cwd,
    scope: inv.scope,
    config: inv.config,
    ...select(source, op),
    agents,
    lockfile: true,
    telemetry: false,
    onWarning: (w) => inv.warnings.push(w.message),
  });
  ensureResult(result, name, agents);
  const after = await inventory(inv.scope, inv.cwd);
  check(!after.issue, after.issue ?? "Unreadable lock after install");
  const skill = requireSkill(after, name);
  const state = await inspect(after, name, skill);
  check(
    state.digest === op.digest && skill.status === "tracked",
    "Installed content or lock entry differs from the preview",
  );
  for (const agent of agents)
    check(
      state.paths.includes(join(agentRoot(inv, agent), name)),
      "Missing placement for " + agent,
    );
  if (source.source.commit)
    check(
      skill.lock?.commit === source.source.commit,
      "Installed revision differs from the reviewed commit",
    );
  if (source.source.type === "github") {
    check(
      skill.lock?.ref === source.source.ref,
      "Installed revision policy differs from the preview",
    );
    check(
      skill.source && source.source.url.toLowerCase() === githubUrl(skill.source).toLowerCase(),
      "Repository identity changed during installation",
    );
  }
  check(
    (skill.renamedFrom ?? skill.name) === op.original,
    "Original skill name changed during installation",
  );
  await remember(after, skill, state);
  return after;
}
