import { join } from "node:path";
import { getSupportedAgents, removeSkills, type SkillSource } from "skills";
import {
  check,
  fingerprint,
  mapConcurrent,
  message as reason,
  literalName,
  slugPattern,
  unique,
} from "../common.ts";
import { runCli, type Suspend } from "./cli.ts";
import { inspect, type Footprint } from "./content.ts";
import {
  agentRoot,
  checkIncluded,
  configuredAgents,
  effectivePaths,
  findSkill,
  inventory,
  installationMode,
  otherReaders,
  requireSkill,
  writable,
  type Inventory,
  type Skill,
} from "./inventory.ts";
import { canRepair, matchingCommit, saveCommit } from "./repair.ts";
import { recoverable, remember, serialize } from "./recovery.ts";
import {
  githubUrl,
  installPrepared,
  openSource,
  Sources,
  stage,
  verifyOriginal,
  updateSelector,
} from "./sources.ts";

export type SkillRevision = {
  name: string;
  repo: string;
  original: string;
  commit: string;
  digest: string;
};
type ReviewResult = string | { message: string; updated: SkillRevision };

export type Review = {
  removal?: SkillRevision & { agents: string[] };
  title: string;
  details: string[];
  apply: (suspend?: Suspend) => Promise<ReviewResult>;
  dispose: () => Promise<void>;
};

type Change = {
  name: string;
  before: Footprint;
  prospective: string[];
};

type Work = (options: {
  suspend?: Suspend;
  record?: (after: Inventory) => void;
  pool: Sources;
}) => Promise<ReviewResult>;
type Prepared = Review & {
  changes: Change[];
  run: Work;
  placement?: { agents: string[]; readers: string[]; mode: "copy" | "symlink" | "existing" };
};

async function recheck(now: Inventory, changes: Change[]) {
  await mapConcurrent(changes, async (change) => {
    const current = await inspect(
      now,
      change.name,
      findSkill(now, change.name),
      change.prospective,
    );
    check(current.stamp === change.before.stamp, "Files changed since review: " + change.name);
  });
}

function review(
  inv: Inventory,
  title: string,
  details: string[],
  changes: Change[],
  work: Work,
  source?: SkillSource,
): Prepared {
  let active = true;
  return {
    title,
    details,
    changes,
    run: work,
    dispose: async () => {
      active = false;
      await source?.dispose();
    },
    apply: async (suspend) => {
      check(active, "Review expired. Start again.");
      active = false;
      return serialize(async () => {
        const now = await inventory(inv.scope, inv.cwd);
        writable(now);
        check(now.generation === inv.generation, "The lock or settings changed. Review again.");
        await recheck(now, changes);
        return recoverable(
          inv,
          title,
          changes.map((c) => c.before),
          // Post-write checks share only exact revisions fetched during this apply.
          () => withSources(now, (pool) => work({ suspend, pool })),
        );
      });
    },
  };
}

export async function prepareAdd(
  inv: Inventory,
  source: SkillSource,
  original: string,
  targets: string[],
  replace?: Skill,
): Promise<Prepared> {
  writable(inv);
  const name = literalName(replace?.name ?? original);
  const existing = findSkill(inv, name);
  check(
    !existing || existing === replace,
    "A skill already uses that name. Review it before replacing it.",
  );
  const agents = configuredAgents(inv, targets);
  check(!agents.includes("eve"), "Use the stock CLI for Eve flat files and subagents.");
  const prospective = effectivePaths(inv, name, agents);
  const before = await inspect(inv, name, existing, prospective);
  if (existing) {
    checkLayout(inv, existing);
    check(
      existing.lock?.sourceType === "github" &&
        existing.source &&
        source.source.type === "github" &&
        source.source.url.toLowerCase() === githubUrl(existing.source).toLowerCase() &&
        (existing.renamedFrom ?? existing.name) === original,
      "Source changed",
    );
    check(
      before.copies.every((p) => prospective.includes(p)),
      "Select all installed copies before replacing this skill",
    );
    await verifyCurrent(inv, existing, before);
  }
  const op = {
    name,
    original,
    source,
    agents,
    digest: await stage(inv, source, { original, name }),
  };
  const readers = otherReaders(inv, agents, existing);
  const title = (replace ? "Follow upstream · " : "Install · ") + name;
  const prepared = review(
    inv,
    title,
    [
      source.source.input,
      ...(source.source.input !== source.source.url ? ["Resolved · " + source.source.url] : []),
      ...(name !== original ? ["Published as · " + original] : []),
      source.source.commit ?? "Verified staged files · " + op.digest.slice(0, 12),
      "Agents · " + agents.join(", "),
      "Placement · " +
        (installationMode(inv, agents) === "symlink"
          ? "Shared copy with agent links"
          : "Copy into each target directory"),
      ...(readers.length ? ["Other readers · " + readers.join(", ")] : []),
      ...prospective,
      ...(inv.gitignore ? ["Update the managed ignore block in " + inv.gitignore] : []),
      ...inv.warnings,
      "Review the source before trusting it. The API does not prompt for audits.",
    ],
    [{ name, before, prospective }],
    async ({ record }) => {
      const next = await installPrepared(inv, op);
      record?.(next);
      return (replace ? "Following upstream · " : "Installed · ") + name;
    },
    source,
  );
  prepared.placement = { agents, readers, mode: installationMode(inv, agents) };
  return prepared;
}

