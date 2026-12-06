/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);
const { MidoriHistoryStore } = ChromeUtils.importESModule(
  "resource:///modules/MidoriHistoryStore.sys.mjs"
);

add_setup(async function preserve_initial_tabs() {
  for (const tab of gBrowser.tabs) {
    if (
      tab !== gBrowser.selectedTab &&
      tab.linkedBrowser.currentURI.spec === "about:blank"
    ) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
  const initial = new Set(gBrowser.tabs);
  registerCleanupFunction(async () => {
    for (const tab of gBrowser.tabs) {
      if (
        !initial.has(tab) &&
        tab.linkedBrowser.currentURI.spec === "about:blank"
      ) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  });
});

async function ready(doc) {
  await TestUtils.waitForCondition(
    () => doc.getElementById("results")?.getAttribute("aria-busy") === "false",
    "History results are ready"
  );
}

function visitCount(doc) {
  return doc.querySelectorAll("#visits .page-link").length;
}

add_task(async function test_history_command_opens_and_reuses_a_tab() {
  Assert.ok("@mozilla.org/network/protocol/about;1?what=history" in Cc);
  const count = gBrowser.tabs.length;
  document.getElementById("Browser:ShowAllHistory").doCommand();
  const tab = gBrowser.selectedTab;
  try {
    await BrowserTestUtils.browserLoaded(
      tab.linkedBrowser,
      false,
      "about:history"
    );
    await ready(tab.linkedBrowser.contentDocument);
    Assert.equal(gBrowser.tabs.length, count + 1);
    Assert.ok(
      tab.linkedBrowser.contentDocument.nodePrincipal.isSystemPrincipal
    );
    PlacesCommandHook.showPlacesOrganizer("History");
    Assert.equal(gBrowser.selectedTab, tab);
    Assert.equal(gBrowser.tabs.length, count + 1);
    Assert.ok(!Services.wm.getEnumerator("Places:Organizer").hasMoreElements());
  } finally {
    await BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function test_history_filters_and_statistics_in_places() {
  const zone = globalThis.Temporal.Now.timeZoneId();
  const day = globalThis.Temporal.Now.plainDateISO().subtract({ days: 5 });
  const nextDay = day.add({ days: 1 });
  const start = day.toZonedDateTime(zone).epochMilliseconds;
  const next = nextDay.toZonedDateTime(zone).epochMilliseconds;
  const end = nextDay.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
  const urls = Array.from(
    { length: 91 },
    (_, index) => `https://midori-history.example/fixture/${index}`
  );
  const entries = urls.map((url, index) => {
    const visits = [
      {
        date: new Date(index === 90 ? next : start),
        transition: PlacesUtils.history.TRANSITION_LINK,
      },
    ];
    if (index === 0) {
      visits.push({
        date: new Date(start + 1000),
        transition: PlacesUtils.history.TRANSITION_TYPED,
      });
    }
    return { url, title: `History fixture ${index}`, visits };
  });
  await PlacesUtils.history.insertMany(entries);
  registerCleanupFunction(() => PlacesUtils.history.remove(urls));

  const request = {
    query: "History fixture",
    start: start * 1000,
    end: next * 1000,
  };
  const first = await MidoriHistoryStore.readPage({ ...request, cursor: null });
  const second = await MidoriHistoryStore.readPage({
    ...request,
    cursor: first.next,
  });
  Assert.equal(first.items.length, 80);
  Assert.equal(second.items.length, 11);
  const ids = new Set([...first.items, ...second.items].map(visit => visit.id));
  Assert.equal(
    ids.size,
    91,
    "Visits sharing a timestamp are paginated exactly once"
  );
  Assert.equal(second.next, null);
  const activity = await MidoriHistoryStore.readActivity({
    query: request.query,
    boundaries: [start * 1000, next * 1000, end * 1000],
  });
  Assert.equal(activity.pages, 91);
  Assert.equal(activity.visits, 92);
  Assert.deepEqual(activity.days, [
    { pages: 90, visits: 91 },
    { pages: 1, visits: 1 },
  ]);
  Assert.deepEqual(activity.domains, [
    { host: "midori-history.example", visits: 92 },
  ]);

  await BrowserTestUtils.withNewTab(
    { gBrowser, url: "about:history" },
    async browser => {
      const doc = browser.contentDocument;
      await ready(doc);
      const search = doc.getElementById("search");
      search.value = request.query;
      search.dispatchEvent(new Event("input", { bubbles: true }));
      const date = doc.getElementById("date");
      date.value = day.toString();
      date.dispatchEvent(new Event("change", { bubbles: true }));
      await ready(doc);
      await TestUtils.waitForCondition(
        () => !doc.getElementById("activity-data").hidden
      );
      Assert.equal(visitCount(doc), 80);
      Assert.equal(doc.getElementById("pages").textContent, "90");
      Assert.equal(doc.getElementById("views").textContent, "91");
      Assert.equal(
        doc.querySelector("#domains li > span").textContent,
        "midori-history.example"
      );

      doc.getElementById("next-page").click();
      await ready(doc);
      Assert.equal(visitCount(doc), 11);
      Assert.ok(doc.getElementById("next-page").disabled);
      doc.getElementById("previous-page").click();
      await ready(doc);
      Assert.equal(visitCount(doc), 80);

      for (const mode of ["week", "month"]) {
        doc.querySelector(`[data-mode="${mode}"]`).click();
        await ready(doc);
        const calendar = doc.getElementById("calendar");
        const cell = calendar.querySelector(`button[data-date="${day}"]`);
        Assert.ok(
          cell,
          `The selected day is available in the ${mode} calendar`
        );
        await TestUtils.waitForCondition(
          () => cell.querySelector(".day-count").textContent === "91"
        );
        cell.click();
        await ready(doc);
        Assert.equal(visitCount(doc), 80);
        Assert.equal(cell.getAttribute("aria-pressed"), "true");
        const screenshot = Services.env.get("MIDORI_HISTORY_SCREENSHOT");
        if (mode === "month" && screenshot) {
          await doc.l10n.translateFragment(doc.body);
          const canvas = SpecialPowers.snapshotWindow(doc.defaultView);
          const blob = await new Promise(resolve =>
            canvas.toBlob(resolve, "image/png")
          );
          await IOUtils.write(
            screenshot,
            new Uint8Array(await blob.arrayBuffer())
          );
        }
        doc.getElementById("whole-period").click();
        await ready(doc);
      }

      date.value = nextDay.toString();
      date.dispatchEvent(new Event("change", { bubbles: true }));
      await ready(doc);
      Assert.equal(visitCount(doc), 1);
      const row = doc.querySelector("#visits tbody tr:last-child");
      row.querySelector("button").click();
      doc.getElementById("remove-page").click();
      doc.querySelector('#remove-dialog button[value="confirm"]').click();
      await TestUtils.waitForCondition(
        () => !visitCount(doc),
        "Removal refreshes the history tab"
      );
      Assert.ok(!(await PlacesUtils.history.hasVisits(urls.at(-1))));
    }
  );
});

add_task(async function test_private_window_keeps_history_hidden() {
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await BrowserTestUtils.withNewTab(
      { gBrowser: win.gBrowser, url: "about:history" },
      async browser => {
        const doc = browser.contentDocument;
        await TestUtils.waitForCondition(
          () => !doc.getElementById("private")?.hidden
        );
        Assert.ok(doc.getElementById("workspace").hidden);
        Assert.ok(doc.getElementById("search-form").hidden);
      }
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

if (Services.env.get("MIDORI_HISTORY_BENCHMARK")) {
  add_task(async function compare_history_tab_with_library() {
    const date = new Date(Date.now() - 1000);
    const size = 20000;
    const entries = Array.from({ length: size }, (_, index) => ({
      url: `https://history-benchmark.example/guide/${index}`,
      title: `Article ${index}`,
      visits: [{ date, transition: PlacesUtils.history.TRANSITION_LINK }],
    }));
    await PlacesUtils.history.insertMany(entries);
    registerCleanupFunction(() =>
      PlacesUtils.history.remove(entries.map(entry => entry.url))
    );

    const samples = { library: [], history: [] };
    async function measure(mode) {
      const started = performance.now();
      let tab;
      let win;
      try {
        if (mode === "library") {
          const loaded = BrowserTestUtils.domWindowOpenedAndLoaded();
          window.openDialog(
            "chrome://browser/content/places/places.xhtml",
            "",
            "chrome,toolbar=yes,dialog=no,resizable,width=1280,height=800",
            "History"
          );
          win = await loaded;
          await TestUtils.waitForCondition(
            () => win.ContentTree?.view?.view?.rowCount >= size,
            "The Library loaded the fixture",
            5
          );
        } else {
          tab = await BrowserTestUtils.openNewForegroundTab(
            gBrowser,
            "about:history"
          );
          const doc = tab.linkedBrowser.contentDocument;
          await ready(doc);
          Assert.equal(visitCount(doc), 80);
          win = doc.defaultView;
        }
        await new Promise(resolve => {
          win.requestAnimationFrame(() => win.requestAnimationFrame(resolve));
        });
        samples[mode].push(Math.round(performance.now() - started));
      } finally {
        if (tab) {
          await BrowserTestUtils.removeTab(tab);
        } else if (win) {
          await BrowserTestUtils.closeWindow(win);
        }
      }
    }
    for (let index = 0; index < 5; index++) {
      for (const mode of index % 2
        ? ["history", "library"]
        : ["library", "history"]) {
        await measure(mode);
      }
    }
    info("MIDORI_HISTORY_BENCHMARK " + JSON.stringify({ size, samples }));
  });
}
