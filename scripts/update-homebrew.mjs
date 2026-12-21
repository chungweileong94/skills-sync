import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const file = process.argv[2];
const formula = readFileSync(file, "utf8");
const base = "https://registry.npmjs.org/@chungwei/skills-sync/-/skills-sync-";
const current = formula.match(/^  url "(.+?)(\d+\.\d+\.\d+)\.tgz"\n  sha256 "([a-f0-9]{64})"$/m);
if (!current || current[1] !== base || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error("Expected a stable Skills Sync release and the npm formula");
}
if (version.localeCompare(current[2], "en", { numeric: true }) < 0) {
  throw new Error("Refusing to downgrade Skills Sync");
}

const url = base + version + ".tgz";
const tarball = execFileSync(
  "curl",
  ["-fsS", "--retry", "5", "--retry-all-errors", "--max-time", "60", url],
  { maxBuffer: 32 * 1024 * 1024 },
);
const checksum = createHash("sha256").update(tarball).digest("hex");
if (version === current[2] && checksum !== current[3]) {
  throw new Error("Checksum changed for an existing release");
}
writeFileSync(file, formula.replace(current[0], `  url "${url}"\n  sha256 "${checksum}"`));