async function withSources<T>(
  inv: Inventory,
  work: (pool: Sources) => Promise<T>,
  signal?: AbortSignal,
) {
  const pool = new Sources(inv, signal);
  try {
    return await work(pool);
  } finally {
    await pool.dispose();
  }
}

function verifyCurrent(
  inv: Inventory,
  skill: Skill,
  before: Footprint,
  pool?: Sources,
  signal?: AbortSignal,
) {
  const verify = (sources: Sources) => verifyOriginal(inv, skill, before, sources);
  return pool ? verify(pool) : withSources(inv, verify, signal);
}

function placementAgents(inv: Inventory, skill: Skill) {
  const ids = unique(skill.targets.map((t) => t.agent)).filter((a) => inv.allowed.includes(a));
  // A shared directory can exist before Vercel detects a single reader.
  // Restrict our fallback to the neutral target or explicitly configured readers.
  const shared = agentRoot(inv, "universal");
  if (skill.path === join(shared, skill.name) && !ids.some((id) => agentRoot(inv, id) === shared)) {
    const configured = [
      "universal",
      ...(inv.config.agents?.default ?? []),
      ...(inv.config.agents?.include ?? []),
    ];
    const reader = configured.find(
      (id) => inv.allowed.includes(id) && agentRoot(inv, id) === shared,
    );
    if (reader) ids.push(reader);
  }
  check(
    ids.length &&
      skill.targets.every((t) => ids.some((id) => join(agentRoot(inv, id), skill.name) === t.path)),
    "Current agent restrictions prevent a change to all placements",
  );
  return ids;
}

export async function follow(inv: Inventory, skill: Skill, signal?: AbortSignal) {
  check(
    skill.source &&
      slugPattern.test(skill.source) &&
      skill.lock?.sourceType === "github" &&
      skill.lock.ref,
    "Select a pinned GitHub skill.",
  );
  const source = await openSource(inv, githubUrl(skill.source), signal);
  try {
    return await prepareAdd(
      inv,
      source,
      skill.renamedFrom ?? skill.name,
      placementAgents(inv, skill),
      skill,
    );
  } catch (e) {
    await source.dispose();
    throw e;
  }
}

function checkLayout(inv: Inventory, skill: Skill) {
  const guard = inv.guards.get(skill.name);
  check(
    !guard?.subagents?.length && !skill.targets.some((t) => t.agent === "eve"),
    "Use the stock CLI for Eve flat files and subagents.",
  );
}

