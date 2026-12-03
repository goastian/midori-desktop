/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const TEST_URL =
  "https://example.com/browser/browser/components/blocker/test/browser/file_cosmetic_native_styles.html";

add_setup(function setup() {
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1) {
      await BrowserTestUtils.removeTab(gBrowser.tabs.at(-1));
    }
  });
});

add_task(
  async function test_native_styles_apply_to_future_content_and_restore() {
    await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
      await SpecialPowers.spawn(browser, [], () => {
        const { MidoriBlockerChild } = ChromeUtils.importESModule(
          "resource:///modules/MidoriBlockerChild.sys.mjs"
        );
        const receiver = { document: content.document, contentWindow: content };
        Object.setPrototypeOf(receiver, MidoriBlockerChild.prototype);
        const rules = [
          { selector: [{ type: "css-selector", arg: ".native-hide" }] },
          {
            selector: [{ type: "css-selector", arg: "body" }],
            action: { type: "style", arg: "overflow: auto !important" },
          },
        ];
        try {
          receiver._setupProceduralActions(rules);
          Assert.equal(
            receiver._proceduralActions.length,
            0,
            "CSS rules need no JavaScript scan"
          );
          Assert.ok(
            !receiver._proceduralObserver,
            "CSS rules need no mutation observer"
          );
          Assert.equal(
            content.getComputedStyle(content.document.body).overflow,
            "auto"
          );
          const overlay = content.document.querySelector(".native-hide");
          Assert.equal(
            content.getComputedStyle(overlay).display,
            "none",
            "User CSS overrides author inline important styles"
          );
          Assert.equal(
            overlay.style.display,
            "block",
            "The page's inline styles stay intact"
          );
          const later = content.document.createElement("div");
          later.className = "native-hide";
          content.document.body.append(later);
          Assert.equal(
            content.getComputedStyle(later).display,
            "none",
            "New content is filtered before waiting for a timer"
          );
          Assert.notEqual(
            content.getComputedStyle(content.document.getElementById("article"))
              .display,
            "none"
          );
          receiver._clearCosmeticSelectors();
          Assert.equal(
            content.getComputedStyle(overlay).display,
            "block",
            "Clearing filtering removes the user sheet"
          );
          Assert.equal(
            content.getComputedStyle(content.document.body).overflow,
            "hidden"
          );
          receiver._setupProceduralActions(rules);
          receiver._setupProceduralActions([]);
          Assert.equal(
            content.getComputedStyle(later).display,
            "block",
            "Replacing the rules removes the old sheet"
          );
        } finally {
          receiver._teardownProceduralActionObserver();
        }
      });
    });
  }
);

add_task(async function test_text_rules_keep_the_procedural_path() {
  await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      const { MidoriBlockerChild } = ChromeUtils.importESModule(
        "resource:///modules/MidoriBlockerChild.sys.mjs"
      );
      const receiver = { document: content.document, contentWindow: content };
      Object.setPrototypeOf(receiver, MidoriBlockerChild.prototype);
      try {
        receiver._setupProceduralActions([
          { selector: [{ type: "css-selector", arg: ".native-hide" }] },
          {
            selector: [
              { type: "css-selector", arg: "#procedural" },
              { type: "has-text", arg: "Sponsored" },
            ],
          },
        ]);
        Assert.equal(receiver._proceduralActions.length, 1);
        Assert.ok(receiver._proceduralObserver);
        Assert.equal(
          content.getComputedStyle(
            content.document.getElementById("procedural")
          ).display,
          "none"
        );
      } finally {
        receiver._teardownProceduralActionObserver();
      }
    });
  });
});

add_task(async function test_incompatible_styles_keep_the_procedural_path() {
  await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      const { MidoriBlockerChild } = ChromeUtils.importESModule(
        "resource:///modules/MidoriBlockerChild.sys.mjs"
      );
      const receiver = { document: content.document, contentWindow: content };
      Object.setPrototypeOf(receiver, MidoriBlockerChild.prototype);
      for (const declarations of ["", "opacity: 1", "background: url(test)"]) {
        Assert.equal(
          receiver._proceduralStyleRule({
            selector: [{ type: "css-selector", arg: ".native-hide" }],
            action: { type: "style", arg: declarations },
          }),
          null,
          "Only supported important declarations become user CSS"
        );
      }
      receiver._loadProceduralStyles = () => false;
      try {
        receiver._setupProceduralActions([
          { selector: [{ type: "css-selector", arg: ".native-hide" }] },
        ]);
        Assert.equal(receiver._proceduralActions.length, 1);
        Assert.ok(receiver._proceduralObserver);
        Assert.equal(
          content.getComputedStyle(
            content.document.querySelector(".native-hide")
          ).display,
          "none",
          "A failed stylesheet load preserves filtering"
        );
      } finally {
        receiver._teardownProceduralActionObserver();
      }
    });
  });
});

add_task(async function test_hiding_is_not_delayed_by_scriptlet_compilation() {
  await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
    await SpecialPowers.spawn(browser, [], async () => {
      const { MidoriBlockerChild } = ChromeUtils.importESModule(
        "resource:///modules/MidoriBlockerChild.sys.mjs"
      );
      const receiver = {
        document: content.document,
        contentWindow: content,
        async sendQuery() {
          return {
            hideSelectors: ["#early"],
            injectedScript: "probe()",
            generichide: true,
          };
        },
        async _injectEarlyScriptlet(resources) {
          Assert.equal(
            content.getComputedStyle(content.document.getElementById("early"))
              .display,
            "none",
            "Static CSS is applied before compilation is awaited"
          );
          return { ...resources, injectedScript: "" };
        },
      };
      Object.setPrototypeOf(receiver, MidoriBlockerChild.prototype);
      try {
        await receiver._onDOMWindowCreatedInner({});
        Assert.ok(
          !receiver._resourceRetryTimeout,
          "Applying early CSS does not schedule a spurious empty-resource retry"
        );
        Assert.equal(
          content.getComputedStyle(content.document.getElementById("early"))
            .display,
          "none"
        );
      } finally {
        receiver._teardownProceduralActionObserver();
        receiver._clearCosmeticSelectors();
        receiver._clearResourceRetryTimeout();
      }
    });
  });
});
