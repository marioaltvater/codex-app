#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/codex-linux-helper-update.sh check
  scripts/codex-linux-helper-update.sh prepare [VERSION] [--app-asar PATH|--dmg PATH|--dmg-url URL|--zip PATH|--skip-app-refresh]
  scripts/codex-linux-helper-update.sh install [RPM_PATH]
  scripts/codex-linux-helper-update.sh install-foreground [RPM_PATH]
  scripts/codex-linux-helper-update.sh doctor [RPM_PATH]
  scripts/codex-linux-helper-update.sh fleet-check

Modes:
  check     Print installed, local, and latest helper plus desktop app versions.
  prepare   Refresh a provided app payload when needed, hydrate the latest helper,
            update pins, run tests, and build an RPM.
  install   Hand installation to a detached updater, then return before shutdown.
  install-foreground
            Stop Codex Desktop, install an RPM with codex-sudo, and relaunch it.
  doctor    Verify the installed RPM, bundled helper, launcher, and process state.
  fleet-check
            Check Codex CLI versions on remote headless fleet hosts.

Notes:
  - Helper updates come from @openai/codex.
  - Desktop app payload freshness is checked against the official Codex app
    changelog. Refreshing the app payload requires a local source:
    CODEX_DESKTOP_APP_ASAR=/path/to/app.asar, CODEX_DESKTOP_DMG=/path/to/Codex.dmg,
    CODEX_DESKTOP_DMG_URL=https://..., or CODEX_DESKTOP_ZIP=/path/to/Codex-darwin-arm64.zip.
  - install is intentionally separate so automation can prepare without replacing a running app.
  - install detaches before stopping Codex Desktop so the updater survives app shutdown.
  - after a confirmed Fedora install succeeds, the detached installer triggers the
    remote headless fleet update using the installed helper version.
EOF
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
desktop_root="$repo_root/desktop"
workflow_path="$repo_root/.github/workflows/linux-release.yml"
contract_test_path="$desktop_root/tests/linux/codex-package.red.test.ts"
helper_path="$desktop_root/resources/bin/linux-x64/codex"
rg_path="$desktop_root/resources/bin/linux-x64/rg"
fleet_update_path="$repo_root/scripts/codex-fleet-update.sh"
installer_state_root="${XDG_STATE_HOME:-$HOME/.local/state}/codex-desktop-update"
recovered_package_json="$desktop_root/recovered/app-asar-extracted/package.json"
codex_app_changelog_url="https://developers.openai.com/codex/changelog?type=codex-app"
codex_app_default_dmg_url="${CODEX_DESKTOP_DEFAULT_DMG_URL:-https://persistent.oaistatic.com/codex-app-prod/Codex.dmg}"
built_rpm_path=""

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

latest_app_version() {
  node - "$codex_app_changelog_url" <<'NODE'
const https = require('node:https');

const initialUrl = process.argv[2];

function fetch(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        headers: {
          'user-agent': 'codex-linux-rpm-update/1.0',
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (status >= 300 && status < 400 && location && redirects < 5) {
          response.resume();
          resolve(fetch(new URL(location, url).toString(), redirects + 1));
          return;
        }
        if (status < 200 || status >= 300) {
          response.resume();
          reject(new Error(`Codex app changelog returned HTTP ${status}`));
          return;
        }
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => resolve(body));
      },
    );
    request.setTimeout(20000, () => {
      request.destroy(new Error('Timed out fetching Codex app changelog'));
    });
    request.on('error', reject);
  });
}

