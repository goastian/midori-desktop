import importlib.util
from pathlib import Path
import unittest
from urllib.error import HTTPError


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/check-addon-releases.py'
spec = importlib.util.spec_from_file_location('addon_releases', SCRIPT)
addons = importlib.util.module_from_spec(spec)
spec.loader.exec_module(addons)


class AddonReleaseTests(unittest.TestCase):
    def setUp(self):
        self.config = {'addons': {'vpn': {'platform': 'github', 'repo': 'goastian/vpn',
                                        'version': 'v2.0.0', 'fileGlob': 'vpn-2.0.0.zip'}}}
        self.asset = {'name': 'vpn-2.0.0.zip', 'state': 'uploaded', 'size': 100,
                      'browser_download_url': 'https://github.com/goastian/vpn/releases/download/v2.0.0/vpn-2.0.0.zip'}

    def test_pinned_release_and_asset_are_verified(self):
        urls = []

        def fetch(url):
            urls.append(url)
            return {'assets': [self.asset]}

        self.assertEqual(addons.check_releases(self.config, fetch),
                         [{'addon': 'vpn', 'version': 'v2.0.0', 'asset': 'vpn-2.0.0.zip'}])
        self.assertEqual(urls, ['https://api.github.com/repos/goastian/vpn/releases/tags/v2.0.0'])

    def test_unpublished_release_identifies_the_addon_and_version(self):
        def fetch(url):
            raise HTTPError(url, 404, 'Not Found', None, None)

        with self.assertRaisesRegex(RuntimeError, r'vpn.*v2.0.0.*404'):
            addons.check_releases(self.config, fetch)

    def test_missing_or_ambiguous_asset_is_rejected(self):
        for values in ([], [{**self.asset, 'name': 'vpn-1.0.0.zip'}], [self.asset, self.asset]):
            with self.subTest(assets=values), self.assertRaises(RuntimeError):
                addons.check_releases(self.config, lambda url: {'assets': values})

    def test_unfinished_assets_and_draft_releases_are_rejected(self):
        for release in ({'assets': [{**self.asset, 'state': 'new'}]},
                        {'assets': [{**self.asset, 'size': 0}]},
                        {'draft': True, 'assets': [self.asset]}):
            with self.subTest(release=release), self.assertRaises(RuntimeError):
                addons.check_releases(self.config, lambda url: release)
