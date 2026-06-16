#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/codex-fleet-update.sh check [--target VERSION]
  scripts/codex-fleet-update.sh fleet-check [--target VERSION]
  scripts/codex-fleet-update.sh install-remotes VERSION
  scripts/codex-fleet-update.sh post-fedora-install [VERSION]

Modes:
  check                 Check remote CLI and app-server state.
  fleet-check           Alias for check.
  install-remotes       Bring remote CLI/app-server state to VERSION.
  post-fedora-install   Resolve VERSION from Fedora's current Codex CLI when
                        omitted, then install the same CLI version remotely.

Notes:
  - Fedora is the only Codex Desktop app host.
  - Remote hosts are headless CLI hosts. Some may have a Codex app-server
    daemon, but none should receive a desktop RPM.
  - With --target, update_available means the remote CLI or running app-server
    does not match that exact target version. Without --target it only compares
    the remote CLI with npm's latest @openai/codex version when npm is reachable.
EOF
}

ssh_opts=(
  -o BatchMode=yes
  -o ConnectTimeout=8
  -o ServerAliveInterval=10
  -o ServerAliveCountMax=2
)

fleet_hosts=(
  "loomia-devbox|Loomia DevBox"
  "tools|Loomia Tools"
  "studio-proxmox|Studio Proxmox"
)

mode="${1:-}"
shift || true

local_cli_version() {
  if command -v codex >/dev/null 2>&1; then
    codex --version | awk '{print $2}'
    return
  fi

  if [[ -x /usr/lib/codex-desktop/resources/codex ]]; then
    /usr/lib/codex-desktop/resources/codex --version | awk '{print $2}'
    return
  fi

  echo "missing"
}

parse_check_args() {
  check_target_version=""
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --target)
        check_target_version="${2:-}"
        if [[ -z "$check_target_version" ]]; then
          echo "--target requires VERSION." >&2
          exit 2
        fi
        shift 2
        ;;
      --target=*)
        check_target_version="${1#--target=}"
        shift
        ;;
      -h|--help|help)
        usage
        exit 0
        ;;
      *)
        echo "Unknown check argument: $1" >&2
        usage >&2
        exit 2
        ;;
    esac
  done
}

