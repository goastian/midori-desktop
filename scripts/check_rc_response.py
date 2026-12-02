# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import json
import os
import sys
import re
import requests
from typing import Optional

METADATA_FILENAME = "amelia.json"
TAGS_API_URL = "https://hg.mozilla.org/releases/mozilla-release/json-tags"


def get_current_version() -> Optional[str]:
  """Retrieve the current version from the metadata file."""
  try:
    with open(METADATA_FILENAME) as f:
      metadata = json.load(f)
      return metadata["version"]["candidate"]
  except (FileNotFoundError, json.JSONDecodeError) as e:
    print(f"Error reading current version: {e}")
    return None


def get_repo_data() -> dict:
  """Retrieve the repository data from the API."""
  try:
    print(f"Retrieving repository data from {TAGS_API_URL}")
    response = requests.get(TAGS_API_URL, timeout=30)
    response.raise_for_status()  # Raise an error for bad responses
    return response.json()
  except requests.RequestException as e:
    raise RuntimeError(f"Error retrieving repository data: {e}") from e


def get_rc_release() -> tuple[str, int]:
  releases = []
  for value in get_repo_data()["tags"]:
    match = re.fullmatch(r"FIREFOX_(\d+(?:_\d+)+)_BUILD(\d+)", value["tag"])
    if match:
      version = match[1].replace("_", ".")
      releases.append((version, int(match[2])))
  if not releases:
    raise RuntimeError("No Firefox release candidate tags were returned.")
  return max(releases, key=lambda release: (
      tuple(int(part) for part in release[0].split(".")), release[1]))


def get_rc_response() -> str:
  return get_rc_release()[0]


def get_pings() -> str:
  """Build a string of Discord user IDs for mentions."""
  ping_ids = os.getenv("DISCORD_PING_IDS", "")
  return " ".join(f"<@{ping.strip()}>" for ping in ping_ids.split(",")
                  if ping.strip())


def send_webhook(rc: str) -> None:
  """Send a message to the Discord webhook."""
  text = f"||{get_pings()}|| New Firefox RC version is available: **{rc}**"
  webhook_url = os.getenv("DISCORD_WEBHOOK_URL")

  if webhook_url:
    message = {
        "content": text,
        "username": "Firefox RC Checker",
    }
    try:
      response = requests.post(webhook_url, json=message, timeout=30)
      response.raise_for_status()  # Raise an error for bad responses
    except requests.RequestException as e:
      print(f"Error sending webhook: {e}")
  else:
    print("Webhook URL not set.")


def rc_should_be_updated(rc_response: str, current_version: str,
                         rc_build: int = 0, current_build: int = 0) -> bool:
  if not rc_response:
    return False
  candidate = tuple(int(part) for part in rc_response.split("."))
  current = tuple(int(part) for part in current_version.split("."))
  return candidate > current or (candidate == current and rc_build > current_build)


def main() -> int:
  current_version = get_current_version()
  rc_response = get_rc_response()

  if rc_should_be_updated(rc_response, current_version):
    send_webhook(rc_response)
    return 0

  print(f"Current version: {current_version}, RC version: {rc_response}")
  return 0


if __name__ == "__main__":
  sys.exit(main())
