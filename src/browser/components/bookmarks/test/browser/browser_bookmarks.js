/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);
const { PlacesTransactions } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesTransactions.sys.mjs"
);
const { BOOKMARK_PAGE_SIZE, MidoriBookmarksStore } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBookmarksStore.sys.mjs"
);

add_setup(async function preserve_initial_tabs() {
  await SpecialPowers.pushPrefEnv({
    set: [["midori.bookmarks.viewState", ""]],
  });
  const selected = gBrowser.selectedTab;
  for (const tab of gBrowser.tabs) {
    if (
      tab !== selected &&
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
    () => doc.body?.dataset.ready === "true",
    "Bookmarks finished loading"
  );
}

async function refreshed(doc, action) {
  doc.body.dataset.ready = "false";
  await action();
  await ready(doc);
}

async function fixture() {
  const folder = await PlacesUtils.bookmarks.insert({
    parentGuid: PlacesUtils.bookmarks.unfiledGuid,
    type: PlacesUtils.bookmarks.TYPE_FOLDER,
    title: "Bookmarks test",
  });
  registerCleanupFunction(async () => {
    await PlacesUtils.bookmarks.remove(folder.guid).catch(() => {});
    await PlacesTransactions.clearTransactionsHistory();
  });
  return folder;
}

add_task(async function test_bounded_queries_and_native_mutations() {
  const folder = await fixture();
  await PlacesUtils.bookmarks.insertTree({
    guid: folder.guid,
    children: Array.from({ length: 235 }, (_, index) => ({
      title: `Item ${String(index).padStart(3, "0")}`,
      url: `https://example.com/bookmarks/${index}`,
    })),
  });
  const store = new MidoriBookmarksStore();
  const first = await store.readPage({ folder: folder.guid });
  Assert.equal(first.items.length, BOOKMARK_PAGE_SIZE);
  Assert.ok(first.hasMore);
  const second = await store.readPage({ folder: folder.guid, offset: 100 });
  const last = await store.readPage({ folder: folder.guid, offset: 200 });
  Assert.equal(last.items.length, 35);
  Assert.ok(!last.hasMore);
  Assert.equal(
    new Set(
      [...first.items, ...second.items, ...last.items].map(item => item.guid)
    ).size,
    235,
    "Pagination neither drops nor duplicates entries"
  );
  const special = await PlacesUtils.bookmarks.insert({
    parentGuid: folder.guid,
    title: "literal 100%_",
    url: "https://example.com/special",
  });
  Assert.equal(
    (await store.readPage({ folder: folder.guid, query: "100%_" })).items
      .length,
    1,
    "Search treats SQL wildcards literally"
  );
  PlacesUtils.tagging.tagURI(Services.io.newURI(special.url.href), [
    "A unique bookmark tag",
  ]);
  const tagged = await store.readPage({ query: "unique bookmark tag" });
  Assert.equal(tagged.items.length, 1, "Search excludes internal tag copies");
  const original = await store.details(special.guid);
  await store.save(original, {
    title: "Edited",
    url: original.url.href,
    tags: ["Updated tag"],
  });
  Assert.equal(
    (await PlacesUtils.bookmarks.fetch(special.guid)).title,
    "Edited"
  );
  Assert.deepEqual((await store.details(special.guid)).tags, ["Updated tag"]);
  Assert.ok(store.canUndo);
  await store.undo();
  Assert.equal(
    (await PlacesUtils.bookmarks.fetch(special.guid)).title,
    original.title
  );
  Assert.deepEqual((await store.details(special.guid)).tags, original.tags);
  const changed = await store.details(special.guid);
  await PlacesUtils.bookmarks.update({
    guid: special.guid,
    title: "Changed elsewhere",
  });
  await Assert.rejects(
    store.save(changed, {
      title: "Stale",
      url: changed.url.href,
      tags: changed.tags,
    }),
    /item_changed/
  );
  const destination = await store.create({
    parentGuid: folder.guid,
    title: "Destination",
    folder: true,
  });
  await store.move([special.guid], destination);
  Assert.equal(
    (await PlacesUtils.bookmarks.fetch(special.guid)).parentGuid,
    destination
  );
  await Assert.rejects(store.move([destination], destination), /./);
  await store.remove([destination]);
  Assert.equal(await PlacesUtils.bookmarks.fetch(special.guid), null);
  await store.undo();
  Assert.ok(
    await PlacesUtils.bookmarks.fetch(special.guid),
    "Undo restores a removed subtree"
  );
  await Assert.rejects(
    store.remove([PlacesUtils.bookmarks.unfiledGuid]),
    /protected_root/
  );
});

add_task(
  async function test_manager_is_a_single_tab_and_keeps_history_separate() {
    const previous = gBrowser.selectedTab;
    const windows = Services.wm.getEnumerator("Places:Organizer");
    Assert.ok(!windows.hasMoreElements());
    Assert.ok(
      "@mozilla.org/network/protocol/about;1?what=bookmarks" in Cc,
      "The page is registered before a window needs it"
    );
    Assert.ok(
      !Cu.isESModuleLoaded("resource:///modules/AboutBookmarks.sys.mjs"),
      "The about module is loaded on demand"
    );
    const before = gBrowser.tabs.length;
    PlacesCommandHook.showPlacesOrganizer("AllBookmarks");
    const tab = gBrowser.selectedTab;
    await BrowserTestUtils.browserLoaded(
      tab.linkedBrowser,
      false,
      "about:bookmarks"
    );
    const doc = tab.linkedBrowser.contentDocument;
    await ready(doc);
    Assert.equal(
      gBrowser.tabs.length,
      before + 1,
      "Managing bookmarks creates exactly one tab"
    );
    Assert.ok(
      doc.nodePrincipal.equals(
        Services.scriptSecurityManager.getSystemPrincipal()
      )
    );
    const count = gBrowser.tabs.length;
    PlacesCommandHook.showPlacesOrganizer("UnfiledBookmarks");
    Assert.equal(gBrowser.tabs.length, count);
    Assert.equal(gBrowser.selectedTab, tab);
    Assert.ok(!Services.wm.getEnumerator("Places:Organizer").hasMoreElements());
    await refreshed(doc, () =>
      PlacesCommandHook.showPlacesOrganizer("BookmarksToolbar")
    );
    Assert.equal(
      doc.getElementById("breadcrumbs").lastElementChild.dataset.folder,
      PlacesUtils.bookmarks.toolbarGuid
    );
    PlacesCommandHook.showPlacesOrganizer("History");
    const history = gBrowser.selectedTab;
    await BrowserTestUtils.browserLoaded(
      history.linkedBrowser,
      false,
      "about:history"
    );
    Assert.notEqual(history, tab);
    Assert.equal(gBrowser.tabs.length, count + 1);
    Assert.equal(
      tab.linkedBrowser.currentURI.specIgnoringRef,
      "about:bookmarks"
    );
    Assert.ok(!Services.wm.getEnumerator("Places:Organizer").hasMoreElements());
    await BrowserTestUtils.removeTab(history);
    await BrowserTestUtils.removeTab(tab);
    gBrowser.selectedTab = previous;
  }
);

add_task(async function test_ui_paging_cards_editing_and_live_updates() {
  const folder = await fixture();
  await PlacesUtils.bookmarks.insertTree({
    guid: folder.guid,
    children: Array.from({ length: 205 }, (_, index) => ({
      title: `UI item ${index}`,
      url: `https://example.com/ui/${index}`,
    })),
  });
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: `about:bookmarks#${folder.guid}` },
    async browser => {
      const doc = browser.contentDocument;
      await ready(doc);
      Assert.equal(doc.querySelectorAll(".bookmark-row").length, 100);
      Assert.ok(!doc.getElementById("next").disabled);
      const first = doc.querySelector(".bookmark-row").dataset.guid;
      doc.getElementById("view").click();
      await TestUtils.waitForCondition(
        () => doc.body.dataset.presentation === "collections"
      );
      Assert.equal(doc.querySelectorAll(".cards .bookmark-row").length, 100);
      Assert.equal(
        doc.querySelectorAll(".index").length,
        0,
        "The alternative view does not retain a second DOM tree"
      );
      doc.getElementById("index-view").click();
      await refreshed(doc, () => doc.getElementById("next").click());
      Assert.equal(doc.querySelectorAll(".bookmark-row").length, 100);
      Assert.notEqual(doc.querySelector(".bookmark-row").dataset.guid, first);
      await refreshed(doc, () => doc.getElementById("next").click());
      Assert.equal(doc.querySelectorAll(".bookmark-row").length, 5);
      const row = doc.querySelector(".bookmark-row");
      const guid = row.dataset.guid;
      row.querySelector("[data-action='details']").click();
      await TestUtils.waitForCondition(
        () => !doc.getElementById("details").hidden
      );
      doc.getElementById("detail-title").value = "<img src=x onerror=alert(1)>";
      doc
        .getElementById("detail-title")
        .dispatchEvent(new Event("input", { bubbles: true }));
      await refreshed(doc, () => doc.getElementById("save").click());
      Assert.equal(
        (await PlacesUtils.bookmarks.fetch(guid)).title,
        "<img src=x onerror=alert(1)>"
      );
      Assert.ok(
        !doc.querySelector("img[onerror]"),
        "Bookmark text is never parsed as markup"
      );
      await refreshed(doc, () =>
        PlacesUtils.bookmarks.update({ guid, title: "External update" })
      );
      Assert.ok(
        doc.getElementById("results").textContent.includes("External update")
      );
      doc.getElementById("remove").click();
      await TestUtils.waitForCondition(
        () => doc.getElementById("confirm-dialog")?.open
      );
      await refreshed(doc, () => doc.getElementById("confirm-accept").click());
      Assert.equal(await PlacesUtils.bookmarks.fetch(guid), null);
      await refreshed(doc, () => doc.getElementById("undo").click());
      Assert.ok(await PlacesUtils.bookmarks.fetch(guid));
    }
  );
  Services.prefs.clearUserPref("midori.bookmarks.cards");
});

