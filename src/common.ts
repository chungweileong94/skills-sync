import { createHash } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { lstat, readFile } from "node:fs/promises";

export const unique = <T>(values: readonly T[]) => Array.from(new Set(values));

export function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}

export function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function readOptional(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

export async function statEntry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

export function clean(text: string) {
  return stripVTControlCharacters(text)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/(https?:\/\/)[^\s/]+@/gi, "$1[redacted]@")
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi, "$1?[redacted]")
    .trim();
}

export function message(error: unknown) {
  return clean(error instanceof Error ? error.message : String(error)).slice(0, 1400);
}

export function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Callers validate different schemas. Never trust unvalidated JSON.
// oxlint-disable-next-line chungwei/no-unknown-returns
export function parseJson(raw: string, description: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON in " + description);
  }
}

export const commitPattern = /^[0-9a-f]{40}$/;
export const slugPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/;
// A literal selector must map to exactly one folder and never expand into a glob or CLI flag.
export const namePattern = /^(?=.{1,200}$)(?=.*[a-z0-9])[a-z0-9_]+(?:[.-][a-z0-9_]+)*$/;
export function literalName(name: string) {
  check(
    namePattern.test(name),
    "Use the stock skills CLI for nonstandard names. Expected a literal skill folder name.",
  );
  return name;
}