function possibleChanges(
  inv: Inventory,
  name: string,
  agents: string[],
  action: "update" | "remove",
) {
  const prospective = effectivePaths(inv, name, agents);
  for (const agent of getSupportedAgents()) {
    if (inv.scope === "global" && !agent.globalSkillsDir) continue;
    // Update scans even undetected and excluded agents for copies, using the
    // folder name without parsing SKILL.md. Recheck these paths at apply too.
    if (action === "update") {
      const path = join(agentRoot(inv, agent.id), name);
      prospective.push(path);
      if (agent.id === "eve") prospective.push(path + ".md");
    }
    // If upstream deleted this skill, update can offer removal across ALL
    // agents, including the native directories of excluded shared readers.
    if (
      inv.scope === "global" &&
      agent.globalSkillsDir &&
      (action === "update" || agents.includes(agent.id))
    )
      prospective.push(join(agent.globalSkillsDir, name));
  }
  // The CLI can discover Eve subagents dynamically during removal. Treat
  // this unsupported layout as a blocker at both preview and apply.
  if (action === "update" && inv.scope === "project")
    prospective.push(join(inv.cwd, "agent", "subagents"));
  return unique(prospective);
}

export async function inspectRepair(inv: Inventory, skill: Skill) {
  writable(inv);
  const name = literalName(skill.name);
  check(
    inv.scope === "global" && requireSkill(inv, name) === skill && canRepair(skill),
    "Select a tracked global GitHub skill with no recorded commit.",
  );
  checkLayout(inv, skill);
  checkIncluded(inv, name, skill.renamedFrom);
  const prospective = possibleChanges(inv, name, placementAgents(inv, skill), "update");
  const before = await inspect(inv, name, skill, prospective);
  return { name, before, prospective };
}

export async function prepareRepair(
  inv: Inventory,
  skill: Skill,
  requested = "",
  signal?: AbortSignal,
): Promise<Prepared> {
  const { name, before, prospective } = await inspectRepair(inv, skill);
  const digest = before.digest;
  check(digest, "No installed files to verify.");
  const commit = await matchingCommit(inv, skill, digest, requested, signal);
  return review(
    inv,
    "Repair missing commit · " + name,
    [
      "Source · " + skill.source,
      ...(skill.renamedFrom ? ["Published as · " + skill.renamedFrom] : []),
      "Matching commit · " + commit,
      "All installed copies match. Only the lock entry will change.",
      "A recovery copy will be saved. Skill files and agent links stay in place.",
      inv.lock,
    ],
    [{ name, before, prospective }],
    async () => {
      await saveCommit(inv, skill, commit, digest);
      return "Repaired · " + name + "\nRecorded commit · " + commit;
    },
  );
}

