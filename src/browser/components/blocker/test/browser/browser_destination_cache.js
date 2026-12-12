/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { EngineCache, engineCacheFileName } = ChromeUtils.importESModule(
  "resource:///modules/internal/EngineCache.sys.mjs"
);
const { ListCatalog } = ChromeUtils.importESModule(
  "resource:///modules/internal/ListCatalog.sys.mjs"
);
const { CACHE_ROOT_DIR_NAME } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBlockerUtils.sys.mjs"
);
const { MidoriBlockerService } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBlockerService.sys.mjs"
);

add_task(async function test_destination_filters_rebuild_after_invalid_cache() {
  const catalog = await ListCatalog.getFilterListCatalog();
  const previousFilters = await MidoriBlockerService.readCustomFiltersSnapshot();
  await SpecialPowers.pushPrefEnv({
    set: [
      ["midori.blocker.enabled", true],
      ["midori.blocker.customFiltersEnabled", true],
      ["midori.blocker.filterListUrls", "[]"],
      ["midori.blocker.remoteResourcesEnabled", false],
      [
        "midori.blocker.enabledLists",
        JSON.stringify(Object.fromEntries(catalog.map(list => [list.id, false]))),
      ],
    ],
  });
  try {
    await MidoriBlockerService.init();
    await MidoriBlockerService.setCustomFiltersText(
      [
        "/destination-probe$script,to=target.example|~excluded.target.example",
        "@@/destination-probe$script,to=allowed.target.example",
      ].join("\n")
    );
    const cases = [
      ["target.example", true, false],
      ["cdn.target.example", true, false],
      ["excluded.target.example", false, false],
      ["allowed.target.example", false, true],
      ["unrelated.example", false, false],
    ];
    function checkDestinations() {
      for (const [host, matched, exception] of cases) {
        const result = MidoriBlockerService.checkRequest(
          `https://${host}/destination-probe.js`,
          "publisher.example",
          host,
          "script",
          "GET",
          true
        );
        Assert.equal(result.matched, matched, host);
        Assert.equal(result.exception, exception, host);
      }
    }
    checkDestinations();
    const path = PathUtils.join(
      PathUtils.profileDir,
      CACHE_ROOT_DIR_NAME,
      engineCacheFileName()
    );
    const valid = await EngineCache.read();
    for (const change of [
      bytes => {
        bytes[4] = 5;
      },
      bytes => {
        bytes[bytes.length - 1] ^= 1;
      },
    ]) {
      MidoriBlockerService.uninit();
      const invalid = valid.slice();
      change(invalid);
      await IOUtils.write(path, invalid);
      await MidoriBlockerService.init();
      checkDestinations();
      const restored = Cc["@astian.org/midori-blocker-engine;1"].createInstance(
        Ci.nsIMidoriBlockerEngine
      );
      await restored.initFromCacheAsync(await EngineCache.read());
      Assert.equal(
        restored.checkRequestFast(
          "https://target.example/destination-probe.js",
          "publisher.example",
          "target.example",
          "script",
          "GET",
          true
        ),
        "B",
        "The rebuilt cache can restore destination rules"
      );
    }
  } finally {
    await MidoriBlockerService.setCustomFiltersText(previousFilters.text);
    await SpecialPowers.popPrefEnv();
  }
});
