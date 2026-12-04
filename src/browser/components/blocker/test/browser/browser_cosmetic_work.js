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

add_setup(function setup() {
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1) {
      await BrowserTestUtils.removeTab(gBrowser.tabs.at(-1));
    }
  });
});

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

add_task(function test_mutation_batches_do_not_rescan_covered_subtrees() {
  const { receiver, doc } = createReceiver();
  receiver._queriedClasses = new Set();
  receiver._queriedIds = new Set();
  const root = doc.createElement("section");
  root.className = "main";
  root.id = "container";
  let queries = 0;
  const querySelectorAll = root.querySelectorAll;
  function countedQuery(...args) {
    queries++;
    return querySelectorAll.apply(this, args);
  }
  root.querySelectorAll = countedQuery;
  const observer = new MutationObserver(() => {});
  observer.observe(doc.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "id"],
  });
  try {
    doc.body.append(root);
    for (let index = 0; index < 2000; index++) {
      const child = doc.createElement("div");
      child.className = "row shared";
      if (index === 0) {
        child.id = "first";
      }
      child.querySelectorAll = countedQuery;
      root.append(child);
    }
    root.lastElementChild.classList.add("late");
    const other = doc.createElement("section");
    other.className = "other";
    other.id = "other-root";
    other.querySelectorAll = countedQuery;
    doc.body.append(other);
    const records = observer.takeRecords();
    Assert.greater(records.length, 2000, "The batch contains nested additions");
    const delta = receiver._extractDeltaFromMutations(records);
    Assert.deepEqual(delta.classes, ["main", "row", "shared", "late", "other"]);
    Assert.deepEqual(delta.ids, ["container", "first", "other-root"]);
    Assert.equal(queries, 2, "Each independent subtree is scanned only once");
  } finally {
    observer.disconnect();
    doc.body.replaceChildren();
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
