import { test, expect } from "vite-plus/test";
import {
  appendFileSync,
  readFileSync,
  rmSync,
  existsSync,
  chmodSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { machines, official, url } from "./machines.ts";
import { terminal } from "./terminal.ts";

test("updates the reviewed skill through Vercel and refuses to update an edited copy", async () => {
  const { laptop, advance, repo } = machines();
  laptop.install("release-notes");
  laptop.install("test-review");
  // An unqualified interactive update can offer to delete this sibling.
  rmSync(join(repo, "skills/test-review"), { recursive: true });
  const two = advance();
  const tty = terminal(laptop, 104);
  try {
    await tty.wait("release-notes");
    await tty.press("u", "Update · release-notes");
    await tty.press("y", "Updated · release-notes");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision two");
    expect(laptop.cli("list", "--json")).toContain(two);
    expect(readFileSync(laptop.file("test-review"), "utf8")).toContain("Same files");
    expect(tty.text()).not.toContain("remove the local copies");
    await tty.press("\r", "Installed");
    appendFileSync(laptop.file("release-notes"), "local-only");
    await tty.press("u", "Local edits");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("local-only");
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("a pinned skill follows upstream only on explicit request", async () => {
  const { laptop, advance, one } = machines();
  laptop.install("release-notes", one);
  // The generic shorthand would follow this host and fail the file-only routing rules.
  laptop.env.GH_HOST = "enterprise.example.invalid";
  advance();
  const tty = terminal(laptop, 106);
  try {
    await tty.wait("release-notes");
    await tty.press("f", "Follow upstream · release-notes");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision one");
    await tty.press("y", "Following upstream · release-notes");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision two");
    const [skill] = JSON.parse(laptop.cli("list", "--json"));
    expect(skill.lock.ref).toBeUndefined();
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("frozen project restore recovers a missing skill without changing the lock", async () => {
  const { laptop, one, advance } = machines();
  laptop.run(official, "add", url + "#" + one, "--skill", "release-notes", "-a", "codex", "-y");
  const projectSkill = join(laptop.cwd, ".agents/skills/release-notes");
  const lock = join(laptop.cwd, "skills-lock.json");
  const before = readFileSync(lock, "utf8");
  rmSync(projectSkill, { recursive: true });
  advance();
  const tty = terminal(laptop, 100);
  try {
    await tty.wait("Installed");
    await tty.press("p", "missing");
    await tty.press("i", "Choose agents");
    await tty.press("\r", "Restore project skills");
    expect(existsSync(projectSkill)).toBe(false);
    await tty.press("y", "Project restored");
    expect(readFileSync(join(projectSkill, "SKILL.md"), "utf8")).toContain("Revision one");
    expect(readFileSync(lock, "utf8")).toBe(before);
    expect(existsSync(laptop.file("release-notes"))).toBe(false);
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("GitLab updates use the full repository and never prompt about a deleted sibling", async () => {
  const { laptop, repo, advance } = machines();
  const gitlab = "https://gitlab.com/fixture/tools.git";
  appendFileSync(join(laptop.home, ".gitconfig"), "  insteadOf = " + gitlab + "\n");
  laptop.run(
    official,
    "add",
    gitlab,
    "--skill",
    "release-notes",
    "test-review",
    "-a",
    "codex",
    "-y",
  );
  rmSync(join(repo, "skills/test-review"), { recursive: true });
  advance();
  const tty = terminal(laptop, 116);
  try {
    await tty.wait("Installed");
    await tty.press("p", "release-notes");
    await tty.press("u", "Update · release-notes");
    await tty.press("y", "Updated · release-notes");
    expect(tty.text()).not.toContain("remove the local copies");
    const skills = join(laptop.cwd, ".agents/skills");
    expect(readFileSync(join(skills, "release-notes/SKILL.md"), "utf8")).toContain("Revision two");
    expect(readFileSync(join(skills, "test-review/SKILL.md"), "utf8")).toContain("Same files");
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("an upstream deletion requires a separate confirmation and verifies the resulting removal", async () => {
  const { laptop, repo, advance } = machines();
  laptop.install("test-review");
  rmSync(join(repo, "skills/test-review"), { recursive: true });
  advance();
  const tty = terminal(laptop, 118);
  try {
    await tty.wait("test-review");
    await tty.press("u", "Update · test-review");
    await tty.press("y", "remove the local copies");
    expect(existsSync(laptop.file("test-review"))).toBe(true);
    await tty.press("n", "No change · test-review");
    expect(existsSync(laptop.file("test-review"))).toBe(true);
    await tty.press("\r", "Installed");
    await tty.press("u", "Update · test-review");
    await tty.press("y", "remove the local copies");
    await tty.press("y", "Removed · test-review · via Vercel update");
    expect(existsSync(laptop.file("test-review"))).toBe(false);
    expect(laptop.cli("list", "--json")).toBe("[]");
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("a hidden native directory of an excluded shared reader blocks update even after preview", async () => {
  const { laptop } = machines();
  laptop.install("release-notes");
  const config = join(laptop.home, ".config/skills");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.yaml"), "agents:\n  exclude: [cursor]\n");
  const root = join(laptop.home, ".cursor/skills");
  mkdirSync(root, { recursive: true });
  const tty = terminal(laptop, 106);
  try {
    await tty.wait("release-notes");
    await tty.press("u", "Update · release-notes");
    const hidden = join(root, "release-notes");
    mkdirSync(hidden);
    const notes = join(hidden, "notes");
    writeFileSync(notes, "private notes");
    await tty.press("y", "Unmanaged path");
    await tty.press("\r", "Installed");
    await tty.press("u", "Unmanaged path");
    expect(readFileSync(notes, "utf8")).toBe("private notes");
    expect(readFileSync(laptop.file("release-notes"), "utf8")).toContain("Revision one");
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});

test("frozen restore honors exclusions on both the original and alias of a missing skill", async () => {
  const { laptop, one } = machines();
  laptop.run(
    official,
    "add",
    url + "#" + one,
    "--skill",
    "release-notes",
    "--rename",
    "alias",
    "-a",
    "codex",
    "-y",
  );
  const path = join(laptop.cwd, ".agents/skills/alias");
  const lock = join(laptop.cwd, "skills-lock.json");
  const before = readFileSync(lock, "utf8");
  rmSync(path, { recursive: true });
  for (const pattern of ["release-*", "ALIAS", "release_notes"]) {
    writeFileSync(join(laptop.cwd, "skills.config.yaml"), 'exclude: ["' + pattern + '"]\n');
    const tty = terminal(laptop, 108);
    try {
      await tty.wait("Installed");
      await tty.press("p", "missing");
      await tty.press("i", "Choose agents");
      await tty.press("\r", "Skill excluded");
      expect(existsSync(path)).toBe(false);
      expect(readFileSync(lock, "utf8")).toBe(before);
      await tty.press("\r", "Installed");
      await tty.finish();
    } finally {
      tty.stop();
    }
  }
});

test("Vercel tracked status cannot conceal changes to project file modes or ignored metadata", async () => {
  const { laptop, one } = machines();
  laptop.run(official, "add", url + "#" + one, "--skill", "release-notes", "-a", "codex", "-y");
  const root = join(laptop.cwd, ".agents/skills/release-notes");
  const file = join(root, "SKILL.md");
  const initially = readFileSync(file, "utf8");
  chmodSync(file, 0o755);
  const tty = terminal(laptop, 110);
  try {
    await tty.wait("Installed");
    await tty.press("p", "release-notes");
    await tty.press("\r", "release-notes · tracked");
    await tty.press("\x1b", "Installed");
    await tty.press("r", "Local edits");
    await tty.press("\r", "Installed");
    chmodSync(file, 0o644);
    writeFileSync(join(root, "metadata.json"), '{"mine":true}');
    await tty.press("R", "Refreshed");
    await tty.press("\r", "release-notes · tracked");
    await tty.press("\x1b", "Installed");
    await tty.press("i", "Choose agents");
    await tty.press("\r", "Local edits");
    expect(readFileSync(file, "utf8")).toBe(initially);
    expect(readFileSync(join(root, "metadata.json"), "utf8")).toBe('{"mine":true}');
    await tty.press("\r", "Installed");
    await tty.finish();
  } finally {
    tty.stop();
  }
});
