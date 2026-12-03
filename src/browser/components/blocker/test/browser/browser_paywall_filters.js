/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { MidoriBlockerService } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBlockerService.sys.mjs"
);
const { ListPreprocessor } = ChromeUtils.importESModule(
  "resource:///modules/internal/ListPreprocessor.sys.mjs"
);
const { Resources } = ChromeUtils.importESModule(
  "resource:///modules/internal/Resources.sys.mjs"
);

const TEST_URL =
  "https://example.com/browser/browser/components/blocker/test/browser/file_paywall_filters.html";

add_setup(function setup() {
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1) {
      await BrowserTestUtils.removeTab(gBrowser.tabs.at(-1));
    }
  });
});

add_task(async function test_bundled_paywall_resources_in_a_real_document() {
  const originalGet = MidoriBlockerService.getCosmeticResources;
  const originalInitialize = MidoriBlockerService._initializeEngineWithRetry;
  const originalReady = MidoriBlockerService.whenEngineReady;
  MidoriBlockerService._initializeEngineWithRetry = async function () {};
  MidoriBlockerService.whenEngineReady = async function () {};
  await SpecialPowers.pushPrefEnv({
    set: [
      ["midori.blocker.enabled", true],
      ["midori.blocker.remoteResourcesEnabled", false],
    ],
  });
  try {
    const response = await fetch(
      "resource://midori/blocker/assets/filters/bpc-paywall-filter.txt"
    );
    Assert.ok(response.ok, "The bundled paywall filters are packaged");
    const engine = Cc["@astian.org/midori-blocker-engine;1"].createInstance(
      Ci.nsIMidoriBlockerEngine
    );
    await engine.initFromListsAsync([
      ListPreprocessor.preprocessFilterListText(await response.text()),
    ]);
    await Resources.load(engine);
    const receiver = {
      shouldBypassCosmeticFiltering:
        MidoriBlockerService.shouldBypassCosmeticFiltering.bind(
          MidoriBlockerService
        ),
      _engine: {
        getCosmeticResources: () =>
          engine.getCosmeticResources("https://asia.nikkei.com/story"),
      },
    };
    MidoriBlockerService.getCosmeticResources = (url, browsingContext) =>
      url.startsWith(TEST_URL)
        ? originalGet.call(receiver, url, browsingContext)
        : null;

    await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
      await SpecialPowers.spawn(browser, [], async () => {
        await ContentTaskUtils.waitForCondition(
          () =>
            !content.document.body.classList.contains("tp-modal-open") &&
            content.getComputedStyle(
              content.document.querySelector(".tp-modal")
            ).display === "none",
          "The subscription hides the overlay and removes the scroll lock"
        );
        Assert.equal(
          content.getComputedStyle(
            content.document.querySelector(".tp-backdrop")
          ).display,
          "none"
        );
        Assert.equal(
          content.getComputedStyle(content.document.body).overflow,
          "visible"
        );
        Assert.notEqual(
          content.getComputedStyle(content.document.getElementById("story"))
            .display,
          "none"
        );
        content.document.body.classList.add("tp-modal-open");
        await ContentTaskUtils.waitForCondition(
          () => !content.document.body.classList.contains("tp-modal-open"),
          "The scriptlet also handles an overlay that restores the scroll lock"
        );
      });
    });

    MidoriBlockerService.allowSiteForSession("example.com");
    await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
      await SpecialPowers.spawn(browser, [], () => {
        Assert.notEqual(
          content.getComputedStyle(content.document.querySelector(".tp-modal"))
            .display,
          "none"
        );
        Assert.ok(
          content.document.body.classList.contains("tp-modal-open"),
          "A site exception preserves the original page"
        );
      });
    });
  } finally {
    MidoriBlockerService.removeSiteException("example.com");
    MidoriBlockerService.getCosmeticResources = originalGet;
    MidoriBlockerService._initializeEngineWithRetry = originalInitialize;
    MidoriBlockerService.whenEngineReady = originalReady;
    await SpecialPowers.popPrefEnv();
  }
});
