/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { ListCatalog } = ChromeUtils.importESModule(
  "resource:///modules/internal/ListCatalog.sys.mjs"
);
const { MidoriBlockerService } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBlockerService.sys.mjs"
);

add_task(async function test_removeparam_cleans_the_document_request() {
  const requests = [];
  const path = "/midori-removeparam-document";
  const server = new HttpServer();
  server.registerPathHandler(path, (request, response) => {
    requests.push(request.queryString);
    response.setHeader("Content-Type", "text/html", false);
    response.setHeader("Cache-Control", "no-store", false);
    response.write("<!doctype html><title>Removeparam navigation</title>");
  });
  server.start(-1);
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1) {
      await BrowserTestUtils.removeTab(gBrowser.tabs.at(-1));
    }
  });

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
      `${path}$removeparam=midori_tracking_probe\n`
    );
    const url = `http://127.0.0.1:${server.identity.primaryPort}${path}`;
    await BrowserTestUtils.withNewTab("about:blank", async browser => {
      const loaded = BrowserTestUtils.browserLoaded(browser);
      BrowserTestUtils.startLoadingURIString(
        browser,
        `${url}?id=42&midori_tracking_probe=campaign&lang=es`
      );
      Assert.equal(await loaded, `${url}?id=42&lang=es`);
      Assert.deepEqual(
        requests,
        ["id=42&lang=es"],
        "The server receives only the cleaned document request"
      );
    });
  } finally {
    await MidoriBlockerService.setCustomFiltersText(previousFilters.text);
    await SpecialPowers.popPrefEnv();
  }
});
