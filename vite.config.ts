import config from "@chungwei/oxlint-config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/cli.ts"],
    platform: "node",
    target: "node22.20",
    format: ["esm"],
    dts: false,
    outputOptions: { entryFileNames: "skills-sync", codeSplitting: false },
  },
  fmt: {
    ignorePatterns: ["dist/**", "PLAN.md", "pnpm-lock.yaml"],
  },
  lint: {
    extends: [config],
    options: { typeAware: true, typeCheck: true, reportUnusedDisableDirectives: "error" },
    ignorePatterns: ["dist/**"],
  },
  test: { pool: "forks", testTimeout: 30_000, setupFiles: ["tests/setup.ts"] },
});
