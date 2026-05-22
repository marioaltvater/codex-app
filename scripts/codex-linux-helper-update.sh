#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/codex-linux-helper-update.sh check
  scripts/codex-linux-helper-update.sh prepare [VERSION]
  scripts/codex-linux-helper-update.sh install [RPM_PATH]

Modes:
  check     Print installed, local, and latest @openai/codex helper versions.
  prepare   Hydrate the latest helper, update pins, run tests, and build an RPM.
  install   Stop Codex Desktop, install an RPM with codex-sudo, and relaunch it.

Notes:
  - This updates the Linux helper binary from @openai/codex.
  - It does not refresh the Electron desktop payload from a macOS DMG.
  - install is intentionally separate so automation can prepare without replacing a running app.
EOF
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
desktop_root="$repo_root/desktop"
workflow_path="$repo_root/.github/workflows/linux-release.yml"
contract_test_path="$desktop_root/tests/linux/codex-package.red.test.ts"
helper_path="$desktop_root/resources/bin/linux-x64/codex"
rg_path="$desktop_root/resources/bin/linux-x64/rg"

umask 022

mode="${1:-}"
shift || true

require_cmd() {
  local missing=0
  for cmd in "$@"; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      echo "Missing required command: $cmd" >&2
      missing=1
    fi
  done
  if [[ "$missing" -ne 0 ]]; then
    exit 127
  fi
}

latest_version() {
  npm view @openai/codex version --silent
}

local_helper_version() {
  if [[ -x "$helper_path" ]]; then
    "$helper_path" --version | awk '{print $2}'
  else
    echo "missing"
  fi
}

installed_helper_version() {
  local candidates=(
    /usr/lib/codex-desktop/resources/codex
    "$HOME/.local/opt/codex-desktop/current/resources/codex"
  )

  local candidate
  for candidate in "${candidates[@]}"; do
    if [[ -x "$candidate" ]]; then
      "$candidate" --version | awk '{print $2}'
      return
    fi
  done

  if command -v codex >/dev/null 2>&1; then
    codex --version | awk '{print $2}'
    return
  fi

  if command -v codex-desktop >/dev/null 2>&1; then
    local desktop_path desktop_dir bundled_helper
    desktop_path="$(command -v codex-desktop)"
    desktop_dir="$(cd "$(dirname "$desktop_path")" && pwd -P)"
    bundled_helper="$desktop_dir/../opt/codex-desktop/current/resources/codex"
    if [[ -x "$bundled_helper" ]]; then
      "$bundled_helper" --version | awk '{print $2}'
      return
    fi
  else
    :
  fi

  echo "missing"
}

semver_gt() {
  node - "$1" "$2" <<'NODE'
const [a, b] = process.argv.slice(2);
const pa = a.split('.').map(Number);
const pb = b.split('.').map(Number);
for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
  const left = pa[i] ?? 0;
  const right = pb[i] ?? 0;
  if (left > right) process.exit(0);
  if (left < right) process.exit(1);
}
process.exit(1);
NODE
}

patch_version_pins() {
  local version="$1"
  perl -0pi -e "s/\@openai\\/codex\@\\K\\d+\\.\\d+\\.\\d+/$version/g" "$workflow_path" "$contract_test_path"
}

reject_dotslash_launcher() {
  local label="$1"
  local binary_path="$2"

  if LC_ALL=C head -c 256 "$binary_path" | grep -aq 'dotslash'; then
    echo "$label resolved to a dotslash launcher, not a native Linux binary: $binary_path" >&2
    exit 1
  fi
}

hydrate_helper() {
  local version="$1"
  local package_root
  package_root="$(mktemp -d /tmp/codex-cli-package.XXXXXX)"

  npm install --prefix "$package_root" "@openai/codex@$version" >/tmp/codex-cli-package-install.log

  local codex_binary rg_binary
  codex_binary="$(find "$package_root/node_modules" \( -path '*/vendor/*/bin/codex' -o -path '*/vendor/*/codex/codex' \) -type f | head -n 1)"
  rg_binary="$(find "$package_root/node_modules" \( -path '*/vendor/*/codex-path/rg' -o -path '*/vendor/*/path/rg' \) -type f | head -n 1)"
  test -n "$codex_binary"
  test -n "$rg_binary"
  reject_dotslash_launcher "codex helper" "$codex_binary"
  reject_dotslash_launcher "rg helper" "$rg_binary"
  "$codex_binary" --version >/dev/null
  "$rg_binary" --version >/dev/null

  install -m 0755 "$codex_binary" "$helper_path"
  install -m 0755 "$rg_binary" "$rg_path"
  rm -rf "$package_root"
}

ensure_desktop_deps() {
  if [[ ! -d "$desktop_root/node_modules" ]]; then
    npm ci --prefix "$desktop_root"
  fi
}

normalize_packaged_app_permissions() {
  local app_root="$1"
  test -d "$app_root"

  find "$app_root" -type d -exec chmod 0755 {} +
  find "$app_root" -type f -perm /0100 -exec chmod 0755 {} +
  find "$app_root" -type f ! -perm /0100 -exec chmod 0644 {} +
}