function extractLatestAppVersion(body) {
  const patterns = [
    /Codex app updates[\s\S]{0,500}?([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i,
    /Computer use and mobile access on Windows[\s\S]{0,500}?([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i,
  ];
  for (const pattern of patterns) {
    const match = body.match(pattern);
    if (match) {
      return match[1];
    }
  }
  return null;
}

fetch(initialUrl)
  .then((body) => {
    const version = extractLatestAppVersion(body);
    if (!version) {
      throw new Error('Could not find latest Codex app version in changelog');
    }
    process.stdout.write(`${version}\n`);
  })
  .catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
NODE
}

local_app_version() {
  if [[ -f "$recovered_package_json" ]]; then
    node - "$recovered_package_json" <<'NODE'
const fs = require('node:fs');
const packagePath = process.argv[2];
const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
process.stdout.write(`${packageJson.version ?? 'missing'}\n`);
NODE
  else
    echo "missing"
  fi
}

installed_app_version() {
  if command -v rpm >/dev/null 2>&1 && rpm -q codex-desktop >/dev/null 2>&1; then
    rpm -q --queryformat '%{VERSION}\n' codex-desktop
    return
  fi

  echo "missing"
}

resolve_app_payload_source() {
  local target_version="${1:-}"

  if [[ -n "${CODEX_DESKTOP_APP_ASAR:-}" ]]; then
    echo "app-asar:$CODEX_DESKTOP_APP_ASAR"
    return
  fi
  if [[ -n "${CODEX_DESKTOP_DMG:-}" ]]; then
    echo "dmg:$CODEX_DESKTOP_DMG"
    return
  fi
  if [[ -n "${CODEX_DESKTOP_DMG_URL:-}" ]]; then
    echo "dmg-url:$CODEX_DESKTOP_DMG_URL"
    return
  fi
  if [[ -n "${CODEX_DESKTOP_ZIP:-}" ]]; then
    echo "zip:$CODEX_DESKTOP_ZIP"
    return
  fi
  if [[ -n "$target_version" && "$target_version" != "unknown" ]]; then
    local versioned_app_asar="$desktop_root/tmp/upstream-$target_version/app.asar"
    local versioned_zip="$desktop_root/tmp/upstream-$target_version/Codex-darwin-arm64-$target_version.zip"
    if [[ -f "$versioned_app_asar" ]]; then
      echo "app-asar:$versioned_app_asar"
      return
    fi
    if [[ -f "$versioned_zip" ]]; then
      echo "zip:$versioned_zip"
      return
    fi
  fi
  if [[ -f "$repo_root/Codex_new.dmg" ]]; then
    echo "dmg:$repo_root/Codex_new.dmg"
    return
  fi
  if [[ -f "$repo_root/Codex.dmg" ]]; then
    echo "dmg:$repo_root/Codex.dmg"
    return
  fi
  if [[ -n "$target_version" && "$target_version" != "unknown" && -n "$codex_app_default_dmg_url" ]]; then
    echo "dmg-url:$codex_app_default_dmg_url"
    return
  fi

  echo "missing"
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

sync_desktop_app_pins() {
  node - "$desktop_root" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');

const desktopRoot = process.argv[2];
const packageJsonPath = path.join(desktopRoot, 'package.json');
const packageLockPath = path.join(desktopRoot, 'package-lock.json');
const recoveredPackageJsonPath = path.join(desktopRoot, 'recovered', 'app-asar-extracted', 'package.json');
const refreshManifestPath = path.join(desktopRoot, 'recovered', 'refresh-manifest.json');

const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
const recoveredPackageJson = JSON.parse(fs.readFileSync(recoveredPackageJsonPath, 'utf8'));
const refreshManifest = JSON.parse(fs.readFileSync(refreshManifestPath, 'utf8'));

const version = recoveredPackageJson.version ?? refreshManifest.version;
const buildNumber = recoveredPackageJson.buildNumber ?? recoveredPackageJson.codexBuildNumber ?? refreshManifest.buildNumber;
const electronVersion = refreshManifest.electronVersion;

if (!version) {
  throw new Error('Recovered Codex app payload did not expose a package version');
}
if (!buildNumber) {
  throw new Error(`Recovered Codex app ${version} did not expose a build number`);
}
if (!electronVersion) {
  throw new Error(`Recovered Codex app ${version} did not expose an Electron version`);
}

packageJson.version = version;
packageJson.codexBuildNumber = String(buildNumber);
packageJson.dependencies ??= {};
for (const dependencyName of ['node-pty', 'tslib']) {
  if (recoveredPackageJson.dependencies?.[dependencyName]) {
    packageJson.dependencies[dependencyName] = recoveredPackageJson.dependencies[dependencyName];
  }
}
if (recoveredPackageJson.dependencies?.['better-sqlite3']) {
  packageJson.dependencies['better-sqlite3'] = recoveredPackageJson.dependencies['better-sqlite3'].replace(/^\^/, '');
}
packageJson.devDependencies ??= {};
packageJson.devDependencies.electron = electronVersion;
fs.writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);

if (fs.existsSync(packageLockPath)) {
  const packageLock = JSON.parse(fs.readFileSync(packageLockPath, 'utf8'));
  packageLock.version = version;
  packageLock.packages ??= {};
  packageLock.packages[''] ??= {};
  packageLock.packages[''].version = version;
  fs.writeFileSync(packageLockPath, `${JSON.stringify(packageLock, null, 2)}\n`);
}
NODE
  npm install --prefix "$desktop_root" --ignore-scripts >&2
}

patch_native_dependency_sources() {
  local better_sqlite3_root="$desktop_root/node_modules/better-sqlite3"
  local node_gyp_build="$desktop_root/node_modules/node-gyp/lib/build.js"

  if [[ -f "$node_gyp_build" ]]; then
    perl -0pi -e 's/fs\.rm\(buildBinsDir, \{ recursive: true, maxRetries: 3 \}\)/fs.rm(buildBinsDir, { recursive: true, force: true, maxRetries: 3 })/g' \
      "$node_gyp_build"
  fi

  if [[ -d "$better_sqlite3_root" ]] && [[ -f "$better_sqlite3_root/src/better_sqlite3.cpp" ]]; then
    mkdir -p "$better_sqlite3_root/build/node_gyp_bins"
    perl -0pi -e 's/v8::External::New\(isolate, addon\)/v8::External::New(isolate, addon, v8::kExternalPointerTypeTagDefault)/g' \
      "$better_sqlite3_root/src/better_sqlite3.cpp"
    perl -0pi -e 's/->Value\(v8::kExternalPointerTypeTagDefault\)/->Value()/g; s/info\.Data\(\)\.As<v8::External>\(\)->Value\(\)/info.Data().As<v8::External>()->Value(v8::kExternalPointerTypeTagDefault)/g' \
      "$better_sqlite3_root/src/util/macros.cpp"
    perl -0pi -e 's/(SetNativeDataProperty\(\s*InternalizedFromLatin1\(isolate, name\),\s*func,\s*)0(\s*,\s*data\s*\);)/${1}nullptr${2}/g' \
      "$better_sqlite3_root/src/util/helpers.cpp"
  fi
}

prepare_helper_version=""
prepare_app_asar=""
prepare_dmg=""
prepare_dmg_url=""
prepare_zip=""
prepare_app_version=""
prepare_skip_app_refresh="false"

parse_prepare_args() {
  prepare_helper_version=""
  prepare_app_asar="${CODEX_DESKTOP_APP_ASAR:-}"
  prepare_dmg="${CODEX_DESKTOP_DMG:-}"
  prepare_dmg_url="${CODEX_DESKTOP_DMG_URL:-}"
  prepare_zip="${CODEX_DESKTOP_ZIP:-}"
  prepare_app_version=""
  prepare_skip_app_refresh="false"

  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --app-asar)
        prepare_app_asar="${2:-}"
        if [[ -z "$prepare_app_asar" ]]; then
          echo "Missing value for --app-asar" >&2
          exit 2
        fi
        shift 2
        ;;
      --dmg)
        prepare_dmg="${2:-}"
        if [[ -z "$prepare_dmg" ]]; then
          echo "Missing value for --dmg" >&2
          exit 2
        fi
        shift 2
        ;;
      --dmg-url)
        prepare_dmg_url="${2:-}"
        if [[ -z "$prepare_dmg_url" ]]; then
          echo "Missing value for --dmg-url" >&2
          exit 2
        fi
        shift 2
        ;;
      --zip)
        prepare_zip="${2:-}"
        if [[ -z "$prepare_zip" ]]; then
          echo "Missing value for --zip" >&2
          exit 2
        fi
        shift 2
        ;;
      --skip-app-refresh)
        prepare_skip_app_refresh="true"
        shift
        ;;
      --helper-version)
        prepare_helper_version="${2:-}"
        if [[ -z "$prepare_helper_version" ]]; then
          echo "Missing value for --helper-version" >&2
          exit 2
        fi
        shift 2
        ;;
      --*)
        echo "Unknown prepare option: $1" >&2
        exit 2
        ;;
      *)
        if [[ -n "$prepare_helper_version" ]]; then
          echo "Unexpected extra prepare argument: $1" >&2
          exit 2
        fi
        prepare_helper_version="$1"
        shift
        ;;
    esac
  done
}

