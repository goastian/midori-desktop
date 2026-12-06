/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { PlacesUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesUtils.sys.mjs"
);
const { PlacesTransactions } = ChromeUtils.importESModule(
  "resource://gre/modules/PlacesTransactions.sys.mjs"
);
const { MidoriBookmarksStore } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBookmarksStore.sys.mjs"
);
const viewPref = "midori.bookmarks.viewState";

add_setup(async function setup() {
  await SpecialPowers.pushPrefEnv({ set: [[viewPref, ""]] });
  const selected = gBrowser.selectedTab;
  for (const tab of gBrowser.tabs) {
    if (
      tab !== selected &&
      tab.linkedBrowser.currentURI.spec === "about:blank"
    ) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
  registerCleanupFunction(async () => {
    for (const tab of gBrowser.tabs) {
      if (
        tab !== selected &&
        tab.linkedBrowser.currentURI.spec === "about:blank"
      ) {
        await BrowserTestUtils.removeTab(tab);
      }
    }
  });
});

async function fixture(children) {
  const folder = await PlacesUtils.bookmarks.insert({
    parentGuid: PlacesUtils.bookmarks.unfiledGuid,
    type: PlacesUtils.bookmarks.TYPE_FOLDER,
    title: "Organization test",
  });
  await PlacesUtils.bookmarks.insertTree({ guid: folder.guid, children });
  registerCleanupFunction(async () => {
    await PlacesUtils.bookmarks.remove(folder.guid).catch(() => {});
    await PlacesTransactions.clearTransactionsHistory();
  });
  return folder;
}

async function ready(doc) {
  await TestUtils.waitForCondition(() => doc.body?.dataset.ready === "true");
}

async function refresh(doc, action) {
  doc.body.dataset.ready = "false";
  await action();
  await ready(doc);
}

async function openFilters(doc) {
  doc.getElementById("filters-panel").open = true;
  await TestUtils.waitForCondition(() => doc.getElementById("filter-domain"));
}

add_task(async function domains_dates_and_tags_combine_without_false_matches() {
  const start = new Date(2024, 2, 10);
  const end = new Date(2024, 2, 11);
  const folder = await fixture([
    { title: "At start", url: "https://example.org/start", dateAdded: start },
    {
      title: "At end",
      url: "https://example.org/end",
      dateAdded: new Date(end - 1),
    },
    { title: "Next day", url: "https://example.org/next", dateAdded: end },
    {
      title: "Previous day",
      url: "https://example.org/previous",
      dateAdded: new Date(start - 1),
    },
    {
      title: "Child domain",
      url: "https://docs.example.org/sub",
      dateAdded: start,
    },
    {
      title: "Suffix attack",
      url: "https://example.org.evil.invalid/",
      dateAdded: start,
    },
    {
      title: "User info",
      url: "https://example.org@evil.invalid/",
      dateAdded: start,
    },
    {
      title: "Path only",
      url: "https://evil.invalid/example.org",
      dateAdded: start,
    },
    { title: "IDN", url: "https://münich.example/", dateAdded: start },
    { title: "IPv6", url: "http://[::1]/", dateAdded: start },
  ]);
  const store = new MidoriBookmarksStore();
  const page = filters =>
    store.readPage({ folder: folder.guid, filters, order: "oldest" });
  Assert.equal((await page({ domain: "EXAMPLE.ORG" })).items.length, 5);
  Assert.equal(
    (await page({ domain: "example.org", subdomains: false })).items.length,
    4
  );
  Assert.equal((await page({ domain: "münich.example" })).items.length, 1);
  Assert.equal((await page({ domain: "[::1]" })).items.length, 1);
  const dates = { from: "2024-03-10", to: "2024-03-10" };
  const dated = await page({
    ...dates,
    domain: "example.org",
    subdomains: false,
  });
  Assert.deepEqual(
    dated.items.map(item => item.title),
    ["At start", "At end"],
    "Both local day boundaries are correct, including DST days"
  );
  PlacesUtils.tagging.tagURI(Services.io.newURI("https://example.org/start"), [
    "Work",
    "Research",
  ]);
  PlacesUtils.tagging.tagURI(Services.io.newURI("https://example.org/end"), [
    "Work",
  ]);
  const filtered = await page({
    ...dates,
    domain: "example.org",
    tags: ["Work", "Research"],
  });
  Assert.equal(
    filtered.items.length,
    1,
    "Tags use AND and combine with domain and dates"
  );
  Assert.equal(filtered.items[0].title, "At start");
  Assert.equal(
    (
      await store.readPage({
        folder: folder.guid,
        query: "At start",
        filters: { tags: ["Work"] },
      })
    ).items.length,
    1
  );
  for (const filters of [
    { domain: "https://example.org" },
    { domain: "user@example.org" },
    { domain: "example.org/path" },
    { from: "2024-03-11", to: "2024-03-10" },
    { from: "2024-02-30" },
    { tags: Array(21).fill("x") },
  ]) {
    await Assert.rejects(
      page(filters),
      /invalid_/,
      "Invalid filters fail before executing SQL"
    );
  }
});

add_task(async function tag_edits_merge_delete_and_undo_preserve_bookmarks() {
  const folder = await fixture([
    { title: "First copy", url: "https://tags.example/one" },
    { title: "Second copy", url: "https://tags.example/one" },
    { title: "Different address", url: "https://tags.example/two" },
  ]);
  const store = new MidoriBookmarksStore();
  const guids = (await store.readPage({ folder: folder.guid })).items.map(
    item => item.guid
  );
  const uri = Services.io.newURI("https://tags.example/one");
  const other = Services.io.newURI("https://tags.example/two");
  PlacesUtils.tagging.tagURI(uri, ["Keep"]);
  await store.changeTags(guids, ["Batch", "Batch"]);
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), ["Batch", "Keep"]);
  await store.undo();
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), ["Keep"]);
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(other), []);
  await store.changeTags(guids, ["Batch"]);
  await store.changeTags(guids, ["Keep"], true);
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), ["Batch"]);
  await store.undo();
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), ["Batch", "Keep"]);
  await store.renameTag("Batch", "Keep");
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), ["Keep"]);
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(other), ["Keep"]);
  await store.undo();
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), ["Batch", "Keep"]);
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(other), ["Batch"]);
  await store.removeTag("Batch");
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), ["Keep"]);
  Assert.equal(
    (await store.readPage({ folder: folder.guid })).items.length,
    3,
    "Deleting a tag retains every bookmark"
  );
  await store.undo();
  Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(other), ["Batch"]);
  await Assert.rejects(store.changeTags(guids, []), /invalid_query/);
});

