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

add_task(async function test_network_redirects_with_and_without_http_cache() {
  const requested = [];
  const paths = [
    "/midori-redirect-cold.svg",
    "/midori-redirect-warm.svg",
    "/midori-redirect-rule-cold.svg",
    "/midori-redirect-rule-warm.svg",
    "/midori-redirect-rule-only.svg",
  ];
  const server = new HttpServer();
  server.registerPathHandler("/", (request, response) => {
    response.setHeader("Content-Type", "text/html", false);
    response.write("<!doctype html><title>Midori redirect test</title>");
  });
  for (const path of paths) {
    server.registerPathHandler(path, (request, response) => {
      requested.push(request.path);
      response.setHeader("Content-Type", "image/svg+xml", false);
      response.setHeader("Cache-Control", "public, max-age=3600", false);
      response.write(
        '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1"/>'
      );
    });
  }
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
    await MidoriBlockerService.setCustomFiltersText("");
    const base = `http://127.0.0.1:${server.identity.primaryPort}`;
    await BrowserTestUtils.withNewTab(base, async browser => {
      const warmPaths = [paths[1], paths[3], paths[4]];
      await SpecialPowers.spawn(browser, [warmPaths], async urls => {
        for (const url of urls) {
          await (await content.fetch(url, { cache: "default" })).text();
        }
      });
      Assert.deepEqual(
        requested,
        warmPaths,
        "The original images reach the HTTP cache"
      );
      await MidoriBlockerService.setCustomFiltersText(
        [
          `${paths[0]}$image,redirect=1x1.gif`,
          `${paths[1]}$image,redirect=1x1.gif`,
          `${paths[2]}$image`,
          `${paths[2]}$image,redirect-rule=1x1.gif`,
          `${paths[3]}$image`,
          `${paths[3]}$image,redirect-rule=1x1.gif`,
          `${paths[4]}$image,redirect-rule=1x1.gif`,
        ].join("\n")
      );
      const widths = await SpecialPowers.spawn(browser, [paths], async urls => {
        const widths = [];
        for (const url of urls) {
          const image = new content.Image();
          image.src = url;
          try {
            await image.decode();
            widths.push(image.naturalWidth);
          } catch {
            widths.push(0);
          }
        }
        return widths;
      });
      Assert.deepEqual(
        widths,
        [1, 1, 1, 1, 2],
        "The page decodes the replacements, and redirect-rule alone leaves the cached original"
      );
      Assert.deepEqual(
        requested,
        warmPaths,
        "The replacements do not hit the origin"
      );
    });
  } finally {
    await MidoriBlockerService.setCustomFiltersText(previousFilters.text);
    await SpecialPowers.popPrefEnv();
  }
});
