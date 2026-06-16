# Codex Linux RPM update workflow

This fork can update the Linux helper binary from `@openai/codex`, track whether
the recovered Electron desktop payload is stale against the official Codex app
changelog, rebuild the Codex Desktop Linux package, and install the resulting
RPM.

Check versions:

```bash
rtk ./scripts/codex-linux-helper-update.sh check
```

Prepare a new RPM without installing it:

```bash
rtk ./scripts/codex-linux-helper-update.sh prepare
```

When the desktop app payload is stale, `prepare` downloads the current Mac DMG
from the static Codex app endpoint by default:

```text
https://persistent.oaistatic.com/codex-app-prod/Codex.dmg
```

Override the payload source when needed:

```bash
CODEX_DESKTOP_APP_ASAR=/path/to/app.asar rtk ./scripts/codex-linux-helper-update.sh prepare
CODEX_DESKTOP_DMG=/path/to/Codex.dmg rtk ./scripts/codex-linux-helper-update.sh prepare
CODEX_DESKTOP_DMG_URL=https://example.invalid/Codex.dmg rtk ./scripts/codex-linux-helper-update.sh prepare
CODEX_DESKTOP_ZIP=/path/to/Codex-darwin-arm64.zip rtk ./scripts/codex-linux-helper-update.sh prepare
rtk ./scripts/codex-linux-helper-update.sh prepare --app-asar /path/to/app.asar
rtk ./scripts/codex-linux-helper-update.sh prepare --dmg /path/to/Codex.dmg
rtk ./scripts/codex-linux-helper-update.sh prepare --dmg-url https://example.invalid/Codex.dmg
rtk ./scripts/codex-linux-helper-update.sh prepare --zip /path/to/Codex-darwin-arm64.zip
```

If no payload source is available because the default URL/source check fails and
only the app payload is stale, the watch should notify instead of pretending no
update is needed. A helper-only build can still be forced with
`--skip-app-refresh`.

The updater also auto-detects either of these versioned payload locations:

```text
desktop/tmp/upstream-<app_version>/app.asar
desktop/tmp/upstream-<app_version>/Codex-darwin-arm64-<app_version>.zip
```

Install the prepared RPM after reviewing the output:

```bash
rtk ./scripts/codex-linux-helper-update.sh install
```

The install step performs a `codex-sudo` preflight, starts a detached installer,
then returns before stopping `codex-desktop`. The detached installer stops the
desktop app, installs the RPM through `codex-sudo`, relaunches the desktop app,
and runs `doctor`.

After the confirmed Fedora install succeeds, the detached installer triggers the
remote fleet update:

```bash
rtk ./scripts/codex-fleet-update.sh post-fedora-install
```

That updates headless Codex CLI installs on:

- `loomia-devbox`
- `tools`
- `studio-proxmox`

The remote fleet updater installs `@openai/codex` into a writable user-local npm
prefix when a host's system prefix is root-owned, then places a stable
`~/.local/bin/codex` shim on the remote host. It does not install remote desktop
RPMs.

Check remote fleet versions without installing:

```bash
rtk ./scripts/codex-linux-helper-update.sh fleet-check
```

Run the remote update manually after a confirmed Fedora install:

```bash
rtk ./scripts/codex-fleet-update.sh install-remotes <version>
```

The `install` stage is intentionally separate from `prepare` so recurring checks
can build an update without replacing a running app.

The remote fleet update remains helper-only. The desktop app payload is local to
the Fedora RPM and is refreshed from the downloaded/provided DMG, zip, or
app.asar before packaging.
