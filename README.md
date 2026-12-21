# Skills Sync

Manage agent skills in a terminal and copy selected GitHub revisions between your Macs. Skills Sync uses the [Vercel Skills API and CLI](https://github.com/vercel-labs/skills) from the same pinned `skills@1.11.0` package. The receiving Mac uses its own Git credentials, agent selection and directories.

For the Git install or local development on macOS, use pnpm 12.29, Git and OpenSSH. Choose Node.js 22 (22.20 or newer), 24 (24.11 or newer) or 26+ to satisfy both Vercel Skills and the Vite+ build.

## Install on each Mac

Install the published package on each Mac. The executable is still named `skills-sync`. If you installed the old unscoped package, first run `pnpm remove -g skills-sync` to avoid a command name conflict.

```sh
pnpm add -g @chungwei/skills-sync
```

Run diagnostics before opening the app.

```sh
skills-sync doctor
skills-sync
```

Use `pnpm update -g @chungwei/skills-sync` to upgrade or `pnpm remove -g @chungwei/skills-sync` to uninstall. Run `skills-sync setup-peer` again after upgrading if you use the optional SSH launcher. The CLI runs under Node and requires no change to Gatekeeper. No daemon starts at login. Uninstalling the app leaves installed skills and recovery data in place.

### Install from source

With repository access, you can [install directly from Git](https://pnpm.io/package-sources) on each Mac. Replace `OWNER` and `FULL_COMMIT_SHA` with the repository owner and the same trusted revision on both machines. No local checkout is needed.

```sh
pnpm add -g 'github:OWNER/skills-sync#FULL_COMMIT_SHA'
```

The Git source needs a build. If pnpm reports `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`, verify the repository and revision, then repeat the command with `--allow-build='EXACT_PACKAGE_KEY'`. Use the full [commit-specific key](https://pnpm.io/settings/build) shown in the error. pnpm runs the package's `prepack` script to build the executable. For upgrades, install the new trusted commit the same way.

If you already have a checkout with dependencies installed, run `pnpm build` followed by `pnpm add -g .` there. Keep that checkout in place and rebuild after pulling changes.

For development, `pnpm build` and `pnpm start` open the real inventory. `skills-sync` always starts in global scope unless given `--project`. The project root is the directory where you started the command. Changes require a review and **y**. Only open projects and install sources you trust.

## Manage skills

| Key                               | Action                                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `↑↓` or `j/k`, `g/G`, `PgUp/PgDn` | Move through the list or scroll a preview                                                            |
| `Enter`, `/`, `Esc`               | Inspect details, filter by name/source/status/agent, go back or clear a filter                       |
| `a`                               | Search skills.sh or enter `owner/repo`, `owner/repo@skill`, a URL or a local path such as `./skills` |
| `Space`, `Enter`                  | Toggle an agent, then review the selected agents and directories                                     |
| `c` / `C`                         | Check the selected skill or all skills in the current scope                                          |
| `u`                               | Run the packaged Vercel update command for the selected skill, including upstream prompts            |
| `f`                               | Reinstall a pinned GitHub skill from the repository's current default branch after review            |
| `r`                               | Remove the selected skill from all listed placements in this scope                                   |
| `p` / `i`                         | Switch scope or preview a frozen restore from the current project's `skills-lock.json`               |
| `s`, `R`, `?`, `q`                | Sync global skills, refresh, show shortcuts, quit                                                    |

Local browsing works offline. Search, checks, updates and source verification can need network access. A check returning exit status 1 can mean available updates, local changes or a lookup failure. Read the displayed Vercel output. While the Vercel update runs it owns the terminal. Read its prompts before answering. If the selected skill was deleted upstream, you can decline Vercel's separate removal prompt to keep the installed copy.

Use stable web URLs without embedded credentials or query strings. The app rejects signed download URLs before installation because Vercel may omit their lock entries. Configure repository access using Git on each machine.

The app honors Vercel's scope, targets, copy mode, exclusions and lock tracking. Several agents can read a single shared folder. Review all affected readers. API installs stage the exact contents first. Matching a commit and digest verifies file identity only. The API does not show an interactive security audit. Inspect unfamiliar skills and scripts before trusting them.

## Connect two Macs over Tailscale

1. Connect both Macs to your tailnet. On the receiving SSH host, enable [Remote Login](https://support.apple.com/guide/mac-help/allow-a-remote-computer-to-access-your-mac-mchlp1066/mac) for the intended account. Limit network and account access. Ordinary SSH may also be reachable outside Tailscale. This uses OpenSSH over a tailnet address and works without enabling Tailscale SSH hosting.
2. Configure and test key-based SSH access to the intended account. For example, use the following alias in `~/.ssh/config`, replacing the sample name, user and key. Verify the SSH host key against the remote machine before accepting it on the first connection. The app requires a known host key and noninteractive authentication.
3. Ensure each machine can independently fetch private repositories. SSH agent forwarding is disabled. A pull and a push can both run on the initiating Mac over one SSH connection.

```sshconfig
Host desktop
  HostName your-mac.your-tailnet.ts.net
  User your-account
  IdentityFile ~/.ssh/id_ed25519
  IdentitiesOnly yes
```

Choose the agents on **each receiving machine**. With no saved preference, the app uses Vercel's configured defaults, then detected agents, then the universal directory when allowed.

```sh
skills-sync agents
skills-sync agents codex claude-code
skills-sync agents --reset
```

The first command lists current and permitted agents. The second saves an example selection. Use the third only to return to automatic selection.

On the initiating Mac, save the alias and check the remote engine, Git, Node, protocol and agent selection.

```sh
skills-sync peers add desktop
skills-sync doctor desktop
skills-sync compare desktop
skills-sync compare desktop --pull --json
```

If the noninteractive SSH shell cannot find Node or the pnpm command, run `skills-sync setup-peer` on the remote Mac. This explicitly writes `~/.local/bin/skills-sync-peer` with absolute paths. Then run `skills-sync peers add desktop --launcher` on the initiating Mac and retry `skills-sync doctor desktop`. The launcher refuses to overwrite unrelated or edited files. Git must still be available remotely. List aliases with `skills-sync peers` and forget one with `skills-sync peers remove desktop`.

### Review a sync

In global scope, the **Machines** sidebar appears at 102 columns or wider. Press **Tab** to focus it or open the machine menu on a smaller terminal. Move with **↑↓** or **j/k** and press **Enter** to compare with a saved peer, add one, or return to **This Mac**. **Tab** or **Esc** returns to the skill list without changing the route or marks. **s** still opens the sync picker from Installed.

The dot marks the active machine. Saved aliases are never polled. Selecting another peer closes the previous connection, keeps the push or pull direction and clears your marks. The comparison shows the sending and receiving revisions under **From** and **To**, plus the receiving agents. Check the route before applying changes.

- **/** filters by name, action or repository and clears marks hidden by the filter. **Esc** clears the filter.
- **d** reverses the direction and clears your selection.
- **Space** toggles one eligible row. **x** toggles all visible installs and repairs. Revision changes always require individual selection. With nothing selected, **Enter** explains the highlighted row.
- **Enter** verifies selected revisions on the destination and shows the proposed changes, skipped rows and target agents. For renamed skills, the preview maps the published name to the installed alias. **Esc** discards the preview. **y** applies only verified rows. Previews expire after five minutes.
- A transfer pins the receiving copy to the source commit. Use **f** later on the receiving Mac to follow upstream again. No sync deletes destination-only skills or copies project directories. Share project lockfiles through Git.

Comparison sends names, status, repository slugs, commits, file digests, logical agent IDs and opaque state identifiers over SSH. Only pair accounts you trust with that information. The destination fetches each selected repository revision and compares staged content with the sender. It never falls back to a moving branch. Skill files, full locks, credentials and local directory paths stay off the sync protocol.

Only tracked GitHub skills with literal folder names, a full commit and verifiable contents can transfer. Missing pins, untracked or modified skills, ambiguous names, conflicts, divergent copies, unsafe links and unsupported sources need local attention. Nonstandard names are counted separately. To share your own hand-written skill, put it in a private GitHub repository you control, protect existing edits, and import the source with **a**. The app never publishes a skill.

## Recovery and limitations

- Writes are serialized per user. A changed preview, invalid lock or unverified existing copy stops the write. Keep other skill managers idle during apply. A multi-skill operation stops at the first failure and keeps verified successes. If SSH drops, reconnect and compare before retrying.
- Run `skills-sync doctor` to locate the config and state directories. Defaults are `~/.config/skills-sync/config.json` and `~/.local/state/skills-sync`, honoring `XDG_CONFIG_HOME` and `XDG_STATE_HOME`.
- On the machine that received a write, inspect `last-operation.json` and `backups/<id>/manifest.json`. The manifest maps original paths to saved directories or link targets. A prior lock, when present, is in `lock.before.json`. Compare the current files with the backup and recover the affected entries individually. Replacing the whole lock can discard unrelated changes. Keep backups private and prune old ones manually when safe.
- If interrupted, `writer.lock` can remain. Check its PID and confirm that no writer is active before clearing only that stale file. Review `unknown` and `incomplete` operations before changing those skills.
- Updates check supported agent directories for hidden, unlisted copies. If one is found, inspect it before continuing. For existing installations, a change requires a recorded verification digest or an independently staged original at the locked commit. The app can refuse to change a skill the stock CLI labels tracked. Use the stock CLI to manage unsupported sources, Eve flat files and projects containing `agent/subagents` after protecting your local work. Frozen restore operates on the entire project lock and stops if an installed name or its original name matches a skill exclusion.
- Sync works on demand with one peer at a time. There is no background mirror. For projects with npm-declared skills, run the stock CLI to review and restore those declarations. Verification rejects nested links, special files and trees exceeding 128 MiB, 10,000 entries or 40 levels.

## Development and verification

The code, scripts, tests and configuration use TypeScript 7. Vite+ bundles the Ink/React interface into one extensionless Node command, `dist/skills-sync`. Vercel's exported API and CLI remain runtime dependencies of that command.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm format
pnpm check
pnpm typecheck
pnpm test
pnpm run test:e2e
pnpm run test:package
```

`pnpm test` builds the application and runs Vitest through Vite+. The tests create disposable inventories and remove them on exit. They exercise the actual Vercel package, Git, keyboard input in a pseudo-terminal, a real OpenSSH client and a private SSH server over pipes. They do not connect to a live tailnet or rely on an existing agent installation.

`pnpm run test:package` fetches dependencies from the registry. It creates two source-only commits in a temporary Git repository, checks that pnpm's global directories and store are isolated, installs the first revision, upgrades to the second, runs diagnostics and uninstalls. The temporary home and repository are removed on exit. Re-run both suites when changing the pinned Vercel package.
