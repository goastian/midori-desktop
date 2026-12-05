/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);
const { MidoriBookmarksStore } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBookmarksStore.sys.mjs"
);

requestLongerTimeout(6);

add_task(async function benchmark_search_and_filters() {
  await SpecialPowers.pushPrefEnv({
    set: [["midori.bookmarks.viewState", ""]],
  });
  await PlacesUtils.bookmarks.eraseEverything();
  Services.prefs.clearUserPref("midori.bookmarks.viewState");
  await PlacesUtils.bookmarks.insertTree({
    guid: PlacesUtils.bookmarks.unfiledGuid,
    children: Array.from({ length: 20000 }, (_, index) => ({
      title: `Search benchmark ${String(index).padStart(5, "0")}`,
      url: `https://site${index % 200}.benchmark.example/${index}`,
      dateAdded: new Date(2024, 2, 10, 12),
    })),
  });
  for (let index = 0; index < 200; index++) {
    PlacesUtils.tagging.tagURI(
      Services.io.newURI(
        `https://site${index % 200}.benchmark.example/${index}`
      ),
      ["Search tag", `Category ${index % 20}`]
    );
  }
  registerCleanupFunction(async () => {
    await PlacesUtils.bookmarks.eraseEverything();
    Services.prefs.clearUserPref("midori.bookmarks.viewState");
    const selected = gBrowser.selectedTab;
    for (const tab of gBrowser.tabs) {
      if (
        tab !== selected &&
        tab.linkedBrowser.currentURI.spec === "about:blank"
      ) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  });
  const stores = { phase2: new MidoriBookmarksStore() };
  const baseline = Services.env.get("MIDORI_BOOKMARK_BASELINE_MODULE");
  if (baseline) {
    const handler = Services.io
      .getProtocolHandler("resource")
      .QueryInterface(Ci.nsIResProtocolHandler);
    const source = Services.io.newURI(baseline);
    handler.setSubstitution(
      "midori-bookmarks-benchmark",
      Services.io.newURI(".", null, source)
    );
    registerCleanupFunction(() =>
      handler.setSubstitution("midori-bookmarks-benchmark", null)
    );
    const { MidoriBookmarksStore: Before } = ChromeUtils.importESModule(
      "resource://midori-bookmarks-benchmark/" +
        source.QueryInterface(Ci.nsIURL).fileName
    );
    stores.phase1 = new Before();
  }
  const rare = await stores.phase2.readPage({
    query: "19999",
    order: "newest",
  });
  const cases = [
    { name: "common", query: "Search benchmark", count: 100 },
    { name: "rare", query: "19999", count: 1 },
    { name: "missing", query: "does not exist anywhere", count: 0 },
    { name: "tag", query: "Search tag", count: 100 },
    {
      name: "refinement",
      query: "19999-more",
      candidates: rare.items.map(item => item.guid),
      count: 0,
    },
    {
      name: "empty-refinement",
      query: "does not exist anywhere-more",
      candidates: [],
      count: 0,
    },
    {
      name: "domain",
      filters: { domain: "site42.benchmark.example", subdomains: false },
      count: 100,
    },
    {
      name: "combined",
      query: "Search",
      filters: {
        domain: "site42.benchmark.example",
        tags: ["Search tag", "Category 2"],
        from: "2024-03-10",
        to: "2024-03-10",
      },
      count: 1,
    },
  ];
  const measurements = [];
  const percentile = (values, fraction) =>
    [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
  for (const scenario of cases) {
    const eligible = Object.entries(stores).filter(
      ([mode]) => mode === "phase2" || !scenario.filters
    );
    for (const [, store] of eligible) {
      const page = await store.readPage({ order: "newest", ...scenario });
      Assert.equal(
        page.items.length,
        scenario.count,
        scenario.name + " returns expected results"
      );
    }
    const timings = Object.fromEntries(eligible.map(([mode]) => [mode, []]));
    for (let sample = 0; sample < 11; sample++) {
      for (const [mode, store] of sample % 2
        ? [...eligible].reverse()
        : eligible) {
        const start = performance.now();
        await store.readPage({ order: "newest", ...scenario });
        timings[mode].push(performance.now() - start);
      }
    }
    for (const [mode, values] of Object.entries(timings)) {
      measurements.push({
        mode,
        scenario: scenario.name,
        p50Ms: percentile(values, 0.5),
        p95Ms: percentile(values, 0.95),
      });
    }
  }
  info(
    "BOOKMARK_SEARCH_BENCHMARK " +
      JSON.stringify({ bookmarks: 20000, samples: 11, measurements })
  );
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: "about:bookmarks#unfiled_____" },
    async browser => {
      const doc = browser.contentDocument;
      await TestUtils.waitForCondition(
        () => doc.body?.dataset.ready === "true"
      );
      const elapsed = [];
      for (const query of [
        "19999",
        "19999-more",
        "19999-more-still",
        "Search tag",
        "does not exist anywhere",
      ]) {
        doc.body.dataset.ready = "false";
        const start = performance.now();
        doc.getElementById("search").value = query;
        doc.getElementById("search").dispatchEvent(new Event("input"));
        await TestUtils.waitForCondition(
          () => doc.body.dataset.ready === "true",
          "Search painted",
          10
        );
        elapsed.push({ query, inputToResultsMs: performance.now() - start });
        Assert.lessOrEqual(doc.querySelectorAll(".bookmark-row").length, 100);
      }
      info("BOOKMARK_SEARCH_UI " + JSON.stringify(elapsed));
    }
  );
});
