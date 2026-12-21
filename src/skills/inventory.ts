import { homedir } from "node:os";
import { join, posix, resolve } from "node:path";
import {
  detectAgents,
  getSupportedAgents,
  listSkills,
  loadConfig,
  type InstalledSkillInfo,
  type Scope,
  type SkillsConfig,
} from "skills";
import { z } from "zod";
import {
  check,
  clean,
  fingerprint,
  message,
  parseJson,
  readOptional,
  statEntry,
  unique,
} from "../common.ts";

export type Skill = InstalledSkillInfo;
export type Context = {
  cwd: string;
  scope: Scope;
  config: SkillsConfig;
  detected: string[];
  allowed: string[];
  warnings: string[];
};
export type Inventory = Context & {
  skills: readonly Skill[];
  lock: string;
  gitignore?: string;
  generation: string;
  lockDigest: string;
  guards: ReadonlyMap<string, LockGuard>;
  issue?: string;
};

export function agentRoot(ctx: Pick<Context, "scope" | "cwd">, id: string) {
  const agent = getSupportedAgents().find((a) => a.id === id);
  check(agent, "Unknown agent " + id);
  // In 1.11 the API reports native global directories even for shared readers.
  // Both Antigravity clients still read their separate global directory.
  const shared = agent.universal && id !== "antigravity" && id !== "antigravity-cli";
  const root =
    ctx.scope === "global" && !shared
      ? agent.globalSkillsDir
      : join(ctx.cwd, agent.projectSkillsDir);
  check(root, "No " + ctx.scope + " directory for " + id);
  return resolve(root);
}

export function suggestedAgents(ctx: Context) {
  const ids = ctx.config.agents?.default?.length ? ctx.config.agents.default : ctx.detected;
  return unique(ids.length ? ids : ctx.allowed.includes("universal") ? ["universal"] : []);
}

export function configuredAgents(ctx: Context, preferred: readonly string[] = []) {
  const pick = preferred.length ? unique(preferred) : suggestedAgents(ctx);
  check(
    pick.length > 0 && pick.every((id) => ctx.allowed.includes(id)),
    "Choose agents allowed by your skills configuration.",
  );
  return pick;
}

export async function context(scope: Scope, project = process.cwd()): Promise<Context> {
  // Keep project files out of global operations, even if launched in a repository.
  const cwd = resolve(scope === "global" ? homedir() : project);
  const warnings: string[] = [];
  const { config } = await loadConfig({
    cwd,
    local: scope === "project",
    onWarning: (w) => warnings.push(clean(w.message)),
  });
  const allowed = getSupportedAgents()
    .filter(
      (a) =>
        (scope === "project" || a.globalSkillsDir) &&
        (!config.agents?.include || config.agents.include.includes(a.id)) &&
        !config.agents?.exclude?.includes(a.id),
    )
    .map((a) => a.id);
  const detected = (await detectAgents({ cwd, config })).agents
    .map((a) => a.id)
    .filter((a) => allowed.includes(a));
  return { cwd, scope, config, allowed, detected, warnings };
}

// listSkills can treat an unreadable lock as empty. Check it independently.
// Only the packaged CLI knows about sourceUrl and subagent destinations.
// These guards restrict CLI side effects. Metadata repair validates the full lock separately.
const guardSchema = z.object({
  source: z.string().min(1),
  sourceType: z.string().min(1),
  sourceUrl: z.string().min(1).optional(),
  computedHash: z.string().optional(),
  subagents: z.array(z.string()).optional(),
});
type LockGuard = z.infer<typeof guardSchema>;
const lockSchema = z.object({
  version: z.number().int().positive(),
  skills: z.record(z.string(), guardSchema),
});
async function inspectLock(path: string, scope: Scope, skills: readonly Skill[]) {
  const entry = await statEntry(path);
  if (!entry) return { raw: "", guards: new Map<string, LockGuard>() };
  check(entry.isFile(), "Expected a regular lockfile at " + path);
  const raw = await readOptional(path);
  check(raw, "Empty skills lockfile at " + path);
  const parsed = lockSchema.safeParse(parseJson(raw, path));
  check(parsed.success, "Invalid skills lockfile at " + path);
  const { version, skills: entries } = parsed.data;
  check(version <= (scope === "project" ? 2 : 3), "Unsupported skills lock version at " + path);
  const tracked = skills.filter((s) => s.status !== "untracked");
  check(
    tracked.length === Object.keys(entries).length,
    "The skills inventory does not cover all lock entries at " + path,
  );
  if (scope === "project") {
    // A missing hash makes listSkills report "tracked" without checking the files.
    for (const [name, entry] of Object.entries(entries))
      check(
        entry.computedHash && /^[0-9a-f]{64}$/.test(entry.computedHash),
        "Missing or invalid project content hash for " + name,
      );
  }
  return { raw, guards: new Map(Object.entries(entries)) };
}