add_task(async function tag_catalog_is_paged_and_escapes_wildcards() {
  await fixture([{ title: "Catalog", url: "https://catalog.example/" }]);
  PlacesUtils.tagging.tagURI(Services.io.newURI("https://catalog.example/"), [
    ...Array.from(
      { length: 205 },
      (_, i) => `Catalog ${String(i).padStart(3, "0")}`
    ),
    "Catalog 100%_",
  ]);
  const store = new MidoriBookmarksStore();
  const first = await store.readTags({ query: "Catalog " });
  const second = await store.readTags({ query: "Catalog ", offset: 100 });
  const last = await store.readTags({ query: "Catalog ", offset: 200 });
  Assert.equal(first.tags.length, 100);
  Assert.ok(first.hasMore);
  Assert.equal(last.tags.length, 6);
  Assert.ok(!last.hasMore);
  Assert.equal(
    new Set([...first.tags, ...second.tags, ...last.tags]).size,
    206
  );
  Assert.deepEqual((await store.readTags({ query: "100%_" })).tags, [
    "Catalog 100%_",
  ]);
});

add_task(
  async function ui_coalesces_search_restores_state_and_keeps_private_queries_private() {
    Services.prefs.setStringPref(viewPref, "");
    const folder = await fixture([
      { title: "Find this", url: "https://restore.example/one" },
      { title: "Other", url: "https://elsewhere.example/two" },
    ]);
    const original = MidoriBookmarksStore.prototype.readPage;
    const originalTags = MidoriBookmarksStore.prototype.readTags;
    let reads = 0;
    let tagReads = 0;
    let holdNext;
    let active = 0;
    let peak = 0;
    MidoriBookmarksStore.prototype.readPage = async function (...args) {
      reads++;
      peak = Math.max(peak, ++active);
      try {
        if (holdNext) {
          const gate = holdNext;
          holdNext = null;
          await gate;
        }
        return await original.apply(this, args);
      } finally {
        active--;
      }
    };
    MidoriBookmarksStore.prototype.readTags = function (...args) {
      tagReads++;
      return originalTags.apply(this, args);
    };
    try {
      await BrowserTestUtils.withNewTab(
        { gBrowser, url: `about:bookmarks#${folder.guid}` },
        async browser => {
          const doc = browser.contentDocument;
          await ready(doc);
          Assert.equal(
            doc.getElementById("tags-dialog"),
            null,
            "Tag dialogs are allocated only on demand"
          );
          reads = 0;
          await refresh(doc, async () => {
            for (const value of ["F", "Fi", "Find", "Find this"]) {
              doc.getElementById("search").value = value;
              doc.getElementById("search").dispatchEvent(new Event("input"));
            }
          });
          Assert.equal(
            reads,
            1,
            "A typing burst executes only its final query"
          );
          Assert.equal(doc.querySelectorAll(".bookmark-row").length, 1);
          Assert.equal(
            tagReads,
            0,
            "Opening and searching never load the tag catalog"
          );
          reads = 0;
          let release;
          holdNext = new Promise(resolve => {
            release = resolve;
          });
          doc.getElementById("search").value = "Other";
          doc.getElementById("search").dispatchEvent(new Event("input"));
          await TestUtils.waitForCondition(
            () => reads === 1,
            "The previous query is in flight"
          );
          await refresh(doc, () => {
            for (const value of ["F", "Find", "Find this"]) {
              doc.getElementById("search").value = value;
              doc.getElementById("search").dispatchEvent(new Event("input"));
            }
            release();
          });
          Assert.equal(
            reads,
            2,
            "In-flight work is followed only by the latest query"
          );
          Assert.equal(peak, 1, "Queries never overlap");
          Assert.equal(
            doc.querySelector(".bookmark-row .item-title").textContent,
            "Find thishttps://restore.example/one"
          );
          await refresh(doc, () => {
            doc.getElementById("search").value = "Find this!";
            doc.getElementById("search").dispatchEvent(new Event("input"));
          });
          Assert.equal(doc.querySelectorAll(".bookmark-row").length, 0);
          let added;
          await refresh(doc, async () => {
            added = await PlacesUtils.bookmarks.insert({
              parentGuid: folder.guid,
              title: "Find this!",
              url: "https://restore.example/added",
            });
          });
          Assert.equal(
            doc.querySelectorAll(".bookmark-row").length,
            1,
            "External changes invalidate even an empty refinement"
          );
          await refresh(doc, () => {
            doc.getElementById("search").value = "Find this";
            doc.getElementById("search").dispatchEvent(new Event("input"));
          });
          Assert.equal(
            doc.querySelectorAll(".bookmark-row").length,
            2,
            "Shortening a query restores matches outside its previous candidates"
          );
          await refresh(doc, () => PlacesUtils.bookmarks.remove(added.guid));
          await openFilters(doc);
          doc.getElementById("filter-domain").value = "restore.example";
          await refresh(doc, () =>
            doc.getElementById("filters-form").requestSubmit()
          );
          Assert.equal(doc.querySelectorAll(".bookmark-row").length, 1);
          await refresh(doc, () => doc.getElementById("search-folder").click());
          doc.getElementById("sort").value = "title";
          await refresh(doc, () =>
            doc.getElementById("sort").dispatchEvent(new Event("change"))
          );
          reads = 0;
          await new Promise(resolve => setTimeout(resolve, 300));
          Assert.equal(reads, 0, "The idle page does no database work");
          if (Services.env.get("MIDORI_BOOKMARK_ORGANIZATION_SCREENSHOT")) {
            await new Promise(resolve =>
              doc.defaultView.requestAnimationFrame(resolve)
            );
            const canvas = SpecialPowers.snapshotWindow(doc.defaultView);
            const blob = await new Promise(resolve =>
              canvas.toBlob(resolve, "image/png")
            );
            await IOUtils.write(
              Services.env.get("MIDORI_BOOKMARK_ORGANIZATION_SCREENSHOT"),
              new Uint8Array(await blob.arrayBuffer())
            );
          }
        }
      );
      await BrowserTestUtils.withNewTab(
        { gBrowser, url: "about:bookmarks" },
        async browser => {
          const doc = browser.contentDocument;
          await ready(doc);
          Assert.equal(doc.getElementById("search").value, "Find this");
          Assert.equal(
            doc.getElementById("filter-domain").value,
            "restore.example"
          );
          Assert.equal(doc.getElementById("sort").value, "title");
          Assert.ok(doc.getElementById("search-folder").checked);
          Assert.equal(
            doc.querySelector("#breadcrumbs [aria-current]").dataset.folder,
            folder.guid
          );
        }
      );
      const before = Services.prefs.getStringPref(viewPref);
      const win = await BrowserTestUtils.openNewBrowserWindow({
        private: true,
      });
      try {
        await BrowserTestUtils.withNewTab(
          { gBrowser: win.gBrowser, url: "about:bookmarks" },
          async browser => {
            const doc = browser.contentDocument;
            await ready(doc);
            Assert.equal(
              doc.getElementById("search").value,
              "",
              "Private windows do not restore normal queries"
            );
            await refresh(doc, () => {
              doc.getElementById("search").value = "private query";
              doc.getElementById("search").dispatchEvent(new Event("input"));
            });
          }
        );
      } finally {
        await BrowserTestUtils.closeWindow(win);
      }
      Assert.equal(
        Services.prefs.getStringPref(viewPref),
        before,
        "Private searches are never persisted"
      );
    } finally {
      MidoriBookmarksStore.prototype.readPage = original;
      MidoriBookmarksStore.prototype.readTags = originalTags;
      Services.prefs.setStringPref(viewPref, "");
    }
  }
);