refresh_app_payload() {
  local args=()
  local tmp_zip_extract=""
  local tmp_download=""
  if [[ -n "$prepare_app_asar" ]]; then
    test -f "$prepare_app_asar"
    args=(--app-asar "$prepare_app_asar")
  elif [[ -n "$prepare_dmg" ]]; then
    test -f "$prepare_dmg"
    args=(--dmg "$prepare_dmg")
  elif [[ -n "$prepare_dmg_url" ]]; then
    command -v curl >/dev/null
    local target_dir target_dmg
    if [[ -n "$prepare_app_version" && "$prepare_app_version" != "unknown" ]]; then
      target_dir="$desktop_root/tmp/upstream-$prepare_app_version"
    else
      target_dir="$desktop_root/tmp/upstream-download"
    fi
    mkdir -p "$target_dir"
    target_dmg="$target_dir/Codex.dmg"
    tmp_download="$(mktemp "$target_dir/Codex.dmg.partial.XXXXXX")"
    trap 'rm -rf "$tmp_zip_extract" "$tmp_download"' RETURN
    echo "Downloading Codex desktop DMG: $prepare_dmg_url" >&2
    curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 --max-time 900 -o "$tmp_download" "$prepare_dmg_url"
    test -s "$tmp_download"
    mv "$tmp_download" "$target_dmg"
    tmp_download=""
    args=(--dmg "$target_dmg")
  elif [[ -n "$prepare_zip" ]]; then
    test -f "$prepare_zip"
    command -v unzip >/dev/null
    tmp_zip_extract="$(mktemp -d /tmp/codex-desktop-zip.XXXXXX)"
    trap 'rm -rf "$tmp_zip_extract"' RETURN
    unzip -p "$prepare_zip" '*/Contents/Resources/app.asar' >"$tmp_zip_extract/app.asar"
    test -s "$tmp_zip_extract/app.asar"
    args=(--app-asar "$tmp_zip_extract/app.asar")
  else
    return 1
  fi

  echo "Refreshing Codex desktop payload" >&2
  local refresh_status=0
  node "$desktop_root/scripts/refresh-recovered-from-dmg.mjs" "${args[@]}" >&2 || refresh_status=$?
  if [[ -n "$tmp_zip_extract" ]]; then
    rm -rf "$tmp_zip_extract"
    tmp_zip_extract=""
  fi
  if [[ -n "$tmp_download" ]]; then
    rm -f "$tmp_download"
    tmp_download=""
  fi
  trap - RETURN
  return "$refresh_status"
}

