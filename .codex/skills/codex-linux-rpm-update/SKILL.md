---
name: codex-linux-rpm-update
description: Use when checking, preparing, verifying, or installing Mario's Codex Desktop Linux RPM update from the local codex-app fork. Handles @openai/codex helper updates, RPM rebuilds, verification, and confirmation-gated installation.
metadata:
  short-description: Update Codex Desktop Linux RPM
---

# Codex Linux RPM Update

Use this skill for Mario's Codex Desktop Linux RPM packaging lane in this repo.
The active checkout is `/home/mario/Repositories/External/codex-app`, with
Mario's personal fork `marioaltvater/codex-app` as `origin` and
`am-will/codex-app` as `upstream`.

## Contract

- Keep the source-of-truth updater in `scripts/codex-linux-helper-update.sh`.
- Use the bundled wrapper `scripts/update.sh` from this skill, or call the source script directly.
- The installed daily automation should call `/home/mario/.local/bin/codex-desktop-update-now`, which delegates back to this repo-local updater. Do not restore the older GitHub-release RPM polling flow.
- Check both the bundled Linux helper from `@openai/codex` and the recovered
  Electron desktop payload version. The app payload freshness check uses the
  official Codex app changelog.
- Refreshing the Electron desktop payload is automated from the static Codex DMG
  URL `https://persistent.oaistatic.com/codex-app-prod/Codex.dmg` by default.
  Override the payload source with
  `CODEX_DESKTOP_APP_ASAR=/path/to/app.asar`, `CODEX_DESKTOP_DMG=/path/to/Codex.dmg`,
  `CODEX_DESKTOP_DMG_URL=https://...`, `CODEX_DESKTOP_ZIP=/path/to/Codex-darwin-arm64.zip`,
  `prepare --app-asar <path>`, `prepare --dmg <path>`, `prepare --dmg-url <url>`,
  or `prepare --zip <path>`. The updater also auto-detects
  `desktop/tmp/upstream-<app_version>/app.asar` and
  `desktop/tmp/upstream-<app_version>/Codex-darwin-arm64-<app_version>.zip`.
- Do not install, close, or restart Codex Desktop during check or prepare.
- Do not use sudo during check or prepare.
- Install only after explicit user confirmation because Codex is Mario's daily driver.
- After Mario confirms the Fedora VM install, the detached installer may trigger
  `scripts/codex-fleet-update.sh post-fedora-install <version>` to update
  remote headless Codex CLI installs on `loomia-devbox`, `tools`, and
  `studio-proxmox`. This fleet trigger is downstream of the explicit Fedora
  install confirmation; do not run it from scheduled check/prepare.
- Treat `workspace_dependencies` as unsupported for this build unless live evidence changes.

## Commands

From the repo root:

```bash
rtk ./.codex/skills/codex-linux-rpm-update/scripts/update.sh check
rtk ./.codex/skills/codex-linux-rpm-update/scripts/update.sh prepare
rtk ./.codex/skills/codex-linux-rpm-update/scripts/update.sh install <rpm_path>
```

Stable global wrapper used by the automation:

```bash
rtk /home/mario/.local/bin/codex-desktop-update-now --check
rtk /home/mario/.local/bin/codex-desktop-update-now --prepare
rtk /home/mario/.local/bin/codex-desktop-update-now
```

`check` prints legacy helper fields `latest`, `local`, `installed`, plus
`helper_*`, `app_*`, `app_payload_source`, `helper_update_available`,
`app_update_available`, and aggregate `update_available`.

`prepare` hydrates the target helper, optionally refreshes the app payload from
a provided local DMG/app.asar when the app is stale, updates pins, runs Linux
tests, packages the app, builds the Linux RPM, and verifies that the RPM embeds
the expected helper version. It should end with `rpm=<path>`, `codex-cli <version>`,
and `app=<version>`.

`install` first performs a `codex-sudo -v` preflight, writes a standalone installer under `~/.local/state/codex-desktop-update`, launches it detached, and returns before Codex Desktop is stopped. The detached installer runs `install-foreground`, installs the RPM with `codex-sudo dnf5 install` or `reinstall`, relaunches Codex Desktop, and then runs `doctor`. Use only after confirmation.

`doctor` verifies the installed RPM identity, runs `rpm -V codex-desktop`, checks the bundled helper version, rejects stale user-local launchers, and confirms a Codex Desktop process is running.

## Workflow

1. Run `check`.
2. If `update_available=false`, report that no update is needed.
3. If `app_update_available=true` and `app_payload_source=missing`, report the
   app version delta and the payload-source failure. Do not call `prepare` until
   the URL/source issue is fixed unless Mario explicitly asks for a helper-only
   build with `--skip-app-refresh`.
4. If `update_available=true` and either the helper is stale or an app payload
   source exists, run `prepare`.
5. Report the helper/app version deltas, test/build result, verified RPM path,
   and exact install command.
6. Ask for confirmation before running `install`. If Codex's native choice UI is available, use it for the confirmation; otherwise ask in chat.
7. After install, verify with the doctor:

```bash
rtk ./.codex/skills/codex-linux-rpm-update/scripts/update.sh doctor <rpm_path>
```

Check the remote headless fleet without installing:

```bash
rtk ./.codex/skills/codex-linux-rpm-update/scripts/update.sh fleet-check
```

Run the remote headless fleet update manually only after the Fedora VM install
has been confirmed:

```bash
rtk ./scripts/codex-fleet-update.sh install-remotes <version>
```
