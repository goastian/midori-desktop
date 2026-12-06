import assert from "node:assert/strict";
import fs from "node:fs/promises";
import process from "node:process";
import { Buffer } from "node:buffer";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const port = Number(process.argv[2] || 9443);
const output = process.argv[3] || "/tmp/bookmarks-design";
const imagePath = process.argv[4];
const proposal = process.argv[5] || "explorer";
assert.ok(["explorer", "search", "collections"].includes(proposal));
const expectedPath = fileURLToPath(
  new URL(
    proposal === "explorer" ? "bookmarks.html" : `${proposal}/bookmarks.html`,
    import.meta.url
  )
);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const target = targets.find(
  item => item.type === "page" && item.url.startsWith("file://" + expectedPath)
);
assert.ok(target, "Open the design in an isolated headless Chromium first");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});
let sequence = 0;
let assertions = 0;
const pending = new Map();
const listeners = new Map();
const errors = [];
const remoteRequests = [];
let commonChecks = false;
socket.addEventListener("message", event => {
  const data = JSON.parse(event.data);
  if (data.method === "Runtime.exceptionThrown") {
    errors.push(data.params.exceptionDetails.text);
  }
  if (
    data.method === "Network.requestWillBeSent" &&
    /^https?:/.test(data.params.request.url)
  ) {
    remoteRequests.push(data.params.request.url);
  }
  for (const listener of listeners.get(data.method) || []) {
    listener(data.params);
  }
  if (data.id) {
    const task = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) {
      task.reject(new Error(JSON.stringify(data.error)));
    } else {
      task.resolve(data.result);
    }
  }
});
function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
function once(method) {
  return new Promise(resolve => {
    const listener = value => {
      listeners.set(
        method,
        (listeners.get(method) || []).filter(item => item !== listener)
      );
      resolve(value);
    };
    listeners.set(method, [...(listeners.get(method) || []), listener]);
  });
}
async function evaluate(expression) {
  const result = await call("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    throw new Error(JSON.stringify(result.exceptionDetails));
  }
  return result.result.value;
}
async function reload() {
  const loaded = once("Page.loadEventFired");
  await call("Page.reload", { ignoreCache: true });
  await loaded;
  if (commonChecks) {
    await evaluate("document.getElementById('list-view').click()");
  }
}
async function waitFor(expression) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await evaluate(expression)) {
      return;
    }
    await delay(25);
  }
  throw new Error("Timed out: " + expression);
}
async function check(expression, message) {
  assert.equal(await evaluate(expression), true, message);
  assertions++;
}
async function click(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
}
async function capture(name) {
  await evaluate(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
  );
  const screenshot = await call("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await fs.writeFile(
    `${output}/${name}.png`,
    Buffer.from(screenshot.data, "base64")
  );
}
await fs.mkdir(output, { recursive: true });
await call("Page.enable");
await call("Page.bringToFront");
await call("Runtime.enable");
await call("Network.enable");
await call("Emulation.setDeviceMetricsOverride", {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});
const key = await evaluate("window.bookmarkPreview.storageKey");
const original = await evaluate(`localStorage.getItem(${JSON.stringify(key)})`);
try {
  await evaluate(`localStorage.removeItem(${JSON.stringify(key)})`);
  await call("Emulation.setTimezoneOverride", { timezoneId: "America/Bogota" });
  await reload();
  if (proposal === "search") {
    await check(
      "document.querySelectorAll('#bookmark-rows tr[data-id]').length === 21 && !document.querySelector('.inline-editor')",
      "Index opens the complete library without an editor"
    );
    await capture("bookmarks-search");
    await click("[data-select='mdn-js']");
    await evaluate(
      "document.querySelector('#bookmark-rows tr[data-id=mdn-js]').scrollIntoView({block: 'start'})"
    );
    await check(
      "document.querySelector('.inline-editor #inspector') !== null && getComputedStyle(document.getElementById('inspector')).display !== 'none'",
      "Index edits the selected bookmark inside its row"
    );
    await capture("bookmarks-search-edit");
    await click("#close-inspector");
    await check(
      "window.bookmarkPreview.snapshot().selected.length === 0 && !document.querySelector('.inline-editor')",
      "Closing the inline editor clears selection"
    );
    await click("#toggle-folders");
    await check(
      "document.getElementById('folder-pane').matches(':popover-open')",
      "Folder chooser is available on demand"
    );
    await click("#folder-pane [data-folder=development]");
  } else if (proposal === "collections") {
    await check(
      "document.querySelectorAll('#gallery .tile').length === 15",
      "Collections opens a visual folder"
    );
    await check(
      "document.getElementById('inspector').getBoundingClientRect().top >= document.querySelector('main').getBoundingClientRect().bottom - 1",
      "Collection editor is docked below the workspace"
    );
    await capture("bookmarks-collections-edit");
    await click("#close-inspector");
    await capture("bookmarks-collections");
    await click("#toggle-inspector");
  }
  commonChecks = true;
  await click("#list-view");
  await evaluate("window.bookmarkPreview.navigate('development')");
  await check(
    "document.querySelectorAll('#bookmark-rows tr[data-id]').length === 15",
    "Initial folder contents"
  );
  await check(
    "document.body.scrollWidth <= innerWidth",
    "Desktop fits its viewport"
  );
  await capture("bookmarks-list");
  await click("[data-select='mdn-js']");
  await check(
    "document.getElementById('detail-title').value.includes('JavaScript')",
    "Selection opens the inspector"
  );
  await check(
    "document.getElementById('detail-date').textContent.startsWith('27 ')",
    "Calendar dates do not shift to the previous day"
  );
  const description =
    '<img src=x onerror="window.unexpectedMarkup=true"> Nota conservada al recuperar.';
  await evaluate(
    `document.getElementById('detail-description').value = ${JSON.stringify(description)}; document.getElementById('detail-description').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('detail-form').requestSubmit()`
  );
  await check(
    `window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').description === ${JSON.stringify(description)}`,
    "Description saves as literal text"
  );
  await check(
    "window.unexpectedMarkup === undefined && !document.querySelector('.description img')",
    "Descriptions do not create markup"
  );
  await evaluate(
    "document.getElementById('detail-tags').value = 'javascript, muestra'; document.getElementById('detail-tags').dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('detail-form').requestSubmit()"
  );
  await check(
    "window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-copy').tags === 'javascript, muestra'",
    "Tags remain shared by address, as in Places"
  );
  if (imagePath) {
    const doc = await call("DOM.getDocument");
    const node = await call("DOM.querySelector", {
      nodeId: doc.root.nodeId,
      selector: "#image-file",
    });
    await call("DOM.setFileInputFiles", {
      nodeId: node.nodeId,
      files: [imagePath],
    });
    await waitFor(
      "!document.getElementById('save').disabled && document.getElementById('thumbnail-image').src.startsWith('data:image/webp')"
    );
    await evaluate("document.getElementById('detail-form').requestSubmit()");
    await check(
      "window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').thumbnail.startsWith('data:image/webp')",
      "Custom image is locally recoded"
    );
  }
  await click("#delete-selected");
  await check(
    "!!window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').deleted && !document.querySelector('#bookmark-rows [data-id=mdn-js]')",
    "Trashed bookmark leaves active list"
  );
  await reload();
  await check(
    "!!window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').deleted",
    "Sample trash survives reload"
  );
  await check(
    "window.bookmarkPreview.snapshot().selected.every(id => !window.bookmarkPreview.snapshot().items.find(item => item.id === id).deleted)",
    "Reload never selects an archived item in the active list"
  );
  await evaluate("window.bookmarkPreview.navigate('trash')");
  await click("[data-select='mdn-js']");
  await check(
    "document.getElementById('detail-description').disabled",
    "Trash inspector is read only"
  );
  await capture("bookmarks-trash");
  await click("#restore-selected");
  await check(
    `window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').description === ${JSON.stringify(description)} && !window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').deleted`,
    "Restore preserves the description"
  );
  if (imagePath) {
    await check(
      "window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').thumbnail.startsWith('data:image/webp')",
      "Restore preserves the custom image"
    );
  }
  await reload();
  await check(
    "!window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').deleted",
    "Restoration survives reload"
  );
  await evaluate("window.bookmarkPreview.navigate('duplicates')");
  await check(
    "document.querySelectorAll('.duplicate-group').length === 2",
    "Exact-address groups are visible"
  );
  await check(
    "document.body.classList.contains('hide-inspector')",
    "Review uses the available comparison space"
  );
  await capture("bookmarks-duplicates");
  await click(".duplicate-actions button");
  await check(
    "!window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').deleted && !!window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-copy').deleted",
    "Keep choice archives only the other copy"
  );
  await evaluate("window.bookmarkPreview.navigate('trash')");
  await click("[data-select='mdn-copy']");
  await click("#restore-selected");
  await evaluate("window.bookmarkPreview.navigate('duplicates')");
  await check(
    "document.querySelectorAll('.duplicate-group').length === 2",
    "Duplicate resolution can be reversed through the trash"
  );
  await evaluate("window.bookmarkPreview.navigate('development')");
  await evaluate("document.querySelector('[data-sort=title]').focus()");
  await click("[data-sort='title']");
  await check(
    "document.activeElement.dataset.sort === 'title' && document.querySelector('th[data-column=title]').getAttribute('aria-sort') === 'descending'",
    "Sorting preserves focus and announces its direction"
  );
  await evaluate(
    "document.getElementById('search').value = 'Searchfox'; document.getElementById('search').dispatchEvent(new Event('input'))"
  );
  await waitFor(
    "document.querySelectorAll('#bookmark-rows tr[data-id]').length === 1"
  );
  await check(
    "document.querySelector('#bookmark-rows .name-button').textContent.includes('Searchfox')",
    "Search filters the sample"
  );
  await evaluate(
    "document.getElementById('search').value = ''; document.getElementById('search').dispatchEvent(new Event('input'))"
  );
  await waitFor(
    "document.querySelectorAll('#bookmark-rows tr[data-id]').length === 15"
  );
  await evaluate(
    "document.querySelector('#bookmark-rows .name-button').focus()"
  );
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "k",
    code: "KeyK",
    modifiers: 2,
    windowsVirtualKeyCode: 75,
  });
  await check(
    "document.activeElement.id === 'search'",
    "Control K focuses search"
  );
  await click("[data-select='mdn-js']");
  await evaluate(
    "document.getElementById('detail-description').value = 'Borrador'; document.getElementById('detail-description').dispatchEvent(new Event('input', { bubbles: true }))"
  );
  await click("[data-folder='design']");
  await waitFor("document.getElementById('confirm-dialog').open");
  await click("#confirm-dialog [value='cancel']");
  await check(
    "window.bookmarkPreview.snapshot().folder === 'development' && document.getElementById('detail-description').value === 'Borrador'",
    "Cancelling navigation retains the draft"
  );
  await check(
    "document.body.scrollWidth <= innerWidth",
    "Interactions preserve the viewport"
  );
  if (proposal !== "explorer") {
    await evaluate("document.getElementById('detail-form').requestSubmit()");
    await evaluate("document.getElementById('move-folder').value = 'design'");
    await click("#move-selection");
    await check(
      "window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').folder === 'design'",
      "Moving bookmarks works without dragging"
    );
    await evaluate("window.bookmarkPreview.navigate('design');");
    await evaluate("window.bookmarkPreview.select('mdn-js')");
    await evaluate(
      "document.getElementById('move-folder').value = 'development'"
    );
    await click("#move-selection");
    if (proposal === "collections") {
      await evaluate("window.bookmarkPreview.navigate('development')");
      await click("#gallery-view");
      await evaluate(
        "{ const dataTransfer = new DataTransfer(); const tile = document.querySelector('[data-select=mdn-js]'); tile.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer })); document.querySelector('#folder-pane [data-folder=design]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer })); }"
      );
      await waitFor(
        "window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').folder === 'design'"
      );
      await check(
        "!window.bookmarkPreview.snapshot().items.find(item => item.id === 'mdn-js').deleted",
        "Dragging moves the item without deleting it"
      );
    }
  }
  await call("Emulation.setDeviceMetricsOverride", {
    width: 800,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await reload();
  await check(
    "document.body.scrollWidth <= innerWidth && document.body.classList.contains('hide-inspector') && document.body.classList.contains('hide-folders')",
    "Narrow windows retain a usable content area"
  );
  assert.deepEqual(errors, []);
  assertions++;
  assert.deepEqual(remoteRequests, []);
  assertions++;
  await fs.writeFile(
    `${output}/checks.json`,
    JSON.stringify(
      {
        assertions,
        errors,
        remoteRequests,
        browser: "Chromium headless; design fixture only",
        proposal,
      },
      null,
      2
    ) + "\n"
  );
  console.log(JSON.stringify({ assertions, errors, remoteRequests }));
} finally {
  commonChecks = false;
  if (original === null) {
    await evaluate(`localStorage.removeItem(${JSON.stringify(key)})`);
  } else {
    await evaluate(
      `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(original)})`
    );
  }
  await reload();
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await reload();
  await capture("bookmarks-list");
  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await capture("bookmarks-dark");
  await call("Emulation.setEmulatedMedia", { features: [] });
  await evaluate("window.bookmarkPreview.navigate('trash')");
  await capture("bookmarks-trash");
  await evaluate("window.bookmarkPreview.navigate('duplicates')");
  await capture("bookmarks-duplicates");
  await evaluate("window.bookmarkPreview.navigate('development')");
  socket.close();
}
