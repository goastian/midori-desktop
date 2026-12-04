#!/bin/sh

set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
umask 022

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

self_status=false
resource=cpu
if [ "$#" -eq 1 ] && { [ "$1" = enable-current ] || [ "$1" = enable-memory-current ]; }; then
  [ "$(id -u)" = 0 ] || fail 'Administrator authentication is required.'
  action=${1%-current}
  account_uid=${PKEXEC_UID:-}
elif [ "$#" -eq 1 ] && { [ "$1" = status-current ] || [ "$1" = status-memory-current ]; }; then
  action=${1%-current}
  account_uid=$(id -u)
  self_status=true
elif [ "$#" -eq 2 ]; then
  action=$1
  account_uid=$2
else
  printf 'Usage: %s <enable|disable|status|enable-memory|disable-memory|status-memory> <numeric-user-id> | status-current | enable-current | status-memory-current | enable-memory-current\n' "$0" >&2
  exit 2
fi
case "$action" in *-memory) resource=memory; action=${action%-memory} ;; esac
case "$action" in enable|disable|status) ;; *) exit 2 ;; esac
case "$account_uid" in ''|0|0*|*[!0-9]*) exit 2 ;; esac
[ "${#account_uid}" -le 10 ] && [ "$account_uid" -le 4294967294 ] || exit 2
getent passwd "$account_uid" >/dev/null || fail "Unknown user ID: $account_uid"

unit="user@$account_uid.service"
directory="/etc/systemd/system/$unit.d"
configuration="$directory/50-midori-$resource-availability.conf"
memory_default_cpu=true
if [ "$resource" = memory ] && [ -d /run/systemd/system ]; then
  memory_cpu_weight=$(systemctl --system --no-ask-password show "$unit" -p CPUWeight --value) ||
    fail 'Could not inspect the existing CPU controller policy.'
  case "$memory_cpu_weight" in
    ''|'[not set]'|18446744073709551615|100) ;;
    *) memory_default_cpu=false ;;
  esac
fi

temporary=
trap '[ -z "$temporary" ] || rm -f -- "$temporary"' EXIT
trap 'exit 1' HUP INT TERM

check_directory() {
  [ ! -L "$1" ] && [ -d "$1" ] || fail "Unsafe configuration directory: $1"
  [ "$(stat -c %u "$1")" = 0 ] || fail "Configuration directory is not owned by root: $1"
  permissions=$(stat -c %a "$1")
  [ "$((0$permissions & 022))" -eq 0 ] || fail "Configuration directory is writable by other users: $1"
}

expected_configuration() {
  if [ "$resource" = memory ]; then
    if [ "$memory_default_cpu" = true ]; then
      printf '[Service]\nCPUWeight=100\nMemoryAccounting=yes\n'
    else
      printf '[Service]\nMemoryAccounting=yes\n'
    fi
  else
    printf '[Service]\nCPUWeight=100\n'
  fi
}

configuration_safe() {
  [ ! -L "$configuration" ] && [ -f "$configuration" ] &&
    [ "$(stat -c %u:%a:%h "$configuration")" = 0:644:1 ]
}

configuration_matches() {
  configuration_safe || return 1
  if [ "$resource" = memory ] &&
      printf '[Service]\nCPUWeight=100\nMemoryAccounting=yes\n' | cmp -s - "$configuration"; then
    return 0
  fi
  expected_configuration | cmp -s - "$configuration"
}

legacy_configuration_matches() {
  [ "$resource" = memory ] && configuration_safe && {
    printf '[Service]\nMemoryAccounting=yes\n' | cmp -s - "$configuration" ||
      printf '[Service]\nCPUAccounting=yes\nMemoryAccounting=yes\n' | cmp -s - "$configuration"
  }
}

check_directory /etc
check_directory /etc/systemd
check_directory /etc/systemd/system
if [ -e "$directory" ] || [ -L "$directory" ]; then
  check_directory "$directory"
fi
if [ -e "$configuration" ] || [ -L "$configuration" ]; then
  configuration_matches || legacy_configuration_matches || fail "Existing configuration differs; left untouched: $configuration"
fi

if [ "$action" != status ]; then
  [ "$(id -u)" = 0 ] || fail 'Run enable or disable as administrator.'
  if [ "$action" = enable ] && ! configuration_matches; then
    [ -d /run/systemd/system ] || fail 'Enable requires a running systemd system manager.'
    if [ "$resource" = cpu ]; then
      weight=$(systemctl --system --no-ask-password show "$unit" -p CPUWeight --value) ||
        fail 'Could not inspect the existing CPU policy.'
      case "$weight" in
        ''|'[not set]'|18446744073709551615|100) ;;
        *) fail "Existing CPUWeight=$weight would be replaced; configuration left untouched." ;;
      esac
    else
      systemctl --system --no-ask-password show "$unit" -p MemoryAccounting --value >/dev/null ||
        fail 'Could not inspect memory accounting availability.'
    fi
    install -d -m 0755 "$directory"
    temporary=$(mktemp "$directory/.midori-$resource-availability.XXXXXXXX")
    expected_configuration > "$temporary"
    chmod 0644 "$temporary"
    if [ -f "$configuration" ]; then
      legacy_configuration_matches || fail "Configuration changed during preparation: $configuration"
      mv -T -- "$temporary" "$configuration"
    else
      ln -- "$temporary" "$configuration"
      rm -f -- "$temporary"
    fi
    temporary=
  elif [ "$action" = disable ] && [ -f "$configuration" ]; then
    rm -- "$configuration"
  fi
  if [ -d /run/systemd/system ]; then
    systemctl --system --no-ask-password daemon-reload ||
      fail 'Configuration changed, but systemd reload failed. Reload it before starting a new session.'
  fi
fi

if [ -f "$configuration" ]; then
  printf 'Configured for user %s: %s\n' "$account_uid" "$configuration"
else
  printf 'Midori %s preparation is not configured for user %s.\n' "$resource" "$account_uid"
fi
printf 'No running session was restarted. Changes apply when the user manager next starts.\n'
printf 'Existing administrator limits remain in effect. This configuration does not set CPU or memory limits.\n'
if [ "$self_status" = true ] && ! configuration_matches; then
  exit 3
fi
