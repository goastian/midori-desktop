from difflib import unified_diff
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/recalculate-patches.py"


class PatchMaintenanceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.project = Path(temporary.name)
        self.engine = self.project / "engine"
        self.engine.mkdir()
        self.source = self.project / "src"
        self.source.mkdir()
        self.script = self.project / "scripts" / SCRIPT.name
        self.script.parent.mkdir()
        shutil.copy2(SCRIPT, self.script)
        self.git("init", "-q")
        self.git("config", "user.name", "Patch Test")
        self.git("config", "user.email", "test@example.invalid")

    def git(self, *args):
        result = subprocess.run(["git", *args], cwd=self.engine, check=True, capture_output=True)
        return result.stdout

    def commit_base(self, **files):
        for name, content in files.items():
            (self.engine / name).write_text(content)
        self.git("add", ".")
        self.git("commit", "-qm", "Gecko base")

    def run_tool(self, *args):
        return subprocess.run([sys.executable, str(self.script), *args], capture_output=True, text=True)

    def write_patch(self, name, target, old, new):
        content = unified_diff(old.splitlines(keepends=True), new.splitlines(keepends=True),
                               f"a/{target}", f"b/{target}")
        path = self.source / name
        path.write_text("".join(content))
        return path

    def test_recalculation_preserves_shared_patches_and_exports_multi_file_deletion(self):
        self.commit_base(shared="one\ntwo\n", updated="old\n", deleted="remove\n")
        first = self.write_patch("01.patch", "shared", "one\ntwo\n", "ONE\ntwo\n")
        second = self.write_patch("02.patch", "shared", "ONE\ntwo\n", "ONE\nTWO\n")
        originals = [path.read_bytes() for path in (first, second)]
        multi = self.write_patch("03.patch", "updated", "old\n", "previous change\n")
        multi.write_text(multi.read_text() + "--- a/deleted\n+++ /dev/null\n@@ -1 +0,0 @@\n-remove\n")
        (self.engine / "shared").write_text("ONE\nTWO\nlocal edit\n")
        (self.engine / "updated").write_text("current change\n")
        (self.engine / "deleted").unlink()

        result = self.run_tool()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([path.read_bytes() for path in (first, second)], originals)
        self.assertIn(b"+current change\n", multi.read_bytes())
        self.assertIn(b"+++ /dev/null\n", multi.read_bytes())
        self.assertEqual((self.engine / "shared").read_text(), "ONE\nTWO\nlocal edit\n")

    def test_verification_detects_duplicate_patch_in_an_already_patched_engine(self):
        self.commit_base(target="old\n")
        self.write_patch("01.patch", "target", "old\n", "new\n")
        self.write_patch("02.patch", "target", "old\n", "new\n")
        (self.engine / "target").write_text("new\n")
        index = (self.engine / ".git/index").read_bytes()

        result = self.run_tool("--verify")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("src/02.patch does not apply", result.stderr)
        self.assertEqual((self.engine / ".git/index").read_bytes(), index)
        self.assertEqual((self.engine / "target").read_text(), "new\n")

    def test_failed_verification_leaves_other_patch_inputs_intact(self):
        self.commit_base(first="base\n", second="upstream changed\n")
        first = self.write_patch("01.patch", "first", "base\n", "old change\n")
        self.write_patch("02.patch", "second", "stale upstream\n", "second change\n")
        original = first.read_bytes()
        (self.engine / "first").write_text("new change\n")

        result = self.run_tool()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("src/02.patch does not apply", result.stderr)
        self.assertEqual(first.read_bytes(), original)

    def test_import_rejects_a_rapid_release_engine_on_esr(self):
        prepare_import = runpy.run_path(str(SCRIPT.with_name('prepare-import.py')))
        version_config = {'product': 'firefox-esr', 'version': '153.9.0esr'}
        version = self.engine / 'browser/config/version_display.txt'
        version.parent.mkdir(parents=True)
        version.write_text('162.0\n')

        with self.assertRaisesRegex(RuntimeError, 'Expected Firefox 153.9.0esr, found 162.0'):
            prepare_import['verify_esr_engine'](self.project, version_config)

        version.write_text('153.9.0esr\n')
        prepare_import['verify_esr_engine'](self.project, version_config)

    def test_esr_update_url_is_isolated_and_idempotent(self):
        prepare_import = runpy.run_path(str(SCRIPT.with_name('prepare-import.py')))
        application = self.engine / 'build/application.ini.in'
        application.parent.mkdir()
        url = 'URL=https://@MOZ_APPUPDATE_HOST@/updates/browser/%BUILD_TARGET%/%CHANNEL%/update.xml\n'
        application.write_text(url)

        for _ in range(2):
            prepare_import['configure_esr_update_url'](self.project)

        self.assertEqual(application.read_text(), url.replace('/updates/', '/enterprise/updates/'))
