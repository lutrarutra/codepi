# Automated pi upgrades

Once a day, `.github/workflows/pi-upgrade.yml` checks npm for a new
`@earendil-works/pi-coding-agent` release (with `pi-tui`, which always moves in
lockstep). A release must be at least 48 hours old before it is picked up.

**Stage 1: check and plan**

1. **detect** (script): finds the newest eligible release.
2. **prepare** (script): `scripts/pi-bump.mjs prepare <version>` pins both
   packages, updates the lockfile without install scripts, renames the patch,
   and records whether the patch still applies. It pushes branch `deps/pi`; no
   PR is opened yet.
3. **plan** (Claude Code, **Opus 5.5 at high effort**, read-only): follows
   `.github/upgrade-plan-prompt.md`.
   - Diffs upstream against how CodePi uses pi, and assesses the patch hunk by
     hunk using `patches/README.md`.
   - Runs the full suite to see what breaks.
   - Writes `plan.md` and `plan.json`, with an expected class and whether the
     work is mechanical (`proceed`).
   - Nothing it edits leaves its runner.

**Stage 2: implement**

4. **implement** (Claude Code, **Opus 5.5 at medium effort**, read-only token):
   follows `.github/upgrade-implement-prompt.md`.
   - Carries out the plan: patch, allowlist and mechanical code fixes.
   - Runs the full suite (`make ci`), writes the CHANGELOG entry under
     `## Unreleased`, and rates what it actually did.
   - It is skipped when the plan says the work is not mechanical.
5. **apply** (script): pushes the agent's changes with the App token.
6. **test** (script, no secrets): runs the full suite, `make ci` (types, unit
   tests, smoke test, VSIX packaging and content check), on exactly what was
   pushed.
7. **pr** (script): opens or updates the PR. The body holds a status table; a
   comment holds the plan and the implementation report.
8. **gate** (script, `.github/upgrade-gate.mjs` from `main`): checks fixed
   rules.
   - If they pass, the PR is labelled `upgrade:auto`, and auto-merge is turned
     on when `UPGRADE_AUTOMERGE` is `true`.
   - Otherwise the PR is labelled `upgrade:needs-decision`, with the reasons in
     a comment.
   - The gate can only reject the agents' ratings, never upgrade them. The
     worse of the plan's and the implementation's rating wins.

`ci.yml` runs the same `make ci` on the PR and must pass before anything
merges.

After an upgrade merges, `release-pr.yml` sees the `## Unreleased` entry and
opens or refreshes the **release PR** `chore(release): X.Y.Z` on
`release/next`. By default it does a minor bump, set by `RELEASE_BUMP` or the
dispatch input. Merging that PR makes `tag-release.yml` push `vX.Y.Z`, and
`publish.yml` publishes as before. Nothing is published without you merging
the release PR.

## Gate rules

Auto-merge only when **all** hold:

- Both agents finished. The plan rated it `trivial` or `minor` with
  `proceed: true`, and the implementation rated it `trivial` or `minor` with
  the patch `unchanged`, `regenerated` or `dropped` (not `broken`).
- The full test suite (`make ci`) passed on the exact commit in the PR.
- No pi settings-schema change, and no change to pi's Node requirement
  (`engines.node` from npm).
- Same major version, pi-tui at the same version, and nothing else in
  `package.json` changed.
- Only these paths changed: `package.json`, `package-lock.json`, `patches/*`,
  `.vscodeignore` (only its `!node_modules/` lines), `CHANGELOG.md`, `src/**`
  and `resources/extensions/**`.
- No test files changed, and at most 50 changed lines in `src/` and
  `resources/extensions/`.
- The patch file matches the new version, and `patches/README.md` changed only
  if the patch did.

## One-time setup

1. **GitHub App:** create one with Contents and Pull requests set to
   read & write (Metadata read). Do **not** grant Workflows, so it cannot change
   `.github/workflows/`. Install it on this repo only. Then set:
   - `gh variable set UPGRADE_APP_ID --body <app id>`
   - `gh secret set UPGRADE_APP_KEY < app.private-key.pem`
2. **Claude token:** `gh secret set CLAUDE_CODE_OAUTH_TOKEN`, using the token
   from `claude setup-token`.
3. **Variables:**
   - `gh variable set PI_UPGRADE_ENABLED --body true`
   - `gh variable set UPGRADE_AUTOMERGE --body false`. This is report-only:
     turn it on once the verdicts match what you would have decided.
4. **Settings → General:** turn on *Allow auto-merge*.
5. **Branch protection on `main`:** require the `ci` status check and
   up-to-date branches. No required reviews, or auto-merge can never fire.
   Don't let the App bypass the rules.
6. **Environment `marketplace`** (Settings → Environments):
   - Add a deployment rule: tags `v*` only.
   - Move `VSCE_PAT` and `OVSX_PAT` into it, and delete the repo-level copies.
7. Labels are created by the workflow on its first run.

## Day to day

- **`upgrade:auto`**: merges itself after CI. A release PR then appears.
  Install the VSIX from its `ci` artifact, do the manual QA pass, and merge it
  to publish.
- **`upgrade:needs-decision`**: read the comment. Then either:
  - push fixes to `deps/pi` and merge by hand; or
  - re-run plan and implement with *Actions → pi-upgrade → Run workflow → rerun*; or
  - close the PR, so that version is skipped from then on.

  While such a PR is open, newer releases wait.
- **Force a version**: *Run workflow* with `version = x.y.z`.
- **Pause**: `gh variable set PI_UPGRADE_ENABLED --body false`.
- **Undo** an upgrade: `git revert` its squash commit.

## Security notes

- Workflows that hold tokens run only on `schedule`, `workflow_dispatch` or
  merged PRs, so the workflow file, gate and prompt always come from `main`.
- Both agent jobs have a read-only `GITHUB_TOKEN`, no App token and no publish
  secrets. The planning job's edits are discarded. Upstream text is treated as data (see the prompt). Bash is limited
  to an allowlist.
- The agent jobs run `npm ci` on the new pi release, including dependency
  install scripts, exactly as CI does. Only the Claude token and a read-only
  token are present at that point.
