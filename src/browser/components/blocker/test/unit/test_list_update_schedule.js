/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { LIST_DESCRIPTOR_ORIGIN_CATALOG, ListCatalog } =
  ChromeUtils.importESModule(
    "resource:///modules/internal/ListCatalog.sys.mjs"
  );
const { ListStore } = ChromeUtils.importESModule(
  "resource:///modules/internal/ListStore.sys.mjs"
);
const { readListMetadata } = ChromeUtils.importESModule(
  "resource:///modules/internal/ListSource.sys.mjs"
);
const { LIST_REFRESH_INTERVAL_MS, LIST_RETRY_INITIAL_MS, ListUpdatesState } =
  ChromeUtils.importESModule(
    "resource:///modules/internal/ListUpdates.sys.mjs"
  );

do_get_profile();

const DESCRIPTOR = {
  bundledUrl: "resource://midori/blocker/assets/filters/test.txt",
  filename: "test.txt",
  listOrigin: LIST_DESCRIPTOR_ORIGIN_CATALOG,
  url: "https://example.com/test.txt",
};

function textResponse(text, etag = '"new"') {
  return {
    body: null,
    headers: {
      get(name) {
        return name.toLowerCase() === "etag" ? etag : null;
      },
    },
    ok: true,
    status: 200,
    text: async () => text,
    url: DESCRIPTOR.url,
  };
}

async function withListEnvironment(name, task) {
  const root = PathUtils.join(PathUtils.profileDir, name);
  const metadataPath = PathUtils.join(root, "metadata.json");
  const listPath = filename => PathUtils.join(root, filename);
  const originals = {
    ensureListsDir: ListStore.ensureListsDir,
    getListDescriptors: ListCatalog.getListDescriptors,
    listPath: ListStore.listPath,
    listsMetadataPath: ListStore.listsMetadataPath,
  };

  await IOUtils.remove(root, { ignoreAbsent: true, recursive: true });
  await IOUtils.makeDirectory(root, {
    createAncestors: true,
    ignoreExisting: true,
  });
  ListCatalog.getListDescriptors = async () => [DESCRIPTOR];
  ListStore.ensureListsDir = async () => {};
  ListStore.listPath = listPath;
  ListStore.listsMetadataPath = () => metadataPath;

  try {
    await task({ listPath, metadataPath });
  } finally {
    ListCatalog.getListDescriptors = originals.getListDescriptors;
    ListStore.ensureListsDir = originals.ensureListsDir;
    ListStore.listPath = originals.listPath;
    ListStore.listsMetadataPath = originals.listsMetadataPath;
    await IOUtils.remove(root, { ignoreAbsent: true, recursive: true });
  }
}

add_task(async function test_fresh_list_is_not_downloaded() {
  const now = 1_000_000_000;
  await withListEnvironment("blocker-list-fresh", async paths => {
    await IOUtils.writeUTF8(
      paths.listPath(DESCRIPTOR.filename),
      "||old.test^\n"
    );
    await IOUtils.writeUTF8(
      paths.metadataPath,
      JSON.stringify({
        lists: [
          {
            etag: '"old"',
            failureCount: 0,
            filename: DESCRIPTOR.filename,
            lastAttempt: now,
            lastError: "",
            lastFetched: now,
            lastModified: "",
            nextAttempt: now + LIST_REFRESH_INTERVAL_MS,
            url: DESCRIPTOR.url,
          },
        ],
      })
    );
    let fetchCount = 0;
    const state = new ListUpdatesState({
      fetchImpl: async () => {
        fetchCount++;
        return textResponse("||new.test^\n");
      },
      now: () => now,
    });

    const result = await state.updateIfNeeded();
    Assert.equal(fetchCount, 0, "A fresh list should not use the network");
    Assert.equal(result.attemptedCount, 0, "No download should be attempted");
    Assert.equal(result.skippedCount, 1, "The fresh list should be skipped");
  });
});

add_task(async function test_manual_refresh_overrides_schedule() {
  const now = 2_000_000_000;
  await withListEnvironment("blocker-list-force", async paths => {
    await IOUtils.writeUTF8(
      paths.listPath(DESCRIPTOR.filename),
      "||old.test^\n"
    );
    await IOUtils.writeUTF8(
      paths.metadataPath,
      JSON.stringify({
        lists: [
          {
            filename: DESCRIPTOR.filename,
            lastFetched: now,
            nextAttempt: now + LIST_REFRESH_INTERVAL_MS,
            url: DESCRIPTOR.url,
          },
        ],
      })
    );
    let fetchCount = 0;
    const state = new ListUpdatesState({
      fetchImpl: async () => {
        fetchCount++;
        return textResponse("||new.test^\n");
      },
      now: () => now,
    });

    const result = await state.updateIfNeeded({ force: true });
    Assert.equal(fetchCount, 1, "A manual refresh should use the network");
    Assert.equal(result.anyUpdated, true, "The new list should be installed");
    Assert.equal(
      await IOUtils.readUTF8(paths.listPath(DESCRIPTOR.filename)),
      "||new.test^\n",
      "The forced response should replace the stored list"
    );
  });
});

