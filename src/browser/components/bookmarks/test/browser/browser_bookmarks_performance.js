/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);

requestLongerTimeout(6);

async function collectMemory(url) {
  const manager = Cc["@mozilla.org/memory-reporter-manager;1"].getService(
    Ci.nsIMemoryReporterManager
  );
  await new Promise(resolve => manager.minimizeMemoryUsage(resolve));
  let windowBytes = 0;
  const breakdown = {};
  await new Promise(resolve =>
    manager.getReports(
      (process, path, kind, units, amount) => {
        if (
          !process &&
          path.startsWith("explicit/window-objects/") &&
          path.replaceAll("\\", "/").includes(url) &&
          units === Ci.nsIMemoryReporter.UNITS_BYTES
        ) {
          windowBytes += amount;
          if (Services.env.get("MIDORI_BOOKMARK_MEMORY_DETAILS")) {
            const key = path.split("/").slice(-2).join("/");
            breakdown[key] = (breakdown[key] || 0) + amount;
          }
        }
      },
      null,
      resolve,
      null,
      false
    )
  );
  return { windowBytes, resident: manager.resident, breakdown };
}

function registerComparisonUI() {
  const directory = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  directory.initWithPath(Services.env.get("MIDORI_BOOKMARK_BASELINE_UI"));
  directory.append("bookmarks.html");
  const handler = Services.io
    .getProtocolHandler("resource")
    .QueryInterface(Ci.nsIResProtocolHandler);
  handler.setSubstitution(
    "midori-bookmarks-baseline",
    Services.io.newURI(".", null, Services.io.newFileURI(directory))
  );
  const currentUI = Services.env.get("MIDORI_BOOKMARK_CURRENT_UI");
  if (currentUI) {
    const current = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    current.initWithPath(currentUI);
    current.append("bookmarks.html");
    handler.setSubstitution(
      "midori-bookmarks-current",
      Services.io.newURI(".", null, Services.io.newFileURI(current))
    );
  }
  const module = {
    QueryInterface: ChromeUtils.generateQI(["nsIAboutModule"]),
    getURIFlags: () =>
      Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI,
    newChannel(uri, loadInfo) {
      const channel = Services.io.newChannelFromURIWithLoadInfo(
        Services.io.newURI(
          uri.spec.includes("?ui=phase1")
            ? "resource://midori-bookmarks-baseline/bookmarks.html"
            : currentUI
              ? "resource://midori-bookmarks-current/bookmarks.html"
              : "chrome://browser/content/bookmarks/bookmarks.html"
        ),
        loadInfo
      );
      channel.originalURI = uri;
      channel.owner = Services.scriptSecurityManager.getSystemPrincipal();
      return channel;
    },
  };
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  const cid = Components.ID("{f6eae930-9854-47e2-89be-d08c8a3ca465}");
  const factory = {
    QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
    createInstance: iid => module.QueryInterface(iid),
  };
  registrar.registerFactory(
    cid,
    "Bookmarks benchmark baseline",
    "@mozilla.org/network/protocol/about;1?what=midori-bookmarks-benchmark",
    factory
  );
  registerCleanupFunction(() => {
    registrar.unregisterFactory(cid, factory);
    handler.setSubstitution("midori-bookmarks-baseline", null);
    if (currentUI) {
      handler.setSubstitution("midori-bookmarks-current", null);
    }
  });
}

