#!/usr/bin/env bash
set -euo pipefail

skill_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
repo_root="$(cd "$skill_dir/../../.." && pwd)"

exec "$repo_root/scripts/codex-linux-helper-update.sh" "$@"
