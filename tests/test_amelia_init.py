from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class AmeliaInitTests(unittest.TestCase):
    def test_quiet_initialization_patch_is_repeatable_and_preserves_a_full_snapshot(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            script = root / 'scripts/patch-amelia.sh'
            script.parent.mkdir()
            shutil.copy2(ROOT / 'scripts/patch-amelia.sh', script)
            init = root / 'node_modules/@goastian/amelia/dist/commands/init.js'
            init.parent.mkdir(parents=True)
            init.write_text("const lightweightInit = false;\nmodule.exports = lightweightInit\n"
                            "? ['commit', '--allow-empty', '-m', 'Firefox']\n"
                            ": ['commit', '-m', 'Firefox'];\n")
            subprocess.run(['bash', str(script)], check=True, capture_output=True)
            patched = init.read_text()
            subprocess.run(['bash', str(script)], check=True, capture_output=True)
            self.assertEqual(init.read_text(), patched)
            args = subprocess.check_output(['node', '-e',
                'process.stdout.write(JSON.stringify(require(process.argv[1])))', str(init)], text=True)
            import json
            commit = json.loads(args)
            repository = root / 'engine'
            repository.mkdir()
            for command in (['init', '--quiet'], ['config', 'user.name', 'CI Test'],
                            ['config', 'user.email', 'ci@example.invalid']):
                subprocess.run(['git', '-C', str(repository), *command], check=True, capture_output=True)
            (repository / 'source.txt').write_text('complete source snapshot')
            subprocess.run(['git', '-C', str(repository), 'add', '.'], check=True)
            result = subprocess.run(['git', '-C', str(repository), *commit], check=True,
                                    capture_output=True, text=True)
            self.assertEqual(result.stdout, '')
            restored = subprocess.check_output(['git', '-C', str(repository), 'show', 'HEAD:source.txt'], text=True)
            self.assertEqual(restored, 'complete source snapshot')
