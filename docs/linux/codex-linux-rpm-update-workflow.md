# Codex Linux RPM update workflow

This fork can update the Linux helper binary from `@openai/codex`, rebuild the
Codex Desktop Linux package, and install the resulting RPM.

Check versions:

```bash
rtk ./scripts/codex-linux-helper-update.sh check
```

Prepare a new RPM without installing it:

```bash
rtk ./scripts/codex-linux-helper-update.sh prepare
```

Install the prepared RPM after reviewing the output:

```bash
rtk ./scripts/codex-linux-helper-update.sh install
```

The install step stops `codex-desktop`, installs the RPM through `codex-sudo`,
and relaunches the desktop app. It is intentionally separate from `prepare` so
recurring checks can build an update without replacing a running app.

This workflow updates the bundled Linux helper only. The upstream desktop UI
payload still comes from the reconstructed Electron bundle tracked in this repo.