export async function prepareChange(
  inv: Inventory,
  skill: Skill,
  action: "remove" | "update",
  signal?: AbortSignal,
  pool?: Sources,
): Promise<Prepared> {
  writable(inv);
  const name = literalName(skill.name);
  checkLayout(inv, skill);
  if (action === "update") checkIncluded(inv, name, skill.renamedFrom);
  const agents = placementAgents(inv, skill);
  const prospective = possibleChanges(inv, name, agents, action);
  const before = await inspect(inv, name, skill, prospective);
  const selector = action === "update" ? updateSelector(inv, skill) : undefined;
  const untrackedRemoval = action === "remove" && skill.status === "untracked";
  if (untrackedRemoval) {
    check(
      !skill.lock && !inv.guards.has(name) && before.digest,
      "Expected an untracked skill with installed files.",
    );
  } else {
    await verifyCurrent(inv, skill, before, pool, signal);
  }
  const placements = unique([...agents, ...skill.agents]);
  const title = (action === "remove" ? "Remove" : "Update") + " · " + name;
  const details = [
    ...(untrackedRemoval ? ["Untracked · These files may be your only copy."] : []),
    ...(skill.source ? ["Source · " + skill.source] : []),
    ...(skill.renamedFrom ? ["Published as · " + skill.renamedFrom] : []),
    ...(skill.lock?.commit ? ["Current commit · " + skill.lock.commit] : []),
    "All placements · " + placements.join(", "),
    ...before.paths,
    "A private recovery copy will be saved.",
  ];
  if (action === "update") {
    if (skill.lock?.ref) details.push("Updates respect the recorded ref · " + skill.lock.ref);
    details.push("If the skill was deleted upstream, Vercel may ask to remove these placements.");
  }
  const prepared = review(
    inv,
    title,
    details,
    [{ name, before, prospective }],
    async ({ suspend, record, pool: applied }) => {
      if (action === "remove") {
        const result = await removeSkills([name], {
          cwd: inv.cwd,
          scope: inv.scope,
          config: untrackedRemoval ? { ...inv.config, lockfile: false } : inv.config,
          agents,
          telemetry: false,
        });
        check(result.failed.length === 0, result.failed.map((f) => f.message).join(", "));
        const next = await inventory(inv.scope, inv.cwd);
        check(
          !next.issue && result.removed.includes(name) && !findSkill(next, name),
          "Removal incomplete. Check remaining placements.",
        );
        record?.(next);
        return "Removed · " + name;
      }
      // In 1.11 an unqualified interactive update can offer to remove other
      // deleted skills in this repository. Scope those prompts to this skill too.
      check(selector, "No safe update source.");
      const result = await runCli(
        inv,
        ["update", inv.scope === "global" ? "-g" : "-p", name, "--source", selector],
        {
          suspend,
        },
      );
      check(result.status === 0, result.output || "The update did not finish");
      const next = await inventory(inv.scope, inv.cwd);
      writable(next);
      record?.(next);
      if (!findSkill(next, name) && !next.guards.has(name)) {
        // The interactive CLI can offer to remove a skill deleted upstream.
        // Verify that no placement remains before reporting a completed removal.
        await inspect(next, name, undefined, prospective);
        return "Removed · " + name + " · via Vercel update";
      }
      const updated = requireSkill(next, name);
      const state = await inspect(next, name, updated);
      check(
        updated.status === "tracked" &&
          updated.source === skill.source &&
          before.paths.every((p) => state.paths.includes(p)),
        "Update changed the source or left an incomplete installation",
      );
      if (state.stamp === before.stamp) return "No change · " + name + "\n" + result.output;
      if (updated.lock?.commit && ["github", "gitlab", "git"].includes(updated.lock.sourceType))
        await verifyOriginal(next, updated, state, applied);
      await remember(next, updated, state);
      const message = "Updated · " + name + "\n" + result.output;
      if (
        inv.scope === "global" &&
        updated.lock?.sourceType === "github" &&
        updated.source &&
        updated.lock.commit &&
        updated.lock.commit !== skill.lock?.commit &&
        state.digest
      ) {
        return {
          message,
          updated: {
            name,
            repo: updated.source,
            original: updated.renamedFrom ?? name,
            commit: updated.lock.commit,
            digest: state.digest,
          },
        };
      }
      return message;
    },
  );
  if (
    action === "remove" &&
    inv.scope === "global" &&
    skill.lock?.sourceType === "github" &&
    skill.source &&
    skill.lock.commit &&
    before.digest
  ) {
    prepared.removal = {
      name,
      repo: skill.source,
      original: skill.renamedFrom ?? name,
      commit: skill.lock.commit,
      digest: before.digest,
      agents: placements,
    };
  }
  prepared.placement = {
    agents: placements,
    readers: otherReaders(inv, placements, skill),
    mode: "existing",
  };
  return prepared;
}

export async function prepareRestore(inv: Inventory, targets: string[], signal?: AbortSignal) {
  writable(inv);
  check(inv.scope === "project", "Restore only works in project scope");
  const agents = configuredAgents(inv, targets);
  check(!agents.includes("eve"), "Use the stock CLI for Eve flat files and subagents.");
  const args = ["install", "--frozen-lockfile", "--agent", ...agents];
  const changes = await withSources(
    inv,
    (pool) =>
      mapConcurrent(
        inv.skills.filter((s) => s.status !== "untracked"),
        async (skill) => {
          signal?.throwIfAborted();
          checkLayout(inv, skill);
          checkIncluded(inv, skill.name, skill.renamedFrom);
          check(
            skill.lock?.sourceType !== "node_modules",
            "This lock includes npm-declared skills. Review them with the stock skills install command.",
          );
          check(
            skill.status !== "modified",
            "Local edits in " + skill.name + ". Restore cancelled.",
          );
          const name = literalName(skill.name);
          const prospective = effectivePaths(inv, name, agents, "symlink");
          const before = await inspect(inv, name, skill, prospective);
          if (skill.status === "tracked") await verifyOriginal(inv, skill, before, pool);
          return { name, before, prospective };
        },
        (skill) => skill.source,
      ),
    signal,
  );
  check(changes.length, "No project skills are recorded in the lockfile.");
  const preview = await runCli(inv, [...args, "--dry-run"], { signal });
  check(preview.status === 0, preview.output || "Unable to preview project restore");
  return review(
    inv,
    "Restore project skills",
    [
      "Agents · " + agents.join(", "),
      ...preview.output.split("\n"),
      ...changes.flatMap((c) => c.prospective),
    ],
    changes,
    async () => {
      const result = await runCli(inv, args);
      check(result.status === 0, result.output || "Project restore failed");
      const next = await inventory("project", inv.cwd);
      writable(next);
      check(next.lockDigest === inv.lockDigest, "The project lock changed during restore.");
      await mapConcurrent(changes, async ({ name }) => {
        const installed = requireSkill(next, name);
        check(installed.status === "tracked", "Could not verify " + name);
        const state = await inspect(next, name, installed);
        for (const agent of agents)
          check(
            state.paths.includes(join(agentRoot(inv, agent), name)),
            "Could not verify " + agent + " placement for " + name,
          );
      });
      return "Project restored\n" + result.output;
    },
  );
}

