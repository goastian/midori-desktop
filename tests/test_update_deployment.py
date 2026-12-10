import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
import xml.etree.ElementTree as ET


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/prepare-update-deployment.py'
spec = importlib.util.spec_from_file_location('update_deployment', SCRIPT)
deployment = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deployment)


class UpdateDeploymentTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.artifacts = self.root / 'artifacts'
        self.output = self.root / 'output'
        self.manifests = {}
        for index, (artifact, targets) in enumerate(deployment.TARGETS.items()):
            directory = self.artifacts / artifact
            directory.mkdir(parents=True)
            data = (artifact.encode() + b'\n') * 100
            archive = directory / 'complete.mar'
            archive.write_bytes(data)
            manifest = directory / 'update/browser' / targets[0] / 'release/update.xml'
            manifest.parent.mkdir(parents=True)
            root = ET.Element('updates')
            update = ET.SubElement(root, 'update', {
                'type': 'minor', 'displayVersion': '11.9.2', 'appVersion': '11.9.2',
                'platformVersion': '161.0', 'buildID': f'2026120201000{index}',
            })
            ET.SubElement(update, 'patch', {
                'type': 'complete', 'URL': 'https://old.invalid/complete.mar',
                'hashFunction': 'sha512', 'hashValue': hashlib.sha512(data).hexdigest(),
                'size': str(len(data)),
            })
            ET.ElementTree(root).write(manifest)
            self.manifests[artifact] = manifest

    def prepare(self, **options):
        return deployment.prepare_deployment(self.artifacts, self.output, '11.9.2', 'release',
                                             'update.example.invalid', **options)

    def test_architectures_keep_their_own_archive_build_id_and_gecko_version(self):
        self.prepare()
        for index, (artifact, targets) in enumerate(deployment.TARGETS.items()):
            platform, arch = artifact.split('-', 1)
            path = Path('release', platform, arch, 'complete.mar')
            data = (self.output / path).read_bytes()
            self.assertEqual(data, (self.artifacts / artifact / 'complete.mar').read_bytes())
            for target in targets:
                manifest = self.output / 'updates/browser' / target / 'release/update.xml'
                update = ET.parse(manifest).getroot().find('update')
                self.assertEqual(update.get('buildID'), f'2026120201000{index}')
                self.assertEqual(update.get('platformVersion'), '161.0')
                patch = update.find('patch')
                self.assertEqual(patch.get('URL'), f'https://update.example.invalid/{path.as_posix()}')
                self.assertEqual(patch.get('hashValue'), hashlib.sha512(data).hexdigest())

    def test_validation_and_manifest_generation_do_not_copy_archives(self):
        self.prepare(validate_only=True)
        self.assertFalse(self.output.exists())
        self.prepare(manifests_only=True)
        self.assertEqual(len(list(self.output.rglob('update.xml'))), 10)
        self.assertEqual(list(self.output.rglob('*.mar')), [])

    def test_esr_deployment_uses_an_isolated_namespace(self):
        for manifest in self.manifests.values():
            tree = ET.parse(manifest)
            tree.getroot().find('update').set('platformVersion', '153.9.0esr')
            tree.write(manifest)

        self.prepare(enterprise_version='153.9.0')

        for artifact, targets in deployment.TARGETS.items():
            platform, arch = artifact.split('-', 1)
            archive = Path('enterprise/release', platform, arch, 'complete.mar')
            self.assertTrue((self.output / archive).is_file())
            manifest = self.output / 'enterprise/updates/browser' / targets[0] / 'release/update.xml'
            update = ET.parse(manifest).find('update')
            self.assertEqual(update.get('platformVersion'), '153.9.0')
            patch = update.find('patch')
            self.assertEqual(patch.get('URL'), f'https://update.example.invalid/{archive.as_posix()}')
        self.assertFalse((self.output / 'updates').exists())

    def test_esr_deployment_rejects_desktop_artifacts(self):
        with self.assertRaisesRegex(ValueError, 'does not match Enterprise ESR'):
            self.prepare(enterprise_version='153.9.0')
        self.assertFalse(self.output.exists())

    def test_missing_architecture_rejects_the_whole_deployment(self):
        (self.artifacts / 'windows-aarch64/complete.mar').unlink()
        with self.assertRaisesRegex(ValueError, 'windows-aarch64'):
            self.prepare()
        self.assertFalse(self.output.exists())

    def test_ambiguous_archives_are_rejected(self):
        (self.artifacts / 'linux-x86_64/stale.mar').write_bytes(b'stale')
        with self.assertRaisesRegex(ValueError, 'exactly one MAR'):
            self.prepare()

    def test_corrupted_mar_is_rejected(self):
        (self.artifacts / 'macos-aarch64/complete.mar').write_bytes(b'corrupted' * 300)
        with self.assertRaisesRegex(ValueError, 'does not match'):
            self.prepare()
        self.assertFalse(self.output.exists())

    def test_stale_or_incomplete_build_metadata_is_rejected(self):
        manifest = self.manifests['linux-aarch64']
        original = manifest.read_bytes()
        for field, value in [('appVersion', '11.9.1'), ('platformVersion', ''), ('buildID', 'now')]:
            with self.subTest(field=field):
                tree = ET.ElementTree(ET.fromstring(original))
                tree.getroot().find('update').set(field, value)
                tree.write(manifest)
                with self.assertRaises(ValueError):
                    self.prepare()
                self.assertFalse(self.output.exists())
