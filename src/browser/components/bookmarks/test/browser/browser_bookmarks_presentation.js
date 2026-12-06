/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { MidoriBookmarksStore } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBookmarksStore.sys.mjs"
);

async function ready(doc) {
  await TestUtils.waitForCondition(() => doc.body?.dataset.ready === "true");
}

async function capture(doc, name) {
  const directory = Services.env.get(
    "MIDORI_BOOKMARK_PRESENTATION_SCREENSHOTS"
  );
  if (!directory) {
    return;
  }
  await doc.l10n.ready;
  await new Promise(resolve =>
    doc.defaultView.requestAnimationFrame(() =>
      doc.defaultView.requestAnimationFrame(resolve)
    )
  );
  const canvas = SpecialPowers.snapshotWindow(doc.defaultView);
  const blob = await new Promise(resolve =>
    canvas.toBlob(resolve, "image/png")
  );
  await IOUtils.write(
    PathUtils.join(directory, name + ".png"),
    new Uint8Array(await blob.arrayBuffer())
  );
}

add_task(
  async function test_presentations_keep_drafts_and_do_not_repeat_queries() {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["midori.bookmarks.cards", false],
        ["midori.bookmarks.viewState", ""],
      ],
    });
    const folder = await PlacesUtils.bookmarks.insert({
      parentGuid: PlacesUtils.bookmarks.unfiledGuid,
      type: PlacesUtils.bookmarks.TYPE_FOLDER,
      title: "Desarrollo",
    });
    await PlacesUtils.bookmarks.insertTree({
      guid: folder.guid,
      children: [
        [
          "JavaScript — MDN Web Docs",
          "https://developer.mozilla.org/es/docs/Web/JavaScript/",
        ],
        ["CSS — MDN Web Docs", "https://developer.mozilla.org/es/docs/Web/CSS"],
        [
          "Midori Desktop · repositorio",
          "https://github.com/goastian/midori-desktop",
        ],
        [
          "Documentación de Firefox",
          "https://firefox-source-docs.mozilla.org/",
        ],
        ["Searchfox · código de Mozilla", "https://searchfox.org/"],
        ["SQLite · documentación", "https://www.sqlite.org/docs.html"],
        ["The Rust Programming Language", "https://doc.rust-lang.org/book/"],
        ["HTML Living Standard", "https://html.spec.whatwg.org/"],
        ["Web Platform Tests", "https://web-platform-tests.org/"],
        ["ARIA Authoring Practices", "https://www.w3.org/WAI/ARIA/apg/"],
        ["Git · documentación", "https://git-scm.com/docs"],
        ["Rendimiento web", "https://web.dev/performance/"],
      ]
        .concat(
          Array.from({ length: 48 }, (_, index) => [
            `Referencia ${String(index).padStart(2, "0")}`,
            `https://example.com/reference/${index}`,
          ])
        )
        .map(([title, url]) => ({ title, url })),
    });
    const originalRead = MidoriBookmarksStore.prototype.readPage;
    let reads = 0;
    MidoriBookmarksStore.prototype.readPage = function (...args) {
      reads++;
      return originalRead.apply(this, args);
    };
    registerCleanupFunction(async () => {
      MidoriBookmarksStore.prototype.readPage = originalRead;
      await PlacesUtils.bookmarks.remove(folder.guid);
    });
    await BrowserTestUtils.withNewTab(
      { gBrowser, url: `about:bookmarks#${folder.guid}` },
      async browser => {
        const doc = browser.contentDocument;
        await ready(doc);
        Assert.equal(
          doc.body.dataset.presentation,
          "index",
          "Index is the default presentation"
        );
        Assert.equal(
          doc.getElementById("index-view").getAttribute("aria-pressed"),
          "true"
        );
        Assert.equal(
          doc.getElementById("details").childElementCount,
          0,
          "Opening Index does not allocate the unused editor"
        );
        Assert.ok(
          !doc.getElementById("confirm-dialog"),
          "Opening Index does not allocate unused dialogs"
        );
        Assert.equal(
          doc.querySelectorAll(
            'link[href$="bookmarksCollections.css"], link[href$="bookmarksDetails.css"], link[href$="bookmarksForms.css"]'
          ).length,
          0,
          "Optional styles are deferred until their presentation is needed"
        );
        const row = doc.querySelector(".bookmark-row");
        const guid = row.dataset.guid;
        const stableRow = row.nextElementSibling;
        const stableGuid = stableRow.dataset.guid;
        await capture(doc, "bookmarks-index");
        row.querySelector("[data-action=details]").click();
        await TestUtils.waitForCondition(
          () => !doc.getElementById("details").hidden
        );
        Assert.ok(
          doc.querySelector(".inline-editor #details"),
          "Index edits in the selected row"
        );
        Assert.ok(
          doc.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches
        );
        Assert.equal(
          doc.getAnimations().length,
          0,
          "Reduced motion does not run spatial animations"
        );
        await capture(doc, "bookmarks-index-editor");
        const field = doc.getElementById("detail-title");
        field.value = "Draft retained across presentations";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.focus();
        field.setSelectionRange(3, 8);
        const tabsBeforeEditing = gBrowser.tabs.length;
        doc
          .getElementById("detail-url")
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        Assert.equal(
          gBrowser.tabs.length,
          tabsBeforeEditing,
          "Double-clicking an editor field does not open its bookmark"
        );
        const beforeSwitch = reads;
        doc.getElementById("view").click();
        await TestUtils.waitForCondition(
          () => doc.body.dataset.presentation === "collections"
        );
        Assert.equal(doc.body.dataset.presentation, "collections");
        Assert.equal(doc.querySelectorAll(".cards .bookmark-row").length, 60);
        Assert.equal(
          doc.querySelectorAll(".index").length,
          0,
          "Only the active presentation retains rows"
        );
        Assert.equal(
          doc.getElementById("details").parentElement.className,
          "workspace",
          "Collections edits in a bottom tray"
        );
        Assert.equal(
          doc.activeElement,
          field,
          "Moving the editor preserves keyboard focus"
        );
        Assert.equal(
          field.selectionStart,
          3,
          "Moving the editor preserves its text selection"
        );
        Assert.equal(field.value, "Draft retained across presentations");
        Assert.equal(
          reads,
          beforeSwitch,
          "Switching presentation does not query Places"
        );
        doc.getElementById("index-view").click();
        Assert.equal(reads, beforeSwitch);
        Assert.equal(field.value, "Draft retained across presentations");
        Assert.ok(doc.querySelector(".inline-editor #details"));
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "a",
            ctrlKey: true,
            bubbles: true,
          })
        );
        Assert.ok(
          !doc.getElementById("select-page").checked,
          "Selecting text does not select the bookmark page"
        );
        doc.body.dataset.ready = "false";
        doc.getElementById("detail-form").requestSubmit();
        Assert.ok(
          field.readOnly,
          "Saving protects the draft while the write is pending"
        );
        await ready(doc);
        await TestUtils.waitForCondition(
          () => doc.getElementById("save").disabled
        );
        Assert.ok(
          !field.readOnly,
          "The editor becomes writable again after saving"
        );
        Assert.equal(
          (await PlacesUtils.bookmarks.fetch(guid)).title,
          field.value
        );
        doc.getElementById("close-details").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("details").hidden
        );
        Assert.equal(
          doc.activeElement.closest(".bookmark-row").dataset.guid,
          guid,
          "Closing returns focus to its bookmark"
        );
        const results = doc.getElementById("results");
        const heightBefore = results.scrollHeight;
        const keyboardRows = [
          ...doc.querySelectorAll(".index > .bookmark-row"),
        ];
        keyboardRows[0].querySelector("input").focus();
        for (const [index, keyboardRow] of keyboardRows.entries()) {
          Assert.equal(
            doc.activeElement,
            keyboardRow.querySelector("input"),
            "Keyboard reaches checkbox " + index
          );
          EventUtils.synthesizeKey("KEY_Tab", {}, doc.defaultView);
          Assert.equal(
            doc.activeElement,
            keyboardRow.querySelector("[data-action]"),
            "Keyboard reaches bookmark " + index
          );
          if (index < keyboardRows.length - 1) {
            EventUtils.synthesizeKey("KEY_Tab", {}, doc.defaultView);
          }
        }
        Assert.equal(
          results.scrollHeight,
          heightBefore,
          "Keyboard navigation does not shift the scrollbar"
        );
        await TestUtils.waitForCondition(
          () =>
            doc.activeElement.getBoundingClientRect().bottom <=
            results.getBoundingClientRect().bottom,
          "The final keyboard target is visible"
        );
        doc.activeElement.click();
        await TestUtils.waitForCondition(
          () => !doc.getElementById("details").hidden
        );
        Assert.lessOrEqual(
          doc.getElementById("details").getBoundingClientRect().bottom,
          results.getBoundingClientRect().bottom + 1,
          "Selecting at the bottom reveals the editor"
        );
        doc.getElementById("close-details").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("details").hidden
        );
        results.scrollTop = 0;
        const reusable = doc.querySelector(`[data-guid='${stableGuid}']`);
        doc.body.dataset.ready = "false";
        doc.getElementById("sort").value = "title";
        doc.getElementById("sort").dispatchEvent(new Event("change"));
        await ready(doc);
        Assert.equal(
          doc.querySelector(`[data-guid='${stableGuid}']`),
          reusable,
          "Sorting reuses unchanged rows"
        );
        doc.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "k",
            ctrlKey: true,
            bubbles: true,
          })
        );
        Assert.equal(
          doc.activeElement.id,
          "search",
          "Control K focuses search"
        );
        const beforeIdle = reads;
        await new Promise(resolve =>
          doc.defaultView.requestIdleCallback(resolve)
        );
        Assert.equal(
          reads,
          beforeIdle,
          "Idle presentations do not issue queries"
        );
        Assert.ok(
          [...doc.images].every(image =>
            /^(page-icon:|chrome:)/.test(image.src)
          ),
          "Presentation images only use local browser resources"
        );
        doc.getElementById("view").click();
        await TestUtils.waitForCondition(
          () => doc.body.dataset.presentation === "collections"
        );
        doc.querySelector(".bookmark-row [data-action=details]").click();
        await TestUtils.waitForCondition(
          () => !doc.getElementById("details").hidden
        );
        await capture(doc, "bookmarks-collections");
        if (Services.env.get("MIDORI_BOOKMARK_PRESENTATION_SCREENSHOTS")) {
          try {
            doc.documentElement.style.colorScheme = "dark";
            await capture(doc, "bookmarks-collections-dark");
          } finally {
            doc.documentElement.style.removeProperty("color-scheme");
          }
          doc.getElementById("new-bookmark").click();
          await TestUtils.waitForCondition(
            () => doc.getElementById("create-dialog")?.open
          );
          await capture(doc, "bookmarks-dialog");
          doc.getElementById("create-dialog").close();
        }
        await SpecialPowers.pushPrefEnv({
          set: [["browser.display.document_color_use", 2]],
        });
        try {
          await TestUtils.waitForCondition(
            () => doc.defaultView.matchMedia("(forced-colors: active)").matches
          );
          EventUtils.synthesizeKey("KEY_Tab", {}, doc.defaultView);
          const currentFolder = doc.querySelector(
            "#folders [aria-current=page]"
          );
          currentFolder.focus();
          await TestUtils.waitForCondition(() =>
            currentFolder.matches(":focus-visible")
          );
          Assert.equal(
            doc.defaultView.getComputedStyle(currentFolder).outlineWidth,
            "2px",
            "Keyboard focus stays distinct from selection in forced colors"
          );
          await capture(doc, "bookmarks-collections-contrast");
        } finally {
          await SpecialPowers.popPrefEnv();
        }
        const outerWidth = window.outerWidth;
        const outerHeight = window.outerHeight;
        try {
          window.resizeTo(760, 860);
          await TestUtils.waitForCondition(
            () => doc.defaultView.innerWidth <= 780
          );
          Assert.lessOrEqual(
            doc.documentElement.scrollWidth,
            doc.defaultView.innerWidth,
            "Collections fits a narrow window"
          );
          doc.getElementById("index-view").click();
          Assert.lessOrEqual(
            doc.documentElement.scrollWidth,
            doc.defaultView.innerWidth,
            "Index and its editor fit a narrow window"
          );
          Assert.equal(
            doc.defaultView.getComputedStyle(doc.querySelector(".item-parent"))
              .display,
            "none",
            "Compact Index gives the name and address more room"
          );
        } finally {
          window.resizeTo(outerWidth, outerHeight);
          await TestUtils.waitForCondition(
            () => doc.defaultView.innerWidth > 780
          );
        }
        await SpecialPowers.pushPrefEnv({
          set: [["ui.prefersReducedMotion", 0]],
        });
        doc.getElementById("close-details").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("details").hidden
        );
        doc.querySelector(".bookmark-row [data-action=details]").click();
        await TestUtils.waitForCondition(
          () => !doc.getElementById("details").hidden
        );
        Assert.ok(
          doc.defaultView
            .getComputedStyle(doc.getElementById("details"))
            .transitionProperty.includes("opacity"),
          "Normal motion enables a brief editor reveal"
        );
        Assert.ok(
          doc
            .getAnimations()
            .every(
              animation => animation.effect.getTiming().iterations !== Infinity
            ),
          "No interaction starts an endless animation"
        );
        await SpecialPowers.popPrefEnv();
        const removedGuid = doc.querySelector(".bookmark-row.selected").dataset
          .guid;
        field.value = "Draft kept after an external deletion";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        doc.body.dataset.ready = "false";
        await PlacesUtils.bookmarks.remove(removedGuid);
        await ready(doc);
        Assert.equal(field.value, "Draft kept after an external deletion");
        Assert.equal(
          doc.getElementById("details").parentElement.className,
          "workspace",
          "A draft remains visible when its row leaves the results"
        );
        await doc.l10n.translateElements([
          doc.getElementById("detail-message"),
        ]);
        Assert.greater(
          doc.getElementById("detail-message").textContent.length,
          0,
          "The retained draft has an explanation"
        );
        doc.getElementById("close-details").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("confirm-dialog")?.open
        );
        doc.querySelector("#confirm-dialog [value=cancel]").click();
        Assert.ok(
          !doc.getElementById("details").hidden,
          "Cancelling keeps the detached draft"
        );
        doc.getElementById("close-details").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("confirm-dialog")?.open
        );
        doc.getElementById("confirm-accept").click();
        await TestUtils.waitForCondition(
          () => doc.getElementById("details").hidden
        );
        Assert.equal(
          doc.activeElement.id,
          "search",
          "Closing a draft without a visible row returns to search"
        );
      }
    );
  }
);

add_task(
  async function test_private_presentation_does_not_change_the_normal_profile() {
    await SpecialPowers.pushPrefEnv({
      set: [["midori.bookmarks.cards", false]],
    });
    const privateWindow = await BrowserTestUtils.openNewBrowserWindow({
      private: true,
    });
    try {
      await BrowserTestUtils.withNewTab(
        { gBrowser: privateWindow.gBrowser, url: "about:bookmarks" },
        async browser => {
          const doc = browser.contentDocument;
          await ready(doc);
          doc.getElementById("view").click();
          await TestUtils.waitForCondition(
            () => doc.body.dataset.presentation === "collections"
          );
          Assert.equal(doc.body.dataset.presentation, "collections");
          Assert.equal(
            Services.prefs.getBoolPref("midori.bookmarks.cards"),
            false,
            "Private presentation changes do not persist in the profile"
          );
        }
      );
    } finally {
      await BrowserTestUtils.closeWindow(privateWindow);
    }
  }
);