add_task(async function compare_manager_with_library() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["midori.bookmarks.viewState", ""],
      ["ui.prefersReducedMotion", 0],
    ],
  });
  const modeOnly = Services.env.get("MIDORI_BOOKMARK_BENCHMARK_MODE");
  const modes =
    modeOnly === "compare-ui"
      ? ["phase1", "bookmarks"]
      : modeOnly
        ? [modeOnly]
        : ["library", "bookmarks"];
  const samples =
    Number(Services.env.get("MIDORI_BOOKMARK_BENCHMARK_SAMPLES")) ||
    (modeOnly === "compare-ui" ? 5 : 3);
  Assert.ok(Number.isInteger(samples) && samples >= 1 && samples <= 20);
  if (modes.includes("phase1")) {
    registerComparisonUI();
  }
  await PlacesUtils.bookmarks.eraseEverything();
  await PlacesUtils.bookmarks.insertTree({
    guid: PlacesUtils.bookmarks.unfiledGuid,
    children: Array.from({ length: 20000 }, (_, index) => ({
      title: `Benchmark bookmark ${String(index).padStart(5, "0")}`,
      url: `https://example.com/benchmark/${index}`,
    })),
  });
  registerCleanupFunction(async () => {
    await PlacesUtils.bookmarks.eraseEverything();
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
  const measurements = [];
  const viewport = {
    width: gBrowser.selectedBrowser.clientWidth,
    height: gBrowser.selectedBrowser.clientHeight,
  };
  for (let sample = 0; sample < samples; sample++) {
    for (const mode of sample % 2 ? [...modes].reverse() : modes) {
      const before = await collectMemory(
        modes.includes("phase1")
          ? "about:midori-bookmarks-benchmark"
          : "before-opening"
      );
      const started = performance.now();
      let win;
      let tab;
      let doc;
      let rows;
      if (mode === "library") {
        const opened = BrowserTestUtils.domWindowOpenedAndLoaded();
        window.openDialog(
          "chrome://browser/content/places/places.xhtml",
          "",
          `chrome,toolbar=yes,dialog=no,resizable,width=${viewport.width},height=${viewport.height}`,
          "UnfiledBookmarks"
        );
        win = await opened;
        doc = win.document;
        await TestUtils.waitForCondition(
          () => win.ContentTree?.view?.view?.rowCount >= 20000,
          "Library loaded the benchmark folder"
        );
        rows = win.ContentTree.view.view.rowCount;
      } else {
        tab = await BrowserTestUtils.openNewForegroundTab(
          gBrowser,
          (modes.includes("phase1")
            ? `about:midori-bookmarks-benchmark?ui=${mode}&sample=${sample}`
            : "about:bookmarks") + "#unfiled_____"
        );
        doc = tab.linkedBrowser.contentDocument;
        win = doc.defaultView;
        await TestUtils.waitForCondition(
          () => doc.body?.dataset.ready === "true",
          "Manager loaded its first page",
          10
        );
        rows = doc.querySelectorAll(".bookmark-row").length;
        Assert.equal(rows, 100);
        Assert.ok(
          doc.nodePrincipal.equals(
            Services.scriptSecurityManager.getSystemPrincipal()
          ),
          "Both benchmark pages use the browser UI principal"
        );
      }
      const openingMs = performance.now() - started;
      const documentReadyMs = win.performance.now();
      await new Promise(resolve =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))
      );
      const firstFrameMs = performance.now() - started;
      const nodes = doc.querySelectorAll("*").length;
      const memory = await collectMemory(
        mode === "library"
          ? "chrome://browser/content/places/places.xhtml"
          : doc.documentURI
      );
      Assert.greater(
        memory.windowBytes,
        0,
        "The active document has memory reports"
      );
      if (
        mode === "bookmarks" &&
        sample === samples - 1 &&
        Services.env.get("MIDORI_BOOKMARK_SCREENSHOT")
      ) {
        doc.getElementById("filters-panel").open = true;
        await TestUtils.waitForCondition(() =>
          doc.getElementById("filter-domain")
        );
        await doc.l10n.translateFragment(doc.getElementById("filters-panel"));
        await new Promise(resolve =>
          win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))
        );
        const canvas = SpecialPowers.snapshotWindow(win);
        const blob = await new Promise(resolve =>
          canvas.toBlob(resolve, "image/png")
        );
        await IOUtils.write(
          Services.env.get("MIDORI_BOOKMARK_SCREENSHOT"),
          new Uint8Array(await blob.arrayBuffer())
        );
      }
      measurements.push({
        mode,
        sample,
        openingMs,
        documentReadyMs,
        firstFrameMs,
        nodes,
        loadedRows: rows,
        width: win.innerWidth,
        height: win.innerHeight,
        documentURI: doc.documentURI,
        reducedMotion: win.matchMedia("(prefers-reduced-motion: reduce)")
          .matches,
        residentBefore: before.resident,
        previousDocumentBytes: before.windowBytes,
        residentDelta: memory.resident - before.resident,
        ...memory,
      });
      info("BOOKMARK_BENCHMARK " + JSON.stringify(measurements.at(-1)));
      if (tab) {
        await BrowserTestUtils.removeTab(tab);
      } else {
        await BrowserTestUtils.closeWindow(win);
      }
    }
  }
  const median = (mode, key) =>
    measurements
      .filter(item => item.mode === mode)
      .map(item => item[key])
      .sort((a, b) => a - b)[Math.floor(samples / 2)];
  info(
    "BOOKMARK_BENCHMARK_SUMMARY " +
      JSON.stringify(
        Object.fromEntries(
          modes.map(mode => [
            mode,
            {
              openingMs: median(mode, "openingMs"),
              firstFrameMs: median(mode, "firstFrameMs"),
              windowBytes: median(mode, "windowBytes"),
              resident: median(mode, "resident"),
              residentDelta: median(mode, "residentDelta"),
            },
          ])
        )
      )
  );
  Assert.ok(measurements.every(item => item.openingMs > 0));
});