run_remote_check() {
  local alias="$1"
  local target_version="${2:-}"

  timeout 45 ssh "${ssh_opts[@]}" "$alias" 'bash -s' -- "$target_version" <<'REMOTE'
set -euo pipefail

target_version="${1:-}"

if [[ -f "$HOME/.profile" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.profile" >/dev/null 2>&1 || true
fi

export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"

json_string_field() {
  local field="$1"
  sed -n "s/.*\"$field\":\"\([^\"]*\)\".*/\1/p"
}

codex_path="$(command -v codex || true)"
cli_installed="missing"
if [[ -n "$codex_path" ]]; then
  cli_installed="$(codex --version 2>/dev/null | awk '{print $2}' || true)"
fi
cli_installed="${cli_installed:-missing}"

npm_latest="unknown"
npm_status="missing"
npm_prefix="unknown"
if command -v npm >/dev/null 2>&1; then
  npm_status="ok"
  npm_prefix="$(npm prefix -g 2>/dev/null || echo unknown)"
  npm_latest="$(timeout 20 npm view @openai/codex version --silent 2>/dev/null || echo unknown)"
  if [[ "$npm_latest" == "unknown" ]]; then
    npm_status="latest_unknown"
  fi
fi

app_server_status="not_running"
app_server_json="not_running"
app_server_cli_version=""
app_server_version=""
if timeout 10 codex app-server daemon version >/tmp/codex-fleet-app-server-check.json 2>/dev/null; then
  app_server_status="running"
  app_server_json="$(tr -d '\n' </tmp/codex-fleet-app-server-check.json)"
  app_server_cli_version="$(printf '%s\n' "$app_server_json" | json_string_field cliVersion)"
  app_server_version="$(printf '%s\n' "$app_server_json" | json_string_field appServerVersion)"
fi

cli_matches_target="unknown"
app_server_matches_target="unknown"
update_available="false"

if [[ -n "$target_version" ]]; then
  if [[ "$cli_installed" == "$target_version" ]]; then
    cli_matches_target="true"
  else
    cli_matches_target="false"
    update_available="true"
  fi

  app_server_matches_target="true"
  if [[ "$app_server_status" == "running" ]]; then
    if [[ -n "$app_server_cli_version" && "$app_server_cli_version" != "$target_version" ]]; then
      app_server_matches_target="false"
      update_available="true"
    fi
    if [[ -n "$app_server_version" && "$app_server_version" != "$target_version" ]]; then
      app_server_matches_target="false"
      update_available="true"
    fi
  fi
elif [[ "$npm_latest" != "unknown" && "$cli_installed" != "missing" && "$npm_latest" != "$cli_installed" ]]; then
  update_available="true"
fi

echo "target_version=${target_version:-none}"
echo "codex_path=${codex_path:-missing}"
echo "cli_installed=$cli_installed"
echo "installed=$cli_installed"
echo "npm_status=$npm_status"
echo "npm_prefix=$npm_prefix"
echo "npm_latest=$npm_latest"
echo "latest=$npm_latest"
echo "cli_matches_target=$cli_matches_target"
echo "app_server_status=$app_server_status"
echo "app_server_cli_version=${app_server_cli_version:-none}"
echo "app_server_version=${app_server_version:-none}"
echo "app_server_matches_target=$app_server_matches_target"
echo "app_server=$app_server_json"
echo "update_available=$update_available"

if [[ -z "$codex_path" || "$cli_installed" == "missing" ]]; then
  exit 1
fi
REMOTE
}

run_remote_install() {
  local alias="$1"
  local version="$2"

  timeout 180 ssh "${ssh_opts[@]}" "$alias" 'bash -s' -- "$version" <<'REMOTE'
set -euo pipefail

version="$1"

if [[ -f "$HOME/.profile" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.profile" >/dev/null 2>&1 || true
fi

export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"

json_string_field() {
  local field="$1"
  sed -n "s/.*\"$field\":\"\([^\"]*\)\".*/\1/p"
}

read_app_server_state() {
  local output_path="$1"
  if timeout 10 codex app-server daemon version >"$output_path" 2>/dev/null; then
    tr -d '\n' <"$output_path"
  else
    printf 'not_running'
  fi
}

app_server_matches_target() {
  local app_server_json="$1"
  local target="$2"
  local app_server_cli_version app_server_version

  if [[ "$app_server_json" == "not_running" ]]; then
    return 0
  fi

  app_server_cli_version="$(printf '%s\n' "$app_server_json" | json_string_field cliVersion)"
  app_server_version="$(printf '%s\n' "$app_server_json" | json_string_field appServerVersion)"

  if [[ -n "$app_server_cli_version" && "$app_server_cli_version" != "$target" ]]; then
    return 1
  fi
  if [[ -n "$app_server_version" && "$app_server_version" != "$target" ]]; then
    return 1
  fi
  return 0
}

before_path="$(command -v codex || true)"
before_version="missing"
if [[ -n "$before_path" ]]; then
  before_version="$(codex --version 2>/dev/null | awk '{print $2}' || true)"
fi
before_version="${before_version:-missing}"

before_app_server="$(read_app_server_state /tmp/codex-fleet-app-server-before.json)"
install_skipped="false"
install_prefix="skipped"
npm_prefix="skipped"

if [[ "$before_version" != "$version" ]]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "npm=missing" >&2
    exit 127
  fi

  configured_prefix="$(npm prefix -g 2>/dev/null || true)"
  npm_prefix="${configured_prefix:-unknown}"
  install_prefix="$configured_prefix"
  if [[ -z "$install_prefix" || "$install_prefix" == "/usr" || "$install_prefix" == "/usr/local" || ! -w "$install_prefix" ]]; then
    install_prefix="$HOME/.local"
  fi

  mkdir -p "$install_prefix" "$HOME/.local/bin"
  if [[ "$install_prefix" == "$HOME/.local" && -L "$HOME/.local/bin/codex" ]]; then
    rm -f "$HOME/.local/bin/codex"
  fi

  NPM_CONFIG_PREFIX="$install_prefix" npm install -g --force "@openai/codex@$version"

  installed_bin="$install_prefix/bin/codex"
  if [[ ! -x "$installed_bin" ]]; then
    echo "installed_codex_bin_missing=$installed_bin" >&2
    exit 1
  fi

  if [[ "$installed_bin" != "$HOME/.local/bin/codex" ]]; then
    ln -sfn "$installed_bin" "$HOME/.local/bin/codex"
  fi
  hash -r || true
else
  install_skipped="already_cli_target"
fi

path_status="not_changed"
bashrc="$HOME/.bashrc"
path_marker="# Codex fleet updater: prefer user-local Codex CLI"
path_line='export PATH="$HOME/.local/bin:$PATH"'
if [[ -f "$bashrc" ]]; then
  if grep -Fq "$path_marker" "$bashrc"; then
    path_status="already_configured"
  else
    tmp_bashrc="$(mktemp)"
    awk -v marker="$path_marker" -v line="$path_line" '
      !inserted && $0 ~ /^case \$- in/ {
        print marker;
        print line;
        print "";
        inserted = 1;
      }
      { print }
      END {
        if (!inserted) {
          print "";
          print marker;
          print line;
        }
      }
    ' "$bashrc" >"$tmp_bashrc"
    cat "$tmp_bashrc" >"$bashrc"
    rm -f "$tmp_bashrc"
    path_status="updated"
  fi
fi

after_path="$(PATH="$HOME/.local/bin:${install_prefix:-}/bin:$PATH" command -v codex || true)"
after_version="$(PATH="$HOME/.local/bin:${install_prefix:-}/bin:$PATH" codex --version | awk '{print $2}')"

if [[ "$after_version" != "$version" ]]; then
  echo "version_mismatch expected=$version actual=$after_version" >&2
  exit 1
fi

current_uid="$(id -u)"
stale_app_server_pids="none"
app_server_restart="not_needed"
if ! app_server_matches_target "$before_app_server" "$version"; then
  stale_app_server_pids="$(
    ps -eo pid=,uid=,args= |
      awk -v uid="$current_uid" '
        $2 == uid && index($0, "codex app-server --listen unix://") > 0 {
          print $1
        }
      '
  )"
  stale_app_server_pids="${stale_app_server_pids//$'\n'/ }"
  stale_app_server_pids="${stale_app_server_pids:-none}"
  if [[ "$stale_app_server_pids" != "none" ]]; then
    kill $stale_app_server_pids 2>/dev/null || true
    sleep 1
  fi
  if PATH="$HOME/.local/bin:${install_prefix:-}/bin:$PATH" codex app-server daemon restart >/tmp/codex-fleet-app-server-restart.log 2>&1; then
    app_server_restart="restarted"
  else
    app_server_restart="failed"
    cat /tmp/codex-fleet-app-server-restart.log >&2 || true
    exit 1
  fi
fi

after_app_server="$(read_app_server_state /tmp/codex-fleet-app-server-after.json)"
if ! app_server_matches_target "$after_app_server" "$version"; then
  echo "app_server_version_mismatch expected=$version actual=$after_app_server" >&2
  exit 1
fi

if [[ "$before_version" == "$version" && "$install_skipped" == "already_cli_target" && "$stale_app_server_pids" == "none" ]]; then
  install_skipped="already_at_target"
fi

echo "target_version=$version"
echo "before_path=${before_path:-missing}"
echo "before=$before_version"
echo "before_app_server=$before_app_server"
echo "npm_prefix=$npm_prefix"
echo "install_prefix=$install_prefix"
echo "after_path=$after_path"
echo "after=$after_version"
echo "bashrc_path=$path_status"
echo "stale_app_server_pids=$stale_app_server_pids"
echo "app_server_restart=$app_server_restart"
echo "after_app_server=$after_app_server"
echo "install_skipped=$install_skipped"
REMOTE
}

for_each_host_check() {
  local target_version="${1:-}"
  local entry alias label status
  status=0
  for entry in "${fleet_hosts[@]}"; do
    IFS='|' read -r alias label <<<"$entry"
    echo "host=$alias"
    echo "label=$label"
    if ! run_remote_check "$alias" "$target_version"; then
      echo "status=failed"
      status=1
    else
      echo "status=ok"
    fi
    echo
  done
  return "$status"
}

for_each_host_install() {
  local version="$1"
  local entry alias label status
  status=0
  for entry in "${fleet_hosts[@]}"; do
    IFS='|' read -r alias label <<<"$entry"
    echo "host=$alias"
    echo "label=$label"
    if ! run_remote_install "$alias" "$version"; then
      echo "status=failed"
      status=1
    else
      echo "status=ok"
    fi
    echo
  done
  return "$status"
}

case "$mode" in
  check|fleet-check)
    parse_check_args "$@"
    for_each_host_check "$check_target_version"
    ;;
  install-remotes)
    version="${1:-}"
    if [[ -z "$version" ]]; then
      echo "install-remotes requires VERSION." >&2
      usage >&2
      exit 2
    fi
    for_each_host_install "$version"
    ;;
  post-fedora-install)
    version="${1:-}"
    if [[ -z "$version" ]]; then
      version="$(local_cli_version)"
    fi
    if [[ -z "$version" || "$version" == "missing" ]]; then
      echo "Could not resolve Fedora Codex CLI version." >&2
      exit 1
    fi
    echo "fleet_target_version=$version"
    for_each_host_install "$version"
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