build_rpm() {
  local version="$1"
  ensure_desktop_deps
  npm --prefix "$desktop_root" run test:linux >&2
  npm --prefix "$desktop_root" run package >&2
  npm --prefix "$desktop_root" run stage:codex-package -- --output "$desktop_root/out/Codex-linux-x64" --replace-output >&2
  normalize_packaged_app_permissions "$desktop_root/out/Codex-linux-x64"
  npm --prefix "$desktop_root" run make:linux:rpm >&2
  local rpm_path
  rpm_path="$(find "$desktop_root/out/make/rpm" -type f -name '*.rpm' -printf '%p\n' | sort | tail -n 1)"
  test -n "$rpm_path"
  verify_rpm_helper "$rpm_path" "$version"
  echo "$rpm_path"
}

verify_rpm_helper() {
  local rpm_path="$1"
  local expected_version="$2"
  local tmp actual_version rg_version
  tmp="$(mktemp -d /tmp/codex-rpm-verify.XXXXXX)"
  (
    cd "$tmp"
    rpm2cpio "$rpm_path" | cpio -id --quiet ./usr/lib/codex-desktop/resources/codex ./usr/lib/codex-desktop/resources/rg
    actual_version="$(./usr/lib/codex-desktop/resources/codex --version | awk '{print $2}')"
    if [[ "$actual_version" != "$expected_version" ]]; then
      echo "RPM helper version mismatch: expected $expected_version, found $actual_version" >&2
      exit 1
    fi
    reject_dotslash_launcher "RPM rg helper" ./usr/lib/codex-desktop/resources/rg
    rg_version="$(./usr/lib/codex-desktop/resources/rg --version | head -n 1)"
    if [[ "$rg_version" != ripgrep\ * ]]; then
      echo "RPM rg helper did not report a ripgrep version: $rg_version" >&2
      exit 1
    fi
  )
  rm -rf "$tmp"
}

install_rpm() {
  local rpm_path="$1"
  test -f "$rpm_path"
  rpm -qip "$rpm_path" >/dev/null
  command -v codex-sudo >/dev/null

  local package_name rpm_evr_arch installed_evr_arch dnf_action
  package_name="$(rpm -qp --queryformat '%{NAME}' "$rpm_path")"
  rpm_evr_arch="$(rpm -qp --queryformat '%{VERSION}-%{RELEASE}.%{ARCH}' "$rpm_path")"
  installed_evr_arch=""
  if rpm -q "$package_name" >/dev/null 2>&1; then
    installed_evr_arch="$(rpm -q --queryformat '%{VERSION}-%{RELEASE}.%{ARCH}' "$package_name")"
  fi
  dnf_action="install"
  if [[ "$installed_evr_arch" == "$rpm_evr_arch" ]]; then
    dnf_action="reinstall"
  fi

  pkill -TERM -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex' || true
  for _ in $(seq 1 50); do
    if ! pgrep -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex' >/dev/null; then
      break
    fi
    sleep 0.1
  done

  codex-sudo dnf5 "$dnf_action" -y "$rpm_path"
  nohup env ELECTRON_OZONE_PLATFORM_HINT=wayland codex-desktop --ozone-platform=wayland >/tmp/codex-desktop-restart.log 2>&1 &
  for _ in $(seq 1 50); do
    if pgrep -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex' >/dev/null; then
      return 0
    fi
    sleep 0.1
  done
  echo "Codex Desktop did not appear to relaunch within 5 seconds." >&2
  exit 1
}

case "$mode" in
  check)
    require_cmd npm node awk
    latest="$(latest_version)"
    local_version="$(local_helper_version)"
    installed_version="$(installed_helper_version)"
    echo "latest=$latest"
    echo "local=$local_version"
    echo "installed=$installed_version"
    if [[ "$installed_version" != "missing" ]] && semver_gt "$latest" "$installed_version"; then
      echo "update_available=true"
    else
      echo "update_available=false"
    fi
    ;;
  prepare)
    require_cmd npm node perl find install rpm2cpio cpio head grep
    version="${1:-$(latest_version)}"
    echo "Preparing @openai/codex@$version"
    hydrate_helper "$version"
    patch_version_pins "$version"
    rpm_path="$(build_rpm "$version")"
    echo "rpm=$rpm_path"
    "$helper_path" --version
    ;;
  install)
    require_cmd rpm codex-sudo dnf5 pgrep pkill nohup
    rpm_path="${1:-}"
    if [[ -z "$rpm_path" ]]; then
      rpm_path="$(find "$desktop_root/out/make/rpm" -type f -name '*.rpm' -printf '%p\n' | sort | tail -n 1)"
    fi
    install_rpm "$rpm_path"
    echo "installed=$rpm_path"
    ;;
  -h|--help|help|"")
    usage
    ;;
  *)
    echo "Unknown mode: $mode" >&2
    usage >&2
    exit 2
    ;;
esac
