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

add_task(async function test_filters_run_before_gecko_parses_document() {
  const server = new HttpServer();
  server.registerPathHandler("/", (request, response) => {
    response.setHeader("Content-Type", "text/html; charset=UTF-8", false);
    response.setHeader("Cache-Control", "no-store", false);
    response.setHeader("Refresh", "120", false);
    response.write(`<!doctype html>
      <script id="ad">window.adRan = true</script>
      <script>window.contentRan = true</script>
      <p>Content</p>`);
  });
  server.start(-1);
  registerCleanupFunction(() => new Promise(resolve => server.stop(resolve)));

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

  const channels = [];
  const base = `http://127.0.0.1:${server.identity.primaryPort}/`;
  const observer = subject => {
    const channel = subject.QueryInterface(Ci.nsIHttpChannel);
    if (channel.URI.spec === base) {
      channels.push(channel);
    }
  };
  Services.obs.addObserver(observer, "http-on-examine-response");
  try {
    await MidoriBlockerService.init();
    await MidoriBlockerService.setCustomFiltersText("");
    await BrowserTestUtils.withNewTab(base, async browser => {
      Assert.equal(channels[0].getResponseHeader("Refresh"), "120");
      await SpecialPowers.spawn(browser, [], () => {
        Assert.ok(content.wrappedJSObject.adRan, "The control script ran");
      });
    });
    await MidoriBlockerService.setCustomFiltersText(
      [
        "!#if cap_html_filtering",
        "127.0.0.1##^script:has-text(adRan)",
        "127.0.0.1##^responseheader(refresh)",
        "!#endif",
      ].join("\n")
    );
    await BrowserTestUtils.withNewTab(base, async browser => {
      Assert.equal(channels.length, 2, "Both document requests reached Gecko");
      Assert.throws(
        () => channels[1].getResponseHeader("Refresh"),
        /NS_ERROR_NOT_AVAILABLE/,
        "Gecko received the response without Refresh"
      );
      await SpecialPowers.spawn(browser, [], () => {
        Assert.ok(!content.wrappedJSObject.adRan, "Filtered script never ran");
        Assert.ok(!content.document.querySelector("#ad"), "Node was removed");
        Assert.ok(content.wrappedJSObject.contentRan, "Other scripts still run");
        Assert.equal(content.document.querySelector("p").textContent, "Content");
      });
    });
  } finally {
    Services.obs.removeObserver(observer, "http-on-examine-response");
    await MidoriBlockerService.setCustomFiltersText(previousFilters.text);
    await SpecialPowers.popPrefEnv();
  }
});
