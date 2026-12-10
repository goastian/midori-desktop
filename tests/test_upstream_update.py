import contextlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
import check_rc_response as rc
import prepare_l10n
import update_ff as updater


@contextlib.contextmanager
def workspace():
    previous = Path.cwd()
    with tempfile.TemporaryDirectory() as directory:
        os.chdir(directory)
        try:
            yield Path(directory)
        finally:
            os.chdir(previous)


class LocalizationUpdateTests(unittest.TestCase):
    def test_esr_uses_the_source_localization_revision(self):
        with workspace():
            Path('amelia.json').write_text(json.dumps({'version': {'product': 'firefox-esr'}}))
            rapid = Path(prepare_l10n.L10N_COMMIT_FILE)
            rapid.parent.mkdir(parents=True)
            rapid.write_text('a' * 40)
            changesets = Path(prepare_l10n.BROWSER_LOCALES_DIR) / 'l10n-changesets.json'
            changesets.parent.mkdir(parents=True)
            changesets.write_text(json.dumps({'es-ES': {'revision': 'b' * 40}}))
            self.assertEqual(prepare_l10n.get_l10n_commit(), 'b' * 40)

    def test_localization_cli_needs_only_standard_library(self):
        with workspace() as directory:
            git = directory / 'git'
            git.write_text('#!/bin/sh\nprintf "%s\\trefs/heads/main\\n" ' + 'a' * 40 + '\n')
            git.chmod(0o755)
            result = subprocess.run(
                [sys.executable, '-S', str(SCRIPTS / 'update_ff.py'), '--just-l10n'],
                env=dict(os.environ, PATH=str(directory)), capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(Path('build/firefox-cache/l10n-last-commit-hash').read_text(), 'a' * 40)

    def test_invalid_remote_response_preserves_the_existing_commit(self):
        with workspace():
            destination = Path('build/firefox-cache/l10n-last-commit-hash')
            destination.parent.mkdir(parents=True)
            destination.write_text('b' * 40)
            for response in ('', 'not-a-hash\trefs/heads/main\n', 'a' * 40 + '\trefs/heads/other\n'):
                with self.subTest(response=response), patch.object(updater.subprocess, 'run') as run:
                    run.return_value.stdout = response
                    with self.assertRaises(RuntimeError):
                        updater.update_l10n_last_commit_hash()
                    self.assertEqual(destination.read_text(), 'b' * 40)

    def test_failed_remote_lookup_is_not_reported_as_success(self):
        with workspace(), patch.object(sys, 'argv', ['update_ff.py', '--just-l10n']), \
                patch.object(updater.subprocess, 'run', side_effect=subprocess.CalledProcessError(1, ['git'])):
            self.assertEqual(updater.main(), 1)
            self.assertFalse(Path('build/firefox-cache/l10n-last-commit-hash').exists())

    def test_upstream_command_failure_stops_before_localization(self):
        with workspace(), patch.object(sys, 'argv', ['update_ff.py']), \
                patch.object(updater, 'get_latest_firefox_version', return_value='162.0'), \
                patch.object(updater.subprocess, 'run', side_effect=subprocess.CalledProcessError(1, ['npm'])), \
                patch.object(updater, 'update_l10n_last_commit_hash') as localizations:
            Path('amelia.json').write_text(json.dumps({'version': {'version': '161.0'}}))
            self.assertEqual(updater.main(), 1)
            localizations.assert_not_called()

    def test_current_release_is_a_successful_no_op(self):
        with workspace(), patch.object(sys, 'argv', ['update_ff.py']), \
                patch.object(updater, 'get_latest_firefox_version', return_value='161.0'), \
                patch.object(updater.subprocess, 'run') as run, \
                patch.object(updater, 'update_l10n_last_commit_hash') as localizations:
            Path('amelia.json').write_text(json.dumps({'version': {'version': '161.0'}}))
            Path('README.md').write_text('Firefox `161.0`')
            self.assertEqual(updater.main(), 0)
            run.assert_not_called()
            localizations.assert_called_once()

    def test_newer_engine_is_not_downgraded(self):
        with patch.object(updater, 'get_latest_firefox_version', return_value='161.0'), \
                patch.object(updater.subprocess, 'run') as run:
            updater.update_ff(last_version='162.0')
            run.assert_not_called()

    def test_invalid_release_metadata_is_rejected(self):
        with patch.object(updater, 'urlopen') as open_url:
            open_url.return_value.__enter__.return_value.read.return_value = b'{"LATEST_FIREFOX_VERSION":"invalid"}'
            with self.assertRaises(RuntimeError):
                updater.get_latest_firefox_version()

    def test_esr_updates_follow_esr_metadata(self):
        with patch.object(updater, 'urlopen') as open_url, \
                patch.object(updater.subprocess, 'run') as run:
            open_url.return_value.__enter__.return_value.read.return_value = (
                b'{"LATEST_FIREFOX_VERSION":"162.0","FIREFOX_ESR":"153.9.0esr"}'
            )
            updater.update_ff(last_version='153.9.0esr', product='firefox-esr')
            run.assert_not_called()
            updater.update_ff(last_version='153.8.0esr', product='firefox-esr')
            run.assert_called_once_with(['npm', 'run', 'update-ff:raw'], check=True)


class ReleaseCandidateTests(unittest.TestCase):
    def test_latest_release_and_build_are_selected_without_api_order_assumptions(self):
        tags = ['FIREFOX_160_0_BUILD9', 'FIREFOX_161_0_BUILD1', 'FIREFOX_161_0_BUILD3',
                'FIREFOX_161_0b2_BUILD1', 'FIREFOX_161_0esr_BUILD1', 'FIREFOX_999_0_ANDROID_BUILD1']
        with patch.object(rc, 'get_repo_data', return_value={'tags': [{'tag': tag} for tag in tags]}):
            self.assertEqual(rc.get_rc_release(), ('161.0', 3))
            self.assertEqual(rc.get_rc_response(), '161.0')

    def test_empty_release_tags_fail(self):
        with patch.object(rc, 'get_repo_data', return_value={'tags': []}):
            with self.assertRaises(RuntimeError):
                rc.get_rc_release()

    def test_candidate_comparison_tracks_rebuilds_and_rejects_downgrades(self):
        self.assertTrue(rc.rc_should_be_updated('161.0', '160.0', 1, 9))
        self.assertTrue(rc.rc_should_be_updated('161.0', '161.0', 2, 1))
        self.assertFalse(rc.rc_should_be_updated('161.0', '161.0', 2, 2))
        self.assertFalse(rc.rc_should_be_updated('160.0', '161.0', 9, 1))

    def test_network_failure_is_fatal(self):
        with patch.object(rc.requests, 'get', side_effect=rc.requests.ConnectionError('offline')):
            with self.assertRaises(RuntimeError):
                rc.get_repo_data()

    def test_rc_download_failure_is_propagated(self):
        with workspace(), patch.object(rc, 'get_rc_release', return_value=('161.0', 2)), \
                patch.object(updater.subprocess, 'run', side_effect=subprocess.CalledProcessError(1, ['npm'])):
            Path('amelia.json').write_text(json.dumps({'version': {'candidate': '160.0'}}))
            with self.assertRaises(subprocess.CalledProcessError):
                updater.update_rc('160.0', 1)
            self.assertEqual(json.loads(Path('amelia.json').read_text())['version']['candidateBuild'], 2)
