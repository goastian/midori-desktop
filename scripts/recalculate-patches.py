# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import argparse
from collections import Counter
import os
from pathlib import Path
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory


IGNORED_TARGETS = {"shared.nsh", "ignorePrefs.json"}


def git(engine, *args, **kwargs):
    return subprocess.run(
        ["git", "--literal-pathspecs", *args], cwd=engine, capture_output=True, **kwargs
    )


def patch_targets(engine, content):
    def paths(*options):
        output = git(engine, "apply", "--numstat", "-z", *options, input=content, check=True).stdout
        return {os.fsdecode(row.split(b"\t", 2)[2]) for row in output.split(b"\0") if row}

    targets = paths()
    if b"\nrename from " in content or b"\ncopy from " in content:
        targets.update(paths("--reverse"))
    return targets


def verify_patches(engine, patches, targets):
    if not patches:
        return
    objects = git(engine, "rev-parse", "--path-format=absolute", "--git-path", "objects", check=True)
    base = git(engine, "ls-tree", "-rz", "HEAD", "--", *sorted(targets), check=True).stdout
    with TemporaryDirectory(prefix="midori-patches-") as temporary:
        directory = Path(temporary)
        (directory / "objects").mkdir()
        env = dict(
            os.environ,
            GIT_INDEX_FILE=str(directory / "index"),
            GIT_OBJECT_DIRECTORY=str(directory / "objects"),
            GIT_ALTERNATE_OBJECT_DIRECTORIES=os.fsdecode(objects.stdout.rstrip(b"\r\n")),
        )
        git(engine, "update-index", "-z", "--index-info", input=base, env=env, check=True)
        for path, content in patches.items():
            try:
                git(engine, "apply", "--cached", "--ignore-whitespace", "--whitespace=nowarn",
                    input=content, env=env, check=True)
            except subprocess.CalledProcessError as error:
                details = os.fsdecode(error.stderr).strip()
                raise RuntimeError(f"{path} does not apply to the Gecko base:\n{details}") from error


def target_diff(engine, target, tracked):
    options = ("--no-ext-diff", "--no-textconv", "--no-renames", "--binary",
               "--src-prefix=a/", "--dst-prefix=b/")
    if tracked:
        return git(engine, "diff", *options, "HEAD", "--", target, check=True).stdout
    if not os.path.lexists(engine / target):
        return b""
    result = git(engine, "diff", "--no-index", *options, "--", "/dev/null", target)
    if result.returncode != 1 or not result.stdout:
        raise RuntimeError(f"Cannot export {target}: {os.fsdecode(result.stderr).strip()}")
    return result.stdout


def recalculate(project, engine, patches, by_patch, *, force, prune_empty):
    owners = Counter(target for targets in by_patch.values() for target in targets)
    tracked = set(os.fsdecode(git(engine, "ls-tree", "-rz", "--name-only", "HEAD", "--",
                                  *sorted(owners), check=True).stdout).split("\0"))
    if not force and not git(engine, "status", "--porcelain", "--", *sorted(owners),
                             check=True).stdout:
        raise RuntimeError("Gecko has no changes on patch targets. Run npm run import first.")

    updated = patches.copy()
    for path, targets in by_patch.items():
        protected = [target for target in targets if owners[target] > 1
                     or Path(target).name in IGNORED_TARGETS
                     or ((engine / target).is_symlink()
                         and (engine / target).resolve().is_relative_to(project / "src"))]
        if protected:
            print(f"[patches] Preserving {path} (shared or managed separately: {', '.join(protected)})")
            continue
        content = patches[path]
        if b"\nrename from " in content or b"\ncopy from " in content:
            print(f"[patches] Preserving {path} (rename or copy)")
            continue
        diffs = [target_diff(engine, target, target in tracked) for target in targets]
        if all(diffs):
            candidate = b"".join(diffs)
            if candidate != content:
                updated[path] = candidate
        elif prune_empty and not any(diffs):
            del updated[path]
        else:
            print(f"[patches] Preserving {path} (missing diff for one or more targets)")
    return updated


def replace_patch(path, content):
    temporary = NamedTemporaryFile(dir=path.parent, delete=False)
    staged = Path(temporary.name)
    try:
        with temporary:
            temporary.write(content)
        staged.chmod(path.stat().st_mode)
        staged.replace(path)
    finally:
        staged.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description="Recalculate or verify the Midori Gecko patches.")
    parser.add_argument("--verify", action="store_true", help="Replay against Gecko HEAD without writing patches.")
    parser.add_argument("--force", action="store_true", help="Allow recalculation from a clean engine.")
    parser.add_argument("--prune-empty", action="store_true", help="Remove patches with no diff on any target.")
    args = parser.parse_args()
    project = Path(__file__).resolve().parent.parent
    engine = project / "engine"

    try:
        top = git(engine, "rev-parse", "--show-toplevel", check=True)
        if Path(os.fsdecode(top.stdout.rstrip(b"\r\n"))).resolve() != engine.resolve():
            raise RuntimeError("engine/ needs its own Gecko Git checkout. Run npm run download first.")
        patches = {path.relative_to(project).as_posix(): path.read_bytes()
                   for path in sorted((project / "src").rglob("*.patch"), key=Path.as_posix)
                   if not any(part.startswith(".") for part in path.relative_to(project).parts)}
        if not patches:
            raise RuntimeError("No patches found in src/.")

        by_patch = {}
        for path, content in patches.items():
            try:
                targets = sorted(patch_targets(engine, content))
            except subprocess.CalledProcessError as error:
                raise RuntimeError(f"Cannot read {path}: {os.fsdecode(error.stderr).strip()}") from error
            if not targets:
                raise RuntimeError(f"No patch targets in {path}")
            by_patch[path] = targets

        updated = patches if args.verify else recalculate(
            project, engine, patches, by_patch, force=args.force, prune_empty=args.prune_empty
        )
        verify_patches(engine, updated, {target for path in updated for target in by_patch[path]})

        for path in sorted(patches.keys() - updated.keys()):
            (project / path).unlink()
            print(f"[patches] Pruned {path}")
        for path, content in updated.items():
            if content != patches[path]:
                replace_patch(project / path, content)
                print(f"[patches] Updated {path}")
        print(f"[patches] Verified {len(updated)} patches against Gecko HEAD")
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        details = os.fsdecode(error.stderr).strip() if isinstance(error, subprocess.CalledProcessError) else error
        print(f"[patches] ERROR: {details}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