add_task(async function test_hidden_and_closed_pages_stop_reading_places() {
  const folder = await fixture();
  const original = MidoriBookmarksStore.prototype.readPage;
  let reads = 0;
  MidoriBookmarksStore.prototype.readPage = function (...args) {
    reads++;
    return original.apply(this, args);
  };
  registerCleanupFunction(() => {
    MidoriBookmarksStore.prototype.readPage = original;
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    `about:bookmarks#${folder.guid}`
  );
  await ready(tab.linkedBrowser.contentDocument);
  const other = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "about:blank"
  );
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.contentDocument.hidden
  );
  reads = 0;
  await PlacesUtils.bookmarks.insertTree({
    guid: folder.guid,
    children: Array.from({ length: 50 }, (_, index) => ({
      title: `Hidden ${index}`,
      url: `https://example.com/hidden/${index}`,
    })),
  });
  await new Promise(resolve => setTimeout(resolve, 250));
  Assert.equal(
    reads,
    0,
    "A hidden manager issues no queries in response to bookmark events"
  );
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await ready(tab.linkedBrowser.contentDocument);
  Assert.equal(
    tab.linkedBrowser.contentDocument.querySelectorAll(".bookmark-row").length,
    50
  );
  Assert.equal(reads, 1, "Returning performs one bounded refresh");
  await BrowserTestUtils.removeTab(tab);
  reads = 0;
  await PlacesUtils.bookmarks.insert({
    parentGuid: folder.guid,
    title: "After close",
    url: "https://example.com/closed",
  });
  await new Promise(resolve => setTimeout(resolve, 150));
  Assert.equal(reads, 0, "Closing removes observers and scheduled work");
  await BrowserTestUtils.removeTab(other);
  MidoriBookmarksStore.prototype.readPage = original;
});

