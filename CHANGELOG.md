# @chungwei/skills-sync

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