use_resolved_app_payload_source() {
  local source="$1"
  case "$source" in
    app-asar:*)
      prepare_app_asar="${source#app-asar:}"
      ;;
    dmg:*)
      prepare_dmg="${source#dmg:}"
      ;;
    dmg-url:*)
      prepare_dmg_url="${source#dmg-url:}"
      ;;
    zip:*)
      prepare_zip="${source#zip:}"
      ;;
    missing|"")
      return 1
      ;;
    *)
      echo "Unknown app payload source: $source" >&2
      return 1
      ;;
  esac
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
  npm --prefix "$desktop_root" run rebuild:natives >&2
  npm --prefix "$desktop_root" run test:linux >&2
  npm --prefix "$desktop_root" run package >&2
  npm --prefix "$desktop_root" run stage:codex-package -- --output "$desktop_root/out/Codex-linux-x64" --replace-output >&2
  normalize_packaged_app_permissions "$desktop_root/out/Codex-linux-x64"
  npm --prefix "$desktop_root" run make:linux:rpm >&2
  built_rpm_path="$(find "$desktop_root/out/make/rpm" -type f -name '*.rpm' -printf '%p\n' | sort | tail -n 1)"
  test -n "$built_rpm_path"
  verify_rpm_helper "$built_rpm_path" "$version"
  smoke_prepared_linux_runtime
}

