# @chungwei/skills-sync

## 0.7.0

### Minor Changes

- ff093c4: Allow reviewed removal of untracked skills, individually or in batches, with a recovery backup.

## 0.6.2

### Patch Changes

- 2d56be7: Install and update Skills Sync with npm. Homebrew distribution has ended. SSH now uses the remote PATH or the configured `--launcher` without adding extra search paths.

## 0.6.1

### Patch Changes

- b52880d: Find Skills Sync automatically on Apple Silicon and Intel Macs when SSH omits Homebrew from the remote PATH. Explicit SSH launchers still take precedence.

## 0.6.0

### Minor Changes

- b51dd62: Use the full-width Ledger layout for push and pull comparisons. Filter skills as you type, compare revisions and target agents below the list, and open machine and skill controls without leaving Ledger.

## 0.5.0

### Minor Changes

- 557b321: Browse one machine’s skills at a time in a full-width list that follows your terminal theme. Filter as you type, select multiple skills to update, sync, or remove, or use **Update all** to review updates across the entire inventory.

  Add, label, and forget machines from the terminal. Saved inventories load in the background for faster switching, and missing skills are marked in the list. Use **Sync from** to bring skills to the active machine, including directly between two remote machines.

- f13ae01: Run `ss` as shorthand for `skills-sync`, including all subcommands and options.

### Patch Changes

- a606eb3: Speed up **Update all** and sync previews when several skills share a Git revision. Commands such as `skills-sync list` start faster, and long reviews scroll more smoothly.

## 0.4.0

### Minor Changes

- 3d06402: After removing a global GitHub skill, optionally review and remove matching copies on saved machines. Each machine backs up its copy first and skips edited or conflicting installations.
- b694208: Browse skill details in Overview, Paths, and Sync tabs. Review and send one installed skill to selected machines without updating it first.
- d1ef09e: Press **s** after updating a global GitHub skill to review and push that revision to selected machines. Each machine verifies the update before applying it.

## 0.3.0

### Minor Changes

- d03c7a4: Click skills, machines, selection rows, and footer shortcuts in supported terminals. Use the wheel to scroll and press **y** on the keyboard to confirm changes.

## 0.2.0

### Minor Changes

- bd65b31: Press **m** to repair a missing commit for a global GitHub skill. Skills Sync verifies the installed files against the chosen revision before recording it for sync.

  Push or pull to repair a missing commit on another Mac with matching files. Update both Macs to the same release before syncing because this changes the peer protocol to version 2.

### Patch Changes

- c1b22fc: Show matching skills as already in sync, list the shared revision once, and show selection instructions only for skills you can sync.
- adf7f72: Highlight shortcut keys in bold cyan in the footer and keyboard help.
- 768c0a9: Simplify the npm installation and sync instructions and document the recovery file locations.