add_task(
  async function invalid_saved_folder_falls_back_and_ui_tag_operations_work() {
    Services.prefs.setStringPref(
      viewPref,
      JSON.stringify({
        version: 1,
        folder: "missing_____",
        query: "",
        order: "title",
        filters: {},
      })
    );
    await BrowserTestUtils.withNewTab(
      { gBrowser, url: "about:bookmarks" },
      async browser => {
        await ready(browser.contentDocument);
        Assert.equal(
          browser.contentDocument.querySelector("#breadcrumbs [aria-current]")
            .dataset.folder,
          "all"
        );
      }
    );
    Services.prefs.setStringPref(viewPref, "");
    const folder = await fixture([
      { title: "Tag UI", url: "https://tag-ui.example/" },
    ]);
    await BrowserTestUtils.withNewTab(
      { gBrowser, url: `about:bookmarks#${folder.guid}` },
      async browser => {
        const doc = browser.contentDocument;
        await ready(doc);
        const first = doc.querySelector(
          ".bookmark-row [data-action='details']"
        );
        first.scrollIntoView({ block: "nearest" });
        first.click();
        await TestUtils.waitForCondition(
          () => !doc.getElementById("tag-selection").disabled
        );
        doc.getElementById("tag-selection").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("tag-selection-dialog")?.open
        );
        doc.getElementById("bulk-tags").value = "UI unique tag";
        await refresh(doc, () =>
          doc.getElementById("tag-selection-form").requestSubmit()
        );
        await TestUtils.waitForCondition(
          () => !doc.getElementById("tag-selection-dialog")?.open
        );
        const uri = Services.io.newURI("https://tag-ui.example/");
        Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), [
          "UI unique tag",
        ]);
        doc.getElementById("manage-tags").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("tags-dialog")?.open
        );
        doc.getElementById("tag-search").value = "UI ";
        doc.getElementById("tag-search").dispatchEvent(new Event("input"));
        await TestUtils.waitForCondition(() =>
          doc.querySelector("#tag-list [data-tag='UI unique tag']")
        );
        doc.querySelector("#tag-list [data-tag='UI unique tag']").click();
        doc.getElementById("rename-tag").value = "UI renamed tag";
        doc.getElementById("rename-tag-form").requestSubmit();
        await TestUtils.waitForCondition(
          () => doc.getElementById("confirm-dialog")?.open
        );
        await refresh(doc, () => doc.getElementById("confirm-accept").click());
        await TestUtils.waitForCondition(() =>
          doc.querySelector("#tag-list [data-tag='UI renamed tag']")
        );
        doc.querySelector("#tag-list [data-tag='UI renamed tag']").click();
        doc.getElementById("delete-tag").scrollIntoView({ block: "nearest" });
        doc.getElementById("delete-tag").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("confirm-dialog")?.open
        );
        await refresh(doc, () => doc.getElementById("confirm-accept").click());
        Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), []);
        doc.getElementById("tags-dialog").close();
        await refresh(doc, () => doc.getElementById("undo").click());
        Assert.deepEqual(PlacesUtils.tagging.getTagsForURI(uri), [
          "UI renamed tag",
        ]);
        doc.getElementById("manage-tags").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("tags-dialog")?.open
        );
        doc.getElementById("tag-search").value = "UI ";
        doc.getElementById("tag-search").dispatchEvent(new Event("input"));
        await TestUtils.waitForCondition(() =>
          doc.querySelector("#tag-list [data-tag='UI renamed tag']")
        );
        doc.querySelector("#tag-list [data-tag='UI renamed tag']").click();
        doc.getElementById("show-tag").scrollIntoView({ block: "nearest" });
        await refresh(doc, () => doc.getElementById("show-tag").click());
        Assert.equal(doc.getElementById("filter-tags").value, "UI renamed tag");
        Assert.equal(doc.querySelectorAll(".bookmark-row").length, 1);
      }
    );
    Services.prefs.setStringPref(viewPref, "");
  }
);

