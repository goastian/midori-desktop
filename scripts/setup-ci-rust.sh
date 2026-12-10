#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

set -euo pipefail

toolchain="$(cat .rust-toolchain)"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error https://sh.rustup.rs |
    sh -s -- -y --default-toolchain none
  export PATH="$cargo_home/bin:$PATH"
fi

rustup toolchain install "$toolchain" --profile minimal --no-self-update
if (( $# )); then
  rustup target add --toolchain "$toolchain" "$@"
fi

rustc_bin="$(rustup which --toolchain "$toolchain" rustc)"
"$rustc_bin" --version --verbose
printf '%s\n' "$(dirname "$(command -v rustup)")" "$(dirname "$rustc_bin")" >> "$GITHUB_PATH"
printf 'RUSTUP_TOOLCHAIN=%s\n' "$toolchain" >> "$GITHUB_ENV"
