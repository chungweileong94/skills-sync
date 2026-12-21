import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { check, parseJson, readOptional } from "./common.ts";

export const agentId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/);
export const hostSchema = z
  .string()
  .max(255)
  .regex(
    /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]*$/,
    "Expected an SSH alias or user@host",
  );
export const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u);
export const peerSchema = z.strictObject({
  host: hostSchema,
  label: labelSchema.optional(),
  launcher: z.boolean().default(false),
});
const settingsSchema = z.strictObject({
  localLabel: labelSchema.optional(),
  peers: z.array(peerSchema).max(100).default([]),
  agents: z.array(agentId).max(100).default([]),
});
export type Peer = z.infer<typeof peerSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export const configPath = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "skills-sync", "config.json");
export const stateDir = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "skills-sync");

export async function settings(): Promise<Settings> {
  const file = configPath();
  const raw = await readOptional(file);
  const parsed = settingsSchema.safeParse(raw === undefined ? {} : parseJson(raw, file));
  check(parsed.success, "Invalid Skills Sync settings in " + file);
  return parsed.data;
}

export async function writePrivate(
  file: string,
  data: unknown,
  beforeRename?: () => Promise<void>,
) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  try {
    await beforeRename?.();
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function saveSettings(value: Settings) {
  await writePrivate(configPath(), settingsSchema.parse(value));
}
