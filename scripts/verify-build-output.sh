#!/usr/bin/env bash

set -euo pipefail

platform="${1:?missing platform}"
arch="${2:?missing architecture}"
binary_name="$(node -p "require('./amelia.json').binaryName")"

case "$platform" in
  linux)
    candidates=(engine/obj-*/dist/bin/"$binary_name")
    ;;
  macos)
    candidates=(engine/obj-*/dist/*.app/Contents/MacOS/"$binary_name")
    ;;
  windows)
    candidates=(engine/obj-*/dist/bin/"$binary_name.exe")
    ;;
  *)
    echo "Unsupported platform: $platform" >&2
    exit 2
    ;;
esac

binary_path=""
for candidate in "${candidates[@]}"; do
  if [[ -f "$candidate" ]]; then
    binary_path="$candidate"
    break
  fi
done

if [[ -z "$binary_path" ]]; then
  echo "No $binary_name output found for $platform/$arch" >&2
  exit 1
fi

if [[ "${3:-}" == --path ]]; then
  printf '%s\n' "$binary_path"
else
  echo "Verified $platform/$arch output: $binary_path"
fi
