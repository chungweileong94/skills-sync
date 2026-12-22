# Skills Sync

Browse, install, update, and remove agent skills from your terminal. Compare two Macs over SSH and choose which skills to sync. Skills Sync uses [Vercel Skills](https://github.com/vercel-labs/skills) to manage your installations.

## Quick start

On macOS, install with Homebrew. Both commands use Homebrew’s Node 24 without changing the Node version in your shell.

```sh
brew install chungweileong94/tap/skills-sync
```

Alternatively, use npm with Node.js 22.20.0 or later.

```sh
npm install -g @chungwei/skills-sync
```

If you switch installers, remove the previous installation first. Run `type -a skills-sync ss` to check which commands your shell finds.

```sh
skills-sync doctor
skills-sync
```

Use `ss` as shorthand for any `skills-sync` command, such as `ss doctor` or `ss --project`. On Linux, `ss` may also refer to the socket statistics utility. Run `command -v ss` to check which command your shell uses.

Press **a** to search [skills.sh](https://skills.sh) or enter a source such as `owner/repo@skill` or `./skills`. Mark skills with **Space** or **x** for all available skills in the repository. Use **+** to queue the selection and search another source. Press **Enter** to continue with marked skills or the current row. Select agents with **Space**, press **Enter** to review the affected directories, then **y** to install. Inspect unfamiliar skills before trusting them.

Skills Sync opens your global inventory by default. Run `skills-sync --project` in a project directory to start there instead.

Use **Space** or click a checkbox to mark skills. **x** toggles the visible rows. Marks survive inventory filtering. **Enter** opens the batch actions, while **Esc** clears the marks. **U** checks every installed skill in this scope, including hidden rows, and opens one review for eligible updates. Pinned revisions keep their recorded ref. Review skipped skills before confirming. If a batch stops partway through, earlier changes can remain. Refresh with **R** before retrying.

Press **Enter** on an unmarked skill to open its details. On a remote machine, press **Enter** again to choose an action. For local skills, use **←** and **→** or click a tab to switch between **Overview** (source and revision), **Paths** (agent installations), and **Sync** (send this skill to saved machines). On wider terminals, press **Enter** again in Overview or Paths to open the actions dialog. In Sync, select machines with **Space**, press **Enter** to review, then **y** to apply. **Esc** returns to the list.

In terminals with mouse support, click anywhere on a skill row to toggle selection, or click a machine tab to switch. Press **Enter** with no marks to inspect the focused skill. The **/** filter updates the list as you type. Press **Enter** to keep it or **Esc** to cancel. You can also click shortcuts inside dialogs or the workspace footer and scroll with the wheel. Press **y** on the keyboard to confirm changes.

## Keyboard shortcuts

| Key            | Action                                                      |
| -------------- | ----------------------------------------------------------- |
| ↑ / ↓ or j / k | Move through the list                                       |
| Enter          | Inspect a skill or review a selection                       |
| /              | Filter the list                                             |
| a              | Add a skill                                                 |
| c / C          | Check one skill or all skills for updates                   |
| Space / x      | Toggle one skill or all visible skills                      |
| U              | Review updates for all installed skills                     |
| M              | Edit a machine label or forget a saved machine              |
| S / s          | Sync from another machine or send to one                    |
| R              | Refresh the inventory                                       |
| u              | Update the selected skill using Vercel Skills               |
| m              | Repair a missing commit for a global GitHub skill           |
| f              | Follow the upstream default branch again for a pinned skill |
| r              | Review removal of the selected skill                        |
| p              | Switch between global and project skills                    |
| i              | Preview a project restore from `skills-lock.json`           |
| Tab            | Open or focus **Machines** in global scope                  |
| ? / Esc / q    | Show help, go back, or quit                                 |

If a global GitHub skill shows `no commit`, press **m**. Press **Enter** to check the recorded ref or default branch, or paste a full commit SHA if the branch has moved. Skills Sync compares the installed files with that revision. If they match, review the commit and press **y** to record it in the displayed lockfile. Your files and agent links stay in place. A match verifies the content, but several commits can contain the same files.

The default lockfile is `~/.agents/.skill-lock.json`. If you set `XDG_STATE_HOME`, Vercel uses `$XDG_STATE_HOME/skills/.skill-lock.json`. Repair supports version 3 lockfiles inside your home directory.

## Sync between Macs

Click **+ Add machine** or use **Tab** to choose **Add machine**. Enter a verified SSH alias and an optional label. **M** works on the active or highlighted machine, even when a saved peer is offline. Forgetting a machine removes its label and saved connection. Installed skills and SSH settings stay intact.

The global inventory reads up to three saved peers at once in the background over SSH. Switching reuses an in-progress read or a result up to 30 seconds old. A purple minus sign shows the missing machine’s label or a count when several are missing, based on the last successful read. Offline peers with no inventory are excluded. Set `SKILLS_SYNC_PREFETCH=0` to connect only on demand. Writes always require separate review.

Remote installs use default-branch GitHub repositories and the receiving machine’s configured agents. Run the same release on both ends. Use **S** to bring skills into the selected machine or **s** to send skills from it. When two remotes are selected, the receiving machine verifies and fetches the selected revisions directly.

Sync runs on demand. It works with global skills tracked on GitHub. For project skills, share `skills-lock.json` through Git.

### Connect a Mac

1. Install the same release of Skills Sync on both Macs. Each Mac needs its own Git access to any private skill repositories.
2. Connect both Macs to Tailscale or another trusted network. Enable [Remote Login](https://support.apple.com/guide/mac-help/allow-a-remote-computer-to-access-your-mac-mchlp1066/mac) on the remote Mac for the intended account.
3. Set up key-based SSH access. The commands below use `desktop` as an alias in `~/.ssh/config`. Verify the host key on first connection and check that SSH works without a password prompt.

```sh
ssh desktop
```

On the remote Mac, optionally choose which agents receive skills. Otherwise, Skills Sync uses the configured defaults or detected agents.

```sh
skills-sync agents codex claude-code
```

Back on your local Mac, save the alias and check the connection.

```sh
skills-sync peers add desktop
skills-sync doctor desktop
skills-sync
```

### Sync after an update

After **u** updates a global GitHub skill to a new commit, press **s** on the result screen to send just that skill to saved machines. Press **Enter** instead to finish locally.

Select machines with **Space** or **x** for all, then press **Enter** to review. Press **y** to apply verified changes or **Esc** to keep the update local. Each machine verifies the revision independently. If one machine is offline or has conflicting edits, the others can still sync.

### Remove matching copies on other machines

After **r** and **y** remove a tracked global GitHub skill, press **Enter** to finish locally or **s** to choose saved machines. Select machines with **Space**, then press **Enter** to review all affected agent placements. Press **y** to remove the verified copies. **Esc** cancels the remote step and leaves the local removal in place.

Each selected machine must support remote removal and match the skill name, repository, original name, commit, and file contents. Edited, missing, or conflicting copies are skipped. Each machine saves its own recovery backup before removal. Regular push and pull never propagate deletions.

### Review and apply changes

1. From the local inventory, press **s**, choose `desktop`, and press **Enter**. On narrow terminals, **Machines** opens as a menu.
2. Check **From**, **To**, and the receiving agents. The full-width comparison opens on the first selected or actionable skill. Use **←** and **→** to switch between Overview, Revisions, and Agents below the list. Press **/** to filter by skill, action, or repository. **Enter** applies the filter and clears hidden marks. **Esc** cancels editing. Scroll the details with **J** and **K** or the mouse wheel. Press **d** to switch between push and pull. Changing direction or machines clears your selection.
3. Press **Space** to mark individual skills. **x** toggles all visible installs and repairs. Select revision changes individually.
4. Press **Enter** to verify the revisions and review the changes. Press **y** to apply or **Esc** to cancel.

If both Macs show `no commit`, use **m** once on the sending Mac. Sync offers **Repair** when the receiving Mac has the same skill from the same repository with identical files. The receiving Mac verifies those files against the GitHub commit before recording it. Its files, links and update settings stay unchanged. Different files appear as a conflict.

For installs and revision changes, the receiving Mac fetches and verifies each selected GitHub revision, then pins it to that commit. Skills that exist only on the receiving Mac stay in place. Resolve local edits and conflicts before retrying.

## Troubleshooting

- **SSH cannot find Node or Skills Sync.** Skills Sync checks the remote SSH session’s `PATH` first, then `/opt/homebrew/bin` and `/usr/local/bin`. For a custom installation, run `skills-sync setup-peer` on the remote Mac. On the local Mac, run `skills-sync peers add desktop --launcher`, then `skills-sync doctor desktop`. Repeat setup after upgrading if you use the launcher.
- **Sync stopped partway through.** Compare again before retrying. Earlier changes may have succeeded. On the receiving Mac, check these default paths.
  - Last operation — `~/.local/state/skills-sync/last-operation.json`
  - Backup manifest — `~/.local/state/skills-sync/backups/<id>/manifest.json`

  If you set `XDG_STATE_HOME`, run `skills-sync doctor` to find the active state directory.

## Update or uninstall

| Installer | Update                                | Uninstall                                |
| --------- | ------------------------------------- | ---------------------------------------- |
| Homebrew  | `brew upgrade skills-sync`            | `brew uninstall skills-sync`             |
| npm       | `npm update -g @chungwei/skills-sync` | `npm uninstall -g @chungwei/skills-sync` |

Your installed skills and recovery data stay in place.

## Development

From a source checkout, use pnpm 12.29 to install dependencies and run the checks.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
```

Tests use disposable home directories and a local SSH server over pipes. Run `pnpm run test:package` to test installation, upgrade, and removal in an isolated pnpm environment.

Run `pnpm benchmark` to measure CLI startup, inventory scans, update reviews, and sync previews using 40 skills across eight local Git repositories. Pass a skill count and repository count to change the workload, for example `pnpm benchmark 100 10`. A separate test times a complete review and update of up to 10 skills from one repository. The benchmark reports median times and verifies the results. All installs and updates run in a temporary home with local Git fixtures.