export async function inventory(scope: Scope, project?: string): Promise<Inventory> {
  const ctx = await context(scope, project);
  const result = await listSkills({
    ...ctx,
    onWarning: (w) => ctx.warnings.push(clean(w.message)),
  });
  const lock = result.lockFiles[scope];
  let issue: string | undefined;
  let raw = "";
  let guards = new Map<string, LockGuard>();
  let ignore: string | undefined;
  const gitignore =
    scope === "project" && ctx.config.gitignore === "always"
      ? join(ctx.cwd, ".gitignore")
      : undefined;
  try {
    ({ raw, guards } = await inspectLock(lock, scope, result.skills));
    if (gitignore) {
      const info = await statEntry(gitignore);
      check(
        !info || (info.isFile() && info.nlink === 1),
        "Unsafe project .gitignore. Expected a regular file.",
      );
      ignore = await readOptional(gitignore);
    }
  } catch (e) {
    issue = message(e);
  }
  const skills = [...result.skills].sort((a, b) => a.name.localeCompare(b.name));
  return {
    ...ctx,
    skills,
    lock,
    gitignore,
    guards,
    lockDigest: fingerprint(raw),
    generation: fingerprint([raw, ctx.config, ctx.detected, ctx.cwd, ignore]),
    issue,
  };
}

export function writable(inv: Inventory) {
  check(!inv.issue, "Writes paused. " + inv.issue);
  check(
    inv.scope !== "project" || resolve(inv.cwd) !== resolve(homedir()),
    "Choose a project outside your home root.",
  );
  check(
    inv.config.lockfile !== false,
    "Vercel lock tracking is disabled. Enable it before changing skills here.",
  );
}
// The 1.11 CLI bypasses name exclusions during frozen restore and update.
// Check both names, including aliases that the install API only assigns later.
export function checkIncluded(ctx: Context, name: string, original = name) {
  const normalized = (value: string) => value.toLowerCase().replace(/[\s_]+/g, "-");
  for (const pattern of ctx.config.exclude ?? []) {
    for (const value of unique([name, original])) {
      check(
        normalized(value) !== normalized(pattern.replaceAll("\\,", ",")) &&
          !posix.matchesGlob(value.toLowerCase(), pattern.toLowerCase()),
        "Skill excluded by your Vercel configuration: " + value + " (" + pattern + ")",
      );
    }
  }
}

export function findSkill(inv: Inventory, name: string) {
  const matches = inv.skills.filter((s) => s.name.toLowerCase() === name.toLowerCase());
  check(matches.length <= 1, "Conflicting skills named " + name);
  return matches[0];
}
export function requireSkill(inv: Inventory, name: string) {
  const skill = findSkill(inv, name);
  check(skill && skill.name === name, "Skill not found in " + inv.scope + " scope: " + name);
  return skill;
}

export function installationMode(ctx: Context, agents: readonly string[]) {
  const mode = ctx.config.mode ?? "auto";
  if (mode !== "auto") return mode;
  return unique(agents.map((a) => agentRoot(ctx, a))).length > 1 ? "symlink" : "copy";
}

export function otherReaders(ctx: Context, agents: readonly string[], existing?: Skill) {
  const targets = targetRoots(ctx, agents);
  const shared = ctx.detected.filter((a) => targets.includes(agentRoot(ctx, a)));
  return unique([...shared, ...(existing?.targets.map((t) => t.agent) ?? [])]).filter(
    (id) => !agents.includes(id),
  );
}

function targetRoots(
  ctx: Context,
  agents: readonly string[],
  mode = installationMode(ctx, agents),
) {
  const roots = agents.map((a) => agentRoot(ctx, a));
  if (mode === "symlink") roots.push(agentRoot(ctx, "universal"));
  return unique(roots);
}

export function effectivePaths(
  ctx: Context,
  name: string,
  agents: readonly string[],
  mode = installationMode(ctx, agents),
) {
  return targetRoots(ctx, agents, mode).map((root) => join(root, name));
}
