/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { baseline: { type: "string" } },
});
if (!values.baseline) {
  throw new Error("Use --baseline <commit> to select the previous interface");
}

const source = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = args =>
  execFileSync("git", args, { cwd: source, encoding: "utf8" }).trimEnd();
const repository = git(["rev-parse", "--show-toplevel"]);
const commit = git([
  "rev-parse",
  "--verify",
  "--end-of-options",
  values.baseline + "^{commit}",
]);
const previousFile = filename =>
  execFileSync(
    "git",
    [
      "show",
      `${commit}:${relative(repository, resolve(source, filename)).split(sep).join("/")}`,
    ],
    {
      cwd: source,
    }
  );
const root = await mkdtemp(join(tmpdir(), "midori-bookmarks-ui-"));

async function exportView(presentation, read) {
  const directory = join(root, presentation);
  await mkdir(directory);
  const manifest = (await read("jar.mn")).toString("utf8");
  const entries = manifest.matchAll(
    /^\s+content\/browser\/bookmarks\/[^\s]+\s+\(([^)]+)\)/gm
  );
  for (const [, file] of entries) {
    let content = await read(file);
    if (/\.(?:css|html|js|mjs)$/.test(file)) {
      content = content
        .toString("utf8")
        .replaceAll(
          "chrome://browser/content/bookmarks/",
          `resource://midori-bookmarks-${presentation}/`
        );
      if (file.endsWith(".html")) {
        const tokens = "chrome://browser/skin/midori/design-tokens.css";
        if (content.includes(tokens)) {
          content = content.replaceAll(
            tokens,
            `resource://midori-bookmarks-${presentation}/design-tokens.css`
          );
          await writeFile(
            join(directory, "design-tokens.css"),
            await read("../../themes/shared/midori/design-tokens.css")
          );
        }
        content = content.replace(
          "style-src chrome:;",
          "style-src chrome: resource:;"
        );
      }
    }
    const target = join(directory, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return directory;
}

const baseline = await exportView("baseline", previousFile);
const current = await exportView("current", file =>
  readFile(join(source, file))
);
process.stdout.write(
  JSON.stringify({ commit, baseline, current }, null, 2) + "\n"
);
