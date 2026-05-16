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
- Update only the bundled Linux helper from `@openai/codex` unless the user explicitly asks to refresh the Electron desktop payload.
- Do not install, close, or restart Codex Desktop during check or prepare.
- Do not use sudo during check or prepare.
- Install only after explicit user confirmation because Codex is Mario's daily driver.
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

`check` prints `latest`, `local`, `installed`, and `update_available`.

`prepare` hydrates the target helper, updates pins, runs Linux tests, packages the app, builds the Linux RPM, and verifies that the RPM embeds the expected helper version. It should end with `rpm=<path>` and `codex-cli <version>`.

`install` stops Codex Desktop, installs the RPM with `codex-sudo dnf5 install`, relaunches Codex Desktop, and verifies that the app came back. Use only after confirmation.

## Workflow

1. Run `check`.
2. If `update_available=false`, report that no update is needed.
3. If `update_available=true`, run `prepare`.
4. Report the version delta, test/build result, verified RPM path, and exact install command.
5. Ask for confirmation before running `install`. If Codex's native choice UI is available, use it for the confirmation; otherwise ask in chat.
6. After install, verify:

```bash
rtk rpm -q codex-desktop --queryformat '%{NAME} %{VERSION}-%{RELEASE}\n'
rtk /usr/lib/codex-desktop/resources/codex --version
rtk pgrep -a -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex'
```