add_task(async function test_failed_list_uses_backoff() {
  const now = 3_000_000_000;
  await withListEnvironment("blocker-list-backoff", async paths => {
    const state = new ListUpdatesState({
      fetchImpl: async () => {
        throw new Error("offline");
      },
      now: () => now,
      random: () => 0.5,
    });

    const result = await state.updateIfNeeded();
    const metadata = JSON.parse(await IOUtils.readUTF8(paths.metadataPath));
    Assert.equal(result.failedCount, 1, "The failed request should be counted");
    Assert.equal(
      metadata.lists[0].failureCount,
      1,
      "The failure count should be persisted"
    );
    Assert.equal(
      metadata.lists[0].nextAttempt,
      now + LIST_RETRY_INITIAL_MS,
      "The first retry should be delayed"
    );

    let earlyRetryCount = 0;
    const earlyRetry = new ListUpdatesState({
      fetchImpl: async () => {
        earlyRetryCount++;
        throw new Error("still offline");
      },
      now: () => now + LIST_RETRY_INITIAL_MS - 1,
      random: () => 0.5,
    });
    const retryResult = await earlyRetry.updateIfNeeded();
    Assert.equal(
      earlyRetryCount,
      0,
      "A missing remote list should still honor its retry backoff"
    );
    Assert.equal(
      retryResult.skippedCount,
      1,
      "The early retry should be skipped"
    );
  });
});

add_task(async function test_identical_response_keeps_the_engine_and_file() {
  const now = 4_000_000_000;
  const text = "||unchanged.test^\n";
  await withListEnvironment("blocker-list-unchanged", async paths => {
    await IOUtils.writeUTF8(paths.listPath(DESCRIPTOR.filename), text);
    const originalWriteText = ListStore.writeText;
    ListStore.writeText = async () => {
      throw new Error("An unchanged list must not be rewritten");
    };
    try {
      const state = new ListUpdatesState({
        fetchImpl: async () => textResponse(text, '"confirmed"'),
        now: () => now,
      });
      const result = await state.updateIfNeeded({ force: true });
      Assert.equal(result.attemptedCount, 1);
      Assert.equal(result.failedCount, 0);
      Assert.equal(
        result.anyUpdated,
        false,
        "Identical lists do not rebuild the engine"
      );
      const metadata = await ListStore.readJSON(paths.metadataPath, null);
      Assert.equal(metadata.lists[0].etag, '"confirmed"');
      Assert.equal(metadata.lists[0].lastFetched, now);
      Assert.equal(
        metadata.lists[0].nextAttempt,
        now + LIST_REFRESH_INTERVAL_MS
      );
      Assert.equal(
        await IOUtils.readUTF8(paths.listPath(DESCRIPTOR.filename)),
        text
      );
    } finally {
      ListStore.writeText = originalWriteText;
    }
  });
});

add_task(async function test_source_expiry_is_retained_on_not_modified() {
  const now = 5_000_000_000;
  const expiresMs = 2 * 60 * 60 * 1000;
  const text =
    "[Adblock Plus 2.0]\r\n! Title: Sample filters\r\n" +
    "! Homepage: https://example.com/project\r\n! Expires: 2 hours\r\n" +
    "||ads.example^\r\n";

  await withListEnvironment("blocker-list-expires", async paths => {
    let clock = now;
    let calls = 0;
    const state = new ListUpdatesState({
      now: () => clock,
      fetchImpl: async (_url, { headers }) => {
        if (calls++ === 0) {
          return textResponse(text, '"v1"');
        }
        Assert.equal(headers.get("If-None-Match"), '"v1"');
        return { status: 304, url: DESCRIPTOR.url };
      },
    });

    const first = await state.updateIfNeeded();
    Assert.equal(first.nextAttempt, now + expiresMs);
    clock += expiresMs - 1;
    const originalReadText = ListStore.readText;
    const listPath = paths.listPath(DESCRIPTOR.filename);
    let wholeListReads = 0;
    ListStore.readText = async path => {
      wholeListReads += Number(path === listPath);
      return originalReadText(path);
    };
    try {
      Assert.equal((await state.updateIfNeeded()).skippedCount, 1);
      Assert.equal(wholeListReads, 0, "A fresh source only needs a file probe");
    } finally {
      ListStore.readText = originalReadText;
    }
    clock++;

    const second = await state.updateIfNeeded();
    Assert.equal(second.attemptedCount, 1);
    Assert.equal(second.anyUpdated, false);
    Assert.equal(second.nextAttempt, clock + expiresMs);
    const { lists: [entry] } = await ListStore.readJSON(paths.metadataPath, null);
    Assert.deepEqual(entry.sourceMetadata, {
      title: "Sample filters",
      homepage: "https://example.com/project",
      expiresMs,
    });
  });
});

add_task(function test_metadata_is_bounded_to_valid_headers() {
  const text =
    "# Homepage: javascript:void(0)\n# Homepage: https://user@example.com/\n" +
    "# Expires: 15 days\n# Expires: 0 hours\n# Title: Hosts list\n" +
    "0.0.0.0 ads.example\n# Homepage: https://late.example/\n";
  Assert.deepEqual(readListMetadata(text), { title: "Hosts list" });
});