// A batch has one lock generation, stale check and recovery journal. Applying
// independent reviews would invalidate every review after the first lock edit.
export async function prepareBatch(
  inv: Inventory,
  jobs: { name: string; repo?: string; prepare: (pool: Sources) => Promise<Prepared> }[],
  title: string,
  signal?: AbortSignal,
) {
  const ready: Prepared[] = [];
  const skipped: string[] = [];
  const names = new Set<string>();
  for (const job of jobs) {
    signal?.throwIfAborted();
    const name = job.name.toLowerCase();
    check(!names.has(name), "Duplicate skill · " + job.name);
    names.add(name);
  }
  const parts = await withSources(
    inv,
    (pool) =>
      mapConcurrent(
        jobs,
        async (job) => {
          signal?.throwIfAborted();
          try {
            return await job.prepare(pool);
          } catch (error) {
            signal?.throwIfAborted();
            return "Skipped · " + job.name + " · " + reason(error);
          }
        },
        (job) => job.repo ?? inv.guards.get(job.name)?.source,
      ),
    signal,
  );
  for (const part of parts) {
    if (typeof part === "string") skipped.push(part);
    else ready.push(part);
  }
  signal?.throwIfAborted();
  check(ready.length, skipped.join("\n") || "No installed skills.");
  const combined = review(
    inv,
    title + " · " + ready.length,
    [...skipped, ...ready.flatMap((part) => ["", part.title, ...part.details])],
    ready.flatMap((part) => part.changes),
    async ({ pool }) => {
      let expected = inv.generation;
      const results: string[] = [];
      for (const part of ready) {
        try {
          const now = await inventory(inv.scope, inv.cwd);
          writable(now);
          check(now.generation === expected, "Lock or settings changed during batch.");
          await recheck(now, part.changes);
          signal?.throwIfAborted();
          // Permit only this job's lock edits. Other entries and the agent
          // policy must still match what was reviewed for subsequent jobs.
          const unchanged = (state: Inventory) =>
            fingerprint([
              state.config,
              // Creating an agent directory can make a reviewed target
              // detectable. Existing and unrelated agents must stay stable.
              state.detected.filter(
                (id) =>
                  now.detected.includes(id) ||
                  part.placement?.mode === "existing" ||
                  !part.placement?.agents.includes(id),
              ),
              state.skills
                .filter((s) => s.lock && !part.changes.some((c) => c.name === s.name))
                .map((s) => [s.name, s.lock, state.guards.get(s.name)]),
            ]);
          const result = await part.run({
            pool,
            record: (next) => {
              check(
                unchanged(now) === unchanged(next),
                "Other lock entries or settings changed during batch.",
              );
              expected = next.generation;
            },
          });
          results.push(
            (typeof result === "string" ? result : result.message).split("\n")[0] ?? part.title,
          );
        } catch (error) {
          throw new Error(
            [...results, "Stopped at " + part.title + " · " + reason(error)].join("\n"),
            { cause: error },
          );
        }
      }
      return [...results, ...skipped].join("\n");
    },
  );
  const placements = ready.flatMap((r) =>
    r.changes.map((c) => {
      check(r.placement, "Missing placement details");
      return { name: c.name, ...r.placement };
    }),
  );
  return { review: combined, ready: placements.map((p) => p.name), placements };
}
