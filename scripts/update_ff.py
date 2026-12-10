# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import os
import json
import argparse
import shutil
import subprocess
import sys
import re
from pathlib import Path
from urllib.request import urlopen


def get_latest_firefox_version(product="firefox"):
  is_esr = product == "firefox-esr"
  key = "FIREFOX_ESR" if is_esr else "LATEST_FIREFOX_VERSION"
  with urlopen("https://product-details.mozilla.org/1.0/firefox_versions.json", timeout=30) as response:
    version = json.load(response).get(key, "")
  suffix = "esr" if is_esr else ""
  if not isinstance(version, str) or not re.fullmatch(r"\d+(?:\.\d+)+" + suffix, version):
    raise RuntimeError("Invalid Firefox release version returned by Mozilla.")
  return version


def update_rc(last_version: str, last_build: int):
  from check_rc_response import get_rc_release, rc_should_be_updated

  rc_version, rc_build = get_rc_release()
  if rc_should_be_updated(rc_version, last_version, rc_build, last_build):
    print(f"New Firefox RC version is available: {rc_version}")
    print("Removing engine directory and updating amelia.json.")
    if os.path.exists("engine"):
      shutil.rmtree("engine")
    with open("amelia.json", "r") as f:
      data = json.load(f)
    with open("amelia.json", "w") as f:
      data["version"]["candidate"] = rc_version
      data["version"]["candidateBuild"] = rc_build
      json.dump(data, f, indent=2)
    print("Download the new engine by running 'npm run download'.")
    subprocess.run(["npm", "run", "download"], check=True)
  else:
    print("No new Firefox RC version available.")


def update_ff(is_rc: bool = False, last_version: str = "", last_build: int = 0,
              product: str = "firefox"):
  """Runs the npm command to sync Firefox."""
  if is_rc:
    return update_rc(last_version, last_build)
  latest = get_latest_firefox_version(product)
  latest_numbers = tuple(map(int, latest.removesuffix("esr").split('.')))
  current_numbers = tuple(map(int, last_version.removesuffix("esr").split('.')))
  if latest_numbers <= current_numbers:
    print(f"No newer Firefox release available (current: {last_version}, upstream: {latest}).")
    return
  subprocess.run(["npm", "run", "update-ff:raw"], check=True)


def get_version_from_file(filename, is_rc):
  """Retrieves the version from the specified JSON file."""
  try:
    with open(filename, "r") as f:
      data = json.load(f)
      version = data["version"]
      if is_rc and version.get("product") == "firefox-esr":
        raise RuntimeError("Use npm run update-ff to update Firefox ESR releases.")
      return (version["candidate"] if is_rc else version["version"],
              version.get("candidateBuild", 0) if is_rc else 0,
              version.get("product", "firefox"))
  except (FileNotFoundError, json.JSONDecodeError, KeyError) as e:
    raise RuntimeError(f"Error reading version from {filename}: {e}")


def update_readme(last_version, new_version, is_rc=False):
  """Updates the README.md file to reflect the new version."""
  prefix = "RC " if is_rc else "`"
  try:
    with open("README.md", "r") as f:
      data = f.read()
      updated_data = data.replace(prefix + last_version, prefix + new_version)

    with open("README.md", "w") as f:
      f.write(updated_data)
  except FileNotFoundError as e:
    raise RuntimeError(f"README.md file not found: {e}")


def update_l10n_last_commit_hash():
  L10N_REPO = "https://github.com/mozilla-l10n/firefox-l10n"
  result = subprocess.run(
      ["git", "ls-remote", "--exit-code", "--refs", L10N_REPO, "refs/heads/main"],
      check=True, capture_output=True, text=True, timeout=60)
  match = re.fullmatch(r"([0-9a-f]{40})\s+refs/heads/main\s*", result.stdout)
  if not match:
    raise RuntimeError("Unable to resolve the Firefox localization commit.")
  destination = Path("build/firefox-cache/l10n-last-commit-hash")
  destination.parent.mkdir(parents=True, exist_ok=True)
  destination.write_text(match[1])


def main():
  """Main function to update versions and README."""

  arg_parser = argparse.ArgumentParser()
  arg_parser.add_argument(
      "--rc", help="Indicates that this is a release candidate.", default=False, action="store_true")
  arg_parser.add_argument(
      "--just-l10n", help="Only update the l10n last commit hash.", default=False, action="store_true")
  args = arg_parser.parse_args()

  try:
    if not args.just_l10n:
      last_version, last_build, product = get_version_from_file("amelia.json", args.rc)
      update_ff(args.rc, last_version, last_build, product)
      new_version, _, _ = get_version_from_file("amelia.json", args.rc)
      update_readme(last_version, new_version, args.rc)
      print(
          f"Updated version from {last_version} to {new_version} in README.md.")
    print("Updating l10n last commit hash.")
    update_l10n_last_commit_hash()
  except Exception as e:
    print(f"An error occurred: {e}", file=sys.stderr)
    if isinstance(e, subprocess.CalledProcessError) and e.stderr:
      print(e.stderr.strip(), file=sys.stderr)
    return 1
  return 0


if __name__ == "__main__":
  sys.exit(main())