smoke_prepared_linux_runtime() {
  local output_root="$desktop_root/out/Codex-linux-x64"
  local smoke_root="$desktop_root/tmp/smoke-prepared-$(local_app_version)"

  test -x "$output_root/Codex"
  npm --prefix "$desktop_root" run smoke:linux:runtime -- \
    --output-root "$output_root" \
    --work-root "$smoke_root" \
    --timeout-ms 90000 >&2
}

verify_rpm_helper() {
  local rpm_path="$1"
  local expected_version="$2"
  local tmp actual_version rg_version
  tmp="$(mktemp -d /tmp/codex-rpm-verify.XXXXXX)"
  trap 'rm -rf "$tmp"' RETURN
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
  trap - RETURN
  rm -rf "$tmp"
}

latest_rpm_path() {
  find "$desktop_root/out/make/rpm" -type f -name '*.rpm' -printf '%p\n' | sort | tail -n 1
}

doctor_check() {
  local rpm_path="${1:-}"
  local package_name expected_evr_arch installed_evr_arch helper_version launcher_path running_match

  if [[ -n "$rpm_path" ]]; then
    test -f "$rpm_path"
    rpm -qip "$rpm_path" >/dev/null
    package_name="$(rpm -qp --queryformat '%{NAME}' "$rpm_path")"
    expected_evr_arch="$(rpm -qp --queryformat '%{VERSION}-%{RELEASE}.%{ARCH}' "$rpm_path")"
  else
    package_name="codex-desktop"
    expected_evr_arch=""
  fi

  installed_evr_arch="$(rpm -q --queryformat '%{VERSION}-%{RELEASE}.%{ARCH}' "$package_name")"
  echo "rpm_package=$package_name"
  echo "rpm_installed=$installed_evr_arch"

  if [[ -n "$expected_evr_arch" ]]; then
    echo "rpm_expected=$expected_evr_arch"
    if [[ "$installed_evr_arch" != "$expected_evr_arch" ]]; then
      echo "Installed RPM mismatch: expected $expected_evr_arch, found $installed_evr_arch" >&2
      return 1
    fi
  fi

  rpm -V "$package_name"
  helper_version="$(/usr/lib/codex-desktop/resources/codex --version)"
  echo "helper=$helper_version"

  launcher_path="$(command -v codex-desktop || true)"
  echo "launcher=${launcher_path:-missing}"
  if [[ -z "$launcher_path" ]]; then
    echo "codex-desktop launcher not found on PATH" >&2
    return 1
  fi
  if [[ "$launcher_path" == "$HOME/.local/bin/codex-desktop" ]] && grep -q 'exec /usr/bin/codex-desktop' "$launcher_path"; then
    echo "launcher_wrapper=usr-bin"
  elif [[ "$launcher_path" == "$HOME/.local/opt/codex-desktop/"* || "$launcher_path" == "$HOME/.local/bin/codex-desktop" ]]; then
    echo "codex-desktop launcher may still point at a user-local install: $launcher_path" >&2
    return 1
  fi

  running_match="$(pgrep -a -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex' || true)"
  if [[ -z "$running_match" ]]; then
    echo "Codex Desktop is not running." >&2
    return 1
  fi
  echo "$running_match" | sed 's/^/process=/'
}

