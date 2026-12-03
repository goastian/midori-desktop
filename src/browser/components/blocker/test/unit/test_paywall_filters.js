/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { ListCatalog } = ChromeUtils.importESModule(
  "resource:///modules/internal/ListCatalog.sys.mjs"
);
const { ListPreprocessor } = ChromeUtils.importESModule(
  "resource:///modules/internal/ListPreprocessor.sys.mjs"
);
const { Resources } = ChromeUtils.importESModule(
  "resource:///modules/internal/Resources.sys.mjs"
);

do_get_profile();

const PREF_ENABLED_LISTS = "midori.blocker.enabledLists";
const LIST_ID = "bypass-paywalls-clean";

add_task(async function test_paywall_subscription_is_default_and_bundled() {
  const original = Services.prefs.prefHasUserValue(PREF_ENABLED_LISTS)
    ? Services.prefs.getStringPref(PREF_ENABLED_LISTS)
    : null;
  try {
    Services.prefs.clearUserPref(PREF_ENABLED_LISTS);
    const entry = (await ListCatalog.getFilterListCatalog()).find(
      item => item.id === LIST_ID
    );
    Assert.ok(entry, "The paywall subscription is available");
    Assert.ok(entry.enabled, "Paywall filtering is enabled by default");
    Assert.ok(entry.defaultEnabled, "The default is independent of locale");
    Services.prefs.setStringPref(
      PREF_ENABLED_LISTS,
      JSON.stringify({ [LIST_ID]: false })
    );
    Assert.ok(
      !(await ListCatalog.getListDescriptors()).some(
        item => item.filename === "bpc-paywall-filter.txt"
      ),
      "Disabled subscriptions contribute no rules"
    );

    Services.prefs.setStringPref(
      PREF_ENABLED_LISTS,
      JSON.stringify({ [LIST_ID]: true })
    );
    const descriptor = (await ListCatalog.getListDescriptors()).find(
      item => item.filename === "bpc-paywall-filter.txt"
    );
    Assert.ok(descriptor?.bundledUrl, "The first activation works offline");
    const response = await fetch(descriptor.bundledUrl);
    Assert.ok(response.ok, "The fallback is packaged");
    const engine = Cc["@astian.org/midori-blocker-engine;1"].createInstance(
      Ci.nsIMidoriBlockerEngine
    );
    await engine.initFromListsAsync([
      ListPreprocessor.preprocessFilterListText(await response.text()),
    ]);
    await Resources.load(engine);
    Assert.equal(
      engine.checkRequestFast(
        "https://axate.io/paywall.js",
        "example.org",
        "axate.io",
        "script",
        "GET",
        true
      ),
      "B",
      "The real subscription blocks paywall scripts"
    );
    Assert.equal(
      engine.checkRequestFast(
        "https://axate.io/photo.jpg",
        "example.org",
        "axate.io",
        "image",
        "GET",
        true
      ),
      "",
      "Resource type restrictions preserve unrelated content"
    );
    const resources = JSON.parse(
      engine.getCosmeticResources("https://asia.nikkei.com/story")
    );
    Assert.ok(resources.hide_selectors.some(s => s.includes("div.tp-modal")));
    Assert.ok(
      resources.hide_selectors.some(s => s.includes("div.tp-backdrop"))
    );
    Assert.ok(resources.injected_script.includes("tp-modal-open"));
    const unrelated = JSON.parse(
      engine.getCosmeticResources("https://example.org/story")
    );
    Assert.ok(!unrelated.hide_selectors.some(s => s.includes("div.tp-modal")));

    Services.prefs.setStringPref(
      PREF_ENABLED_LISTS,
      JSON.stringify({ [LIST_ID]: false })
    );
    Assert.ok(
      !(await ListCatalog.getListDescriptors()).some(
        item => item.filename === descriptor.filename
      ),
      "Disabling removes the subscription from the next engine"
    );
  } finally {
    if (original === null) {
      Services.prefs.clearUserPref(PREF_ENABLED_LISTS);
    } else {
      Services.prefs.setStringPref(PREF_ENABLED_LISTS, original);
    }
  }
});
