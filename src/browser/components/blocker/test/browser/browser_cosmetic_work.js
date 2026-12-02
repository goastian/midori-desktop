/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

const { MidoriBlockerChild } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBlockerChild.sys.mjs"
);
const { MidoriBlockerParent } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBlockerParent.sys.mjs"
);
const { MidoriBlockerService } = ChromeUtils.importESModule(
  "resource:///modules/MidoriBlockerService.sys.mjs"
);

function createReceiver() {
  const doc = document.implementation.createHTMLDocument("Cosmetic filters");
  const timers = new Map();
  const queries = [];
  let nextTimer = 0;
  const receiver = {
    document: doc,
    contentWindow: {
      MutationObserver: window.MutationObserver,
      setTimeout(callback, delay) {
        timers.set(++nextTimer, { callback, delay });
        return nextTimer;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
    _queryAndApplyNewSelectors(classes, ids) {
      if (classes.length || ids.length) {
        queries.push({ classes, ids });
      }
    },
  };
  Object.setPrototypeOf(receiver, MidoriBlockerChild.prototype);
  return {
    receiver,
    doc,
    timers,
    queries,
    flushTimer(delay) {
      for (const [id, timer] of timers) {
        if (timer.delay === delay) {
          timers.delete(id);
          timer.callback();
          return;
        }
      }
      throw new Error(`No timer scheduled for ${delay}ms`);
    },
  };
}

add_task(async function test_known_tokens_do_not_schedule_work() {
  const state = createReceiver();
  const { receiver, doc, timers, queries } = state;
  const element = doc.createElement("div");
  element.className = "known-class";
  element.id = "known-id";
  doc.body.append(element);
  try {
    receiver._setupGenericHideObserver([]);
    state.flushTimer(100);
    Assert.equal(queries.length, 1);
    element.className = "known-class";
    element.id = "known-id";
    await TestUtils.waitForTick();
    Assert.equal(timers.size, 0, "Known tokens do not wake another timer");
    element.classList.add("new-class");
    await TestUtils.waitForTick();
    Assert.equal(timers.size, 1, "New tokens still schedule generic filtering");
    state.flushTimer(250);
    Assert.deepEqual(queries[1], { classes: ["new-class"], ids: [] });
  } finally {
    receiver._teardownGenericHideObserver();
  }
});

add_task(async function test_initial_scan_and_mutations_share_tokens() {
  const state = createReceiver();
  const { receiver, doc, queries } = state;
  try {
    receiver._setupGenericHideObserver([]);
    const element = doc.createElement("div");
    element.className = "early-ad";
    doc.body.append(element);
    await TestUtils.waitForTick();
    state.flushTimer(100);
    state.flushTimer(250);
    Assert.deepEqual(
      queries,
      [{ classes: ["early-ad"], ids: [] }],
      "The initial scan does not repeat pending mutation queries"
    );
  } finally {
    receiver._teardownGenericHideObserver();
  }
});

add_task(function test_cosmetic_queries_respect_current_policy() {
  const hostname = "cosmetic-policy.example";
  const receiver = {
    browsingContext: null,
    _cosmeticUrl: `https://${hostname}/`,
  };
  const getSelectors = MidoriBlockerParent.prototype._getHiddenClassIdSelectors;
  const originalGetSelectors = MidoriBlockerService.getHiddenClassIdSelectors;
  const originalIsEnabled = MidoriBlockerService.isEnabled;
  MidoriBlockerService.isEnabled = () => true;
  MidoriBlockerService.getHiddenClassIdSelectors = () => [".ad"];
  try {
    Assert.deepEqual(getSelectors.call(receiver, {}), [".ad"]);
    MidoriBlockerService.allowSiteForSession(hostname);
    Assert.deepEqual(
      getSelectors.call(receiver, {}),
      [],
      "Current site exceptions apply"
    );
    MidoriBlockerService.removeSiteException(hostname);
    MidoriBlockerService.isEnabled = () => false;
    Assert.deepEqual(
      getSelectors.call(receiver, {}),
      [],
      "Disabling stops later queries"
    );
  } finally {
    MidoriBlockerService.removeSiteException(hostname);
    MidoriBlockerService.isEnabled = originalIsEnabled;
    MidoriBlockerService.getHiddenClassIdSelectors = originalGetSelectors;
  }
});