sudo_preflight() {
  command -v codex-sudo >/dev/null
  codex-sudo -v
}

install_rpm_foreground() {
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

  sudo_preflight

  pkill -TERM -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex' || true
  for _ in $(seq 1 50); do
    if ! pgrep -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex' >/dev/null; then
      break
    fi
    sleep 0.1
  done

  codex-sudo dnf5 "$dnf_action" -y "$rpm_path"
  setsid nohup env -i \
    HOME="$HOME" \
    USER="${USER:-mario}" \
    LOGNAME="${LOGNAME:-${USER:-mario}}" \
    SHELL="${SHELL:-/bin/bash}" \
    LANG="${LANG:-en_US.UTF-8}" \
    PATH="/home/mario/.local/bin:/usr/local/bin:/usr/bin:/bin" \
    DISPLAY="${DISPLAY:-}" \
    WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-}" \
    XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-}" \
    DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-}" \
    XDG_SESSION_TYPE="${XDG_SESSION_TYPE:-wayland}" \
    XDG_CURRENT_DESKTOP="${XDG_CURRENT_DESKTOP:-GNOME}" \
    XDG_SESSION_DESKTOP="${XDG_SESSION_DESKTOP:-gnome}" \
    ELECTRON_OZONE_PLATFORM_HINT=wayland \
    codex-desktop --ozone-platform=wayland >/tmp/codex-desktop-restart.log 2>&1 &
  for _ in $(seq 1 50); do
    if pgrep -f 'codex-desktop --ozone-platform|/usr/lib/codex-desktop/Codex' >/dev/null; then
      return 0
    fi
    sleep 0.1
  done
  echo "Codex Desktop did not appear to relaunch within 5 seconds." >&2
  exit 1
}

write_detached_installer() {
  local rpm_path="$1"
  local run_id script_path log_path
  mkdir -p "$installer_state_root"
  run_id="$(date -u +%Y%m%dT%H%M%SZ)-$$"
  script_path="$installer_state_root/install-$run_id.sh"
  log_path="$installer_state_root/install-$run_id.log"

  cat >"$script_path" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec >>"$log_path" 2>&1
echo "started=\$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "rpm=$rpm_path"
cd "$repo_root"
"$repo_root/scripts/codex-linux-helper-update.sh" install-foreground "$rpm_path"
if [[ -x "$fleet_update_path" ]]; then
  fleet_version="\$(/usr/lib/codex-desktop/resources/codex --version | awk '{print \$2}')"
  echo "fleet_update_started=\$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "fleet_target_version=\$fleet_version"
  "$fleet_update_path" post-fedora-install "\$fleet_version" || echo "fleet_update_failed=\$?"
  echo "fleet_update_finished=\$(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
echo "finished=\$(date -u +%Y-%m-%dT%H:%M:%SZ)"
EOF
  chmod 0755 "$script_path"
  echo "$script_path"
}

install_rpm_detached() {
  local rpm_path="$1"
  test -f "$rpm_path"
  rpm -qip "$rpm_path" >/dev/null
  sudo_preflight

  local script_path log_path
  script_path="$(write_detached_installer "$rpm_path")"
  log_path="${script_path%.sh}.log"
  setsid nohup "$script_path" >/dev/null 2>&1 < /dev/null &
  echo "detached_installer=$script_path"
  echo "log=$log_path"
}

