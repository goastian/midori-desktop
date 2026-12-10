#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import xml.etree.ElementTree as ET


TARGETS = {
    'linux-x86_64': ['Linux_x86_64-gcc3'],
    'linux-aarch64': ['Linux_aarch64-gcc3'],
    'macos-x86_64': ['Darwin_x86_64-gcc3-u-i386-x86_64', 'Darwin_x86-gcc3-u-i386-x86_64',
                     'Darwin_x86-gcc3', 'Darwin_x86_64-gcc3'],
    'macos-aarch64': ['Darwin_aarch64-gcc3'],
    'windows-x86_64': ['WINNT_x86_64-msvc', 'WINNT_x86_64-msvc-x64'],
    'windows-aarch64': ['WINNT_aarch64-msvc-aarch64'],
}


def prepare_deployment(artifacts, output, version, channel, hostname,
                       validate_only=False, manifests_only=False, *, enterprise_version=None):
    if channel not in ('release', 'dawn'):
        raise ValueError(f'Unsupported update channel: {channel}')
    if not re.fullmatch(r'[0-9][0-9A-Za-z.\-]*', version):
        raise ValueError(f'Invalid display version: {version}')
    if not re.fullmatch(r'[A-Za-z0-9.\-]+(?::[0-9]+)?', hostname):
        raise ValueError(f'Invalid update hostname: {hostname}')

    namespace = Path('enterprise') if enterprise_version else Path()
    releases = []
    for artifact, targets in TARGETS.items():
        directory = artifacts / artifact
        archives = list(directory.rglob('*.mar'))
        if len(archives) != 1:
            raise ValueError(f'{artifact}: expected exactly one MAR, found {len(archives)}')
        archive = archives[0]
        size = archive.stat().st_size
        if size < 1000:
            raise ValueError(f'{artifact}: MAR is empty or truncated')
        with archive.open('rb') as contents:
            digest = hashlib.file_digest(contents, 'sha512').hexdigest()
        manifest = directory / 'update/browser' / targets[0] / channel / 'update.xml'
        update = ET.parse(manifest).getroot().find('update')
        if update is None:
            raise ValueError(f'{artifact}: update metadata is missing')
        if update.get('appVersion') != version or update.get('displayVersion') != version:
            raise ValueError(f'{artifact}: update version does not match {version}')
        if not re.fullmatch(r'[0-9]{14}', update.get('buildID', '')) or not update.get('platformVersion'):
            raise ValueError(f'{artifact}: compiled build ID or Gecko version is missing')
        if enterprise_version and update.get('platformVersion') != f'{enterprise_version}esr':
            raise ValueError(f'{artifact}: Gecko version does not match Enterprise ESR {enterprise_version}')
        patches = update.findall('patch')
        if len(patches) != 1:
            raise ValueError(f'{artifact}: expected exactly one complete update patch')
        patch = patches[0]
        if (patch.get('type') != 'complete' or patch.get('hashFunction') != 'sha512'
                or patch.get('hashValue') != digest or patch.get('size') != str(size)):
            raise ValueError(f'{artifact}: MAR does not match the packaged update metadata')
        platform, arch = artifact.split('-', 1)
        archive_path = namespace / channel / platform / arch / archive.name
        attributes = dict(update.attrib)
        if enterprise_version:
            attributes['platformVersion'] = enterprise_version
        releases.append((archive, archive_path, targets, attributes, {
            **patch.attrib, 'URL': f'https://{hostname}/{archive_path.as_posix()}',
        }))

    if not validate_only:
        for archive, archive_path, targets, attributes, patch in releases:
            if not manifests_only:
                destination = output / archive_path
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(archive, destination)
            for target in targets:
                root = ET.Element('updates')
                update = ET.SubElement(root, 'update', attributes)
                ET.SubElement(update, 'patch', patch)
                ET.indent(root)
                destination = output / namespace / 'updates/browser' / target / channel / 'update.xml'
                destination.parent.mkdir(parents=True, exist_ok=True)
                ET.ElementTree(root).write(destination, encoding='utf-8', xml_declaration=True)
    return {'version': version, 'channel': channel, 'platforms': list(TARGETS)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--artifacts', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=Path('deploy-staging'))
    parser.add_argument('--version', required=True)
    parser.add_argument('--channel', choices=('release', 'dawn'), required=True)
    host = parser.add_mutually_exclusive_group(required=True)
    host.add_argument('--hostname')
    host.add_argument('--config', type=Path)
    parser.add_argument('--validate-only', action='store_true')
    parser.add_argument('--manifests-only', action='store_true')
    args = parser.parse_args()
    hostname = args.hostname
    enterprise_version = None
    if args.config:
        config = json.loads(args.config.read_text(encoding='utf-8'))
        hostname = config['updateHostname']
        if config['version']['product'] == 'firefox-esr':
            source_version = config['version']['version']
            if not re.fullmatch(r'\d+(?:\.\d+)+esr', source_version):
                parser.error('Enterprise deployment requires a pinned Firefox ESR source version.')
            enterprise_version = source_version.removesuffix('esr')
    print(json.dumps(prepare_deployment(args.artifacts, args.output, args.version, args.channel,
                                       hostname, args.validate_only, args.manifests_only,
                                       enterprise_version=enterprise_version), indent=2))


if __name__ == '__main__':
    main()
