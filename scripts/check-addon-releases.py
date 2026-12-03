#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import argparse
import fnmatch
import json
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen


def release_metadata(url):
    request = Request(url, headers={'User-Agent': 'Midori-CI', 'Accept': 'application/vnd.github+json'})
    with urlopen(request, timeout=20) as response:
        return json.load(response)


def check_releases(config, fetch=release_metadata):
    verified = []
    for name, addon in config.get('addons', {}).items():
        if addon.get('platform') != 'github':
            continue
        repository, version, pattern = addon['repo'], addon['version'], addon['fileGlob']
        url = f'https://api.github.com/repos/{repository}/releases/tags/{quote(version, safe="")}'
        try:
            release = fetch(url)
        except HTTPError as error:
            raise RuntimeError(f'{name}: {repository} release {version} is unavailable (HTTP {error.code})') from error
        if release.get('draft'):
            raise RuntimeError(f'{name}: release {version} is still a draft')
        matches = [asset for asset in release.get('assets', [])
                   if fnmatch.fnmatchcase(asset['name'], pattern)]
        if len(matches) != 1:
            raise RuntimeError(f'{name}: release {version} must have exactly one asset matching {pattern}; found {len(matches)}')
        asset = matches[0]
        if asset.get('state') != 'uploaded' or asset.get('size', 0) <= 0 or not asset.get('browser_download_url'):
            raise RuntimeError(f'{name}: release asset {asset["name"]} is not ready for download')
        verified.append({'addon': name, 'version': version, 'asset': asset['name']})
    return verified


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, default=Path('amelia.json'))
    args = parser.parse_args()
    try:
        print(json.dumps(check_releases(json.loads(args.config.read_text())), indent=2))
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        print(f'[addon-releases] ERROR: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