add_task(async function hidden_tag_catalog_stops_reading() {
  Services.prefs.setStringPref(viewPref, "");
  const folder = await fixture([
    { title: "Hidden tags", url: "https://hidden-tags.example/" },
  ]);
  const original = MidoriBookmarksStore.prototype.readTags;
  let reads = 0;
  MidoriBookmarksStore.prototype.readTags = function (...args) {
    reads++;
    return original.apply(this, args);
  };
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    `about:bookmarks#${folder.guid}`
  );
  let other;
  try {
    const doc = tab.linkedBrowser.contentDocument;
    await ready(doc);
    Assert.equal(reads, 0, "The catalog is not loaded before it is requested");
    doc.getElementById("manage-tags").click();
    await TestUtils.waitForCondition(() =>
      doc.querySelector("#tag-list button")
    );
    Assert.equal(
      doc.querySelectorAll("#tag-list button").length,
      100,
      "The tag dialog also stays bounded"
    );
    other = await BrowserTestUtils.openNewForegroundTab(
      gBrowser,
      "about:blank"
    );
    await TestUtils.waitForCondition(() => doc.hidden);
    reads = 0;
    PlacesUtils.tagging.tagURI(
      Services.io.newURI("https://hidden-tags.example/"),
      ["While hidden"]
    );
    await new Promise(resolve => setTimeout(resolve, 250));
    Assert.equal(reads, 0, "Hidden dialogs do no catalog reads");
    await BrowserTestUtils.switchTab(gBrowser, tab);
    await ready(doc);
    await TestUtils.waitForCondition(() => reads === 1);
    doc.getElementById("tags-dialog").close();
    await BrowserTestUtils.removeTab(tab);
    reads = 0;
    PlacesUtils.tagging.tagURI(
      Services.io.newURI("https://hidden-tags.example/"),
      ["After close"]
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    Assert.equal(reads, 0, "Closed dialogs release their observers and timers");
  } finally {
    MidoriBookmarksStore.prototype.readTags = original;
    if (!tab.closing) {
      await BrowserTestUtils.removeTab(tab);
    }
    if (other) {
      await BrowserTestUtils.removeTab(other);
    }
    Services.prefs.setStringPref(viewPref, "");
  }
});