case "$mode" in
  check)
    require_cmd npm node awk
    latest="$(latest_version)"
    local_version="$(local_helper_version)"
    installed_version="$(installed_helper_version)"
    app_latest="$(latest_app_version 2>/dev/null || echo unknown)"
    app_local="$(local_app_version)"
    app_installed="$(installed_app_version)"
    app_payload_source="$(resolve_app_payload_source "$app_latest")"
    echo "latest=$latest"
    echo "local=$local_version"
    echo "installed=$installed_version"
    echo "helper_latest=$latest"
    echo "helper_local=$local_version"
    echo "helper_installed=$installed_version"
    echo "app_latest=$app_latest"
    echo "app_local=$app_local"
    echo "app_installed=$app_installed"
    echo "app_payload_source=$app_payload_source"
    helper_update_available=false
    if [[ "$installed_version" != "missing" ]] && semver_gt "$latest" "$installed_version"; then
      helper_update_available=true
    fi
    app_update_available=false
    if [[ "$app_latest" != "unknown" ]] && [[ "$app_installed" != "missing" ]] && semver_gt "$app_latest" "$app_installed"; then
      app_update_available=true
    fi
    echo "helper_update_available=$helper_update_available"
    echo "app_update_available=$app_update_available"
    if [[ "$helper_update_available" == "true" || "$app_update_available" == "true" ]]; then
      echo "update_available=true"
    else
      echo "update_available=false"
    fi
    ;;
  prepare)
    require_cmd npm node perl find install rpm2cpio cpio head grep
    parse_prepare_args "$@"
    version="${prepare_helper_version:-$(latest_version)}"
    app_latest="$(latest_app_version 2>/dev/null || echo unknown)"
    prepare_app_version="$app_latest"
    app_installed="$(installed_app_version)"
    app_update_available=false
    if [[ "$app_latest" != "unknown" ]] && [[ "$app_installed" != "missing" ]] && semver_gt "$app_latest" "$app_installed"; then
      app_update_available=true
    fi
    if [[ "$prepare_skip_app_refresh" != "true" && "$app_update_available" == "true" ]]; then
      if [[ -z "$prepare_app_asar" && -z "$prepare_dmg" && -z "$prepare_dmg_url" && -z "$prepare_zip" ]]; then
        use_resolved_app_payload_source "$(resolve_app_payload_source "$app_latest")" || true
      fi
      if ! refresh_app_payload; then
        echo "Codex app payload update is available: installed=$app_installed latest=$app_latest" >&2
        echo "Provide the latest payload with CODEX_DESKTOP_APP_ASAR=/path/to/app.asar, CODEX_DESKTOP_DMG=/path/to/Codex.dmg, CODEX_DESKTOP_DMG_URL=https://..., CODEX_DESKTOP_ZIP=/path/to/Codex-darwin-arm64.zip, or place it under desktop/tmp/upstream-$app_latest/. Pass --skip-app-refresh only for a helper-only build." >&2
        exit 3
      fi
      refreshed_app_version="$(local_app_version)"
      if semver_gt "$app_latest" "$refreshed_app_version"; then
        echo "Provided Codex app payload is stale: refreshed=$refreshed_app_version latest=$app_latest" >&2
        exit 4
      fi
    elif [[ "$prepare_skip_app_refresh" != "true" && ( -n "$prepare_app_asar" || -n "$prepare_dmg" || -n "$prepare_dmg_url" || -n "$prepare_zip" ) ]]; then
      refresh_app_payload
    fi
    echo "Preparing @openai/codex@$version"
    sync_desktop_app_pins
    patch_native_dependency_sources
    hydrate_helper "$version"
    patch_version_pins "$version"
    build_rpm "$version"
    echo "rpm=$built_rpm_path"
    "$helper_path" --version
    echo "app=$(local_app_version)"
    ;;
  install)
    require_cmd rpm codex-sudo dnf5 pgrep pkill nohup setsid date
    rpm_path="${1:-}"
    if [[ -z "$rpm_path" ]]; then
      rpm_path="$(latest_rpm_path)"
    fi
    install_rpm_detached "$rpm_path"
    echo "install_handed_off=$rpm_path"
    ;;
  install-foreground)
    require_cmd rpm codex-sudo dnf5 pgrep pkill nohup
    rpm_path="${1:-}"
    if [[ -z "$rpm_path" ]]; then
      rpm_path="$(latest_rpm_path)"
    fi
    install_rpm_foreground "$rpm_path"
    echo "installed=$rpm_path"
    doctor_check "$rpm_path"
    ;;
  doctor)
    require_cmd rpm pgrep sed
    doctor_check "${1:-}"
    ;;
  fleet-check)
    "$fleet_update_path" check "$@"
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