add_task(async function test_create_move_and_html_round_trip() {
  const folder = await fixture();
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: `about:bookmarks#${folder.guid}` },
    async browser => {
      const doc = browser.contentDocument;
      await ready(doc);
      doc.getElementById("new-bookmark").click();
      await TestUtils.waitForCondition(
        () => doc.getElementById("create-dialog")?.open
      );
      doc.getElementById("create-name").value = "Round trip bookmark";
      doc.getElementById("create-url").value =
        "https://example.com/unique-html-round-trip";
      await refreshed(doc, () =>
        doc.getElementById("create-form").requestSubmit()
      );
      await TestUtils.waitForCondition(
        () => !doc.getElementById("create-dialog")?.open
      );
      const row = doc.querySelector(".bookmark-row");
      const guid = row.dataset.guid;
      row.querySelector("input").click();
      await TestUtils.waitForCondition(
        () => !doc.getElementById("move").disabled
      );
      doc.getElementById("move").click();
      await TestUtils.waitForCondition(
        () => doc.getElementById("move-dialog")?.open
      );
      doc
        .querySelector("#move-roots [data-move-folder='toolbar_____']")
        .click();
      await TestUtils.waitForCondition(
        () =>
          doc.querySelector("#move-path button")?.dataset.moveFolder ===
            "toolbar_____" && !doc.getElementById("move-confirm").disabled
      );
      await refreshed(doc, () => doc.getElementById("move-confirm").click());
      await TestUtils.waitForCondition(
        () => !doc.getElementById("move-dialog")?.open
      );
      Assert.equal(
        (await PlacesUtils.bookmarks.fetch(guid)).parentGuid,
        PlacesUtils.bookmarks.toolbarGuid
      );

      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(
        PathUtils.join(PathUtils.tempDir, "midori-bookmarks-round-trip.html")
      );
      const picker = SpecialPowers.MockFilePicker;
      picker.init(window);
      picker.returnValue = Ci.nsIFilePicker.returnOK;
      picker.showCallback = () => picker.setFiles([file]);
      try {
        doc.getElementById("export").click();
        await TestUtils.waitForCondition(
          () =>
            doc.getElementById("status").textContent === "Bookmarks exported."
        );
        Assert.ok(
          (await IOUtils.readUTF8(file.path)).includes("unique-html-round-trip")
        );
        doc.getElementById("import").click();
        await TestUtils.waitForCondition(
          () =>
            doc.getElementById("status").textContent === "Bookmarks imported."
        );
        Assert.equal(
          (
            await new MidoriBookmarksStore().readPage({
              query: "unique-html-round-trip",
            })
          ).items.length,
          2,
          "Import preserves the existing bookmark and adds the imported copy"
        );
      } finally {
        picker.cleanup();
        await IOUtils.remove(file.path, { ignoreAbsent: true });
        const copies = await new MidoriBookmarksStore().readPage({
          query: "unique-html-round-trip",
        });
        await PlacesUtils.bookmarks.remove(
          copies.items.map(item => ({ guid: item.guid }))
        );
      }
    }
  );
});
