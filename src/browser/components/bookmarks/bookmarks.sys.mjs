/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  BOOKMARK_PAGE_SIZE,
  BOOKMARK_ROOTS,
  MidoriBookmarksStore,
  normalizeBookmarkFilters,
} = ChromeUtils.importESModule(
  "resource:///modules/MidoriBookmarksStore.sys.mjs"
);

const store = new MidoriBookmarksStore();
const $ = id => document.getElementById(id);
const prefix = "midori-bookmarks-";
const text = (id, args) => document.l10n.formatValue(prefix + id, args);
const state = {
  folder: "all",
  query: "",
  scope: false,
  filters: normalizeBookmarkFilters(),
  lastSearch: null,
  offset: 0,
  order: "newest",
  cards: false,
  items: [],
  path: [],
  selected: new Set(),
  visible: new Set(),
  revision: 0,
  loading: false,
  mutating: false,
  dirty: false,
  original: null,
  alive: true,
};
let labels;
let unsubscribe;
let refreshTimer;
let refreshPage = false;
let searchTimer;
let bookmarkActions;
let actionsPromise;
let dialogsPromise;
let detailsPromise;
let filtersPromise;
let confirmationClosing;
let tagDialogs;
let tagDialogsPromise;
let savedView = "";
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
);
const privateWindow = PrivateBrowsingUtils.isWindowPrivate(
  window.browsingContext.topChromeWindow
);

function syncThemeSurface() {
  const chromeWindow = window.browsingContext.topChromeWindow;
  if (!chromeWindow) {
    return;
  }
  const root = document.documentElement;
  const chromeRoot = chromeWindow.document.documentElement;
  const style = chromeWindow.getComputedStyle(chromeRoot);
  for (const [target, source] of Object.entries({
    accent: "accent-color",
    text: "text-color",
    panel: "panel-bgcolor",
    bg: "browser-bgcolor",
  })) {
    const value = style.getPropertyValue(`--pf-${source}`).trim();
    if (value) {
      root.style.setProperty(`--midori-theme-${target}`, value);
    }
  }
  const scheme = chromeRoot.hasAttribute("lwtheme")
    ? style.getPropertyValue("--toolbar-color-scheme").trim()
    : style.colorScheme;
  const systemDark =
    chromeWindow.matchMedia("(-moz-system-dark-theme)").matches;
  root.style.colorScheme =
    scheme === "dark" || (scheme !== "light" && systemDark)
      ? "dark"
      : "light";
}

function watchThemeSurface() {
  const chromeWindow = window.browsingContext.topChromeWindow;
  if (!chromeWindow) {
    return;
  }
  syncThemeSurface();
  let frame;
  const schedule = () => {
    if (frame) {
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        frame = undefined;
        syncThemeSurface();
      });
    });
  };
  const prefs = [
    "midori.colorway",
    "extensions.activeThemeID",
    "ui.systemUsesDarkTheme",
  ];
  for (const pref of prefs) {
    Services.prefs.addObserver(pref, schedule);
  }
  chromeWindow.addEventListener("windowlwthemeupdate", schedule);
  const darkMode = chromeWindow.matchMedia("(-moz-system-dark-theme)");
  darkMode.addEventListener("change", schedule);
  window.addEventListener(
    "unload",
    () => {
      cancelAnimationFrame(frame);
      for (const pref of prefs) {
        Services.prefs.removeObserver(pref, schedule);
      }
      chromeWindow.removeEventListener("windowlwthemeupdate", schedule);
      darkMode.removeEventListener("change", schedule);
    },
    { once: true }
  );
}

watchThemeSurface();

const viewPref = "midori.bookmarks.viewState";
let detailRevision = 0;
const rowNodes = new Map();
const rowItems = new WeakMap();
let renderedCards = null;
let resultContainer;
let inlineEditor;
const optionalStyles = new Map();
let presentationRevision = 0;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function titleFor(item) {
  return labels[item.guid] || item.title || labels.untitled;
}

function makeButton(label, attributes = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  for (const [name, value] of Object.entries(attributes)) {
    button.setAttribute(name, value);
  }
  return button;
}

async function showError(error, target = $("error")) {
  console.error("Bookmarks:", error);
  const id =
    {
      item_changed: "changed",
      invalid_url: "invalid-url",
      invalid_move: "invalid-move",
      invalid_domain: "invalid-domain",
      invalid_dates: "invalid-dates",
      invalid_query: "invalid-query",
    }[error.message] ?? "error";
  target.textContent = await text(id);
  target.hidden = false;
}

async function confirmAction(title, description, accept) {
  if ($("confirm-dialog")?.open) {
    return false;
  }
  await confirmationClosing;
  await getDialogs();
  if (!state.alive || $("confirm-dialog")?.open) {
    return false;
  }
  $("confirm-title").textContent = title;
  $("confirm-description").textContent = description;
  $("confirm-accept").textContent = accept;
  const dialog = $("confirm-dialog");
  dialog.returnValue = "";
  const closed = new Promise(resolve =>
    dialog.addEventListener(
      "close",
      () => {
        const accepted = dialog.returnValue === "accept";
        dialog.returnValue = "";
        resolve(accepted);
      },
      { once: true }
    )
  );
  confirmationClosing = closed;
  dialog.showModal();
  return closed;
}

async function discardChanges() {
  if (state.mutating) {
    return false;
  }
  if (!state.dirty) {
    return true;
  }
  const accepted = await confirmAction(
    await text("unsaved-title"),
    await text("unsaved-description"),
    await text("discard")
  );
  if (accepted) {
    state.dirty = false;
  }
  return accepted;
}

function hasFilters() {
  const { domain, tags, from, to } = state.filters;
  return !!(state.query || domain || tags.length || from || to);
}

function saveViewState() {
  if (privateWindow) {
    return;
  }
  const value = JSON.stringify({
    version: 1,
    folder: state.folder,
    query: state.query,
    scope: state.scope,
    order: state.order,
    filters: state.filters,
  });
  if (value !== savedView) {
    Services.prefs.setStringPref(viewPref, value);
    savedView = value;
  }
}

function initializeFilters() {
  listen("filters-form", "submit", async event => {
    event.preventDefault();
    $("filter-error").hidden = true;
    try {
      const filters = normalizeBookmarkFilters({
        domain: $("filter-domain").value,
        subdomains: $("filter-subdomains").checked,
        tags: $("filter-tags").value.split(","),
        from: $("filter-from").value,
        to: $("filter-to").value,
      });
      if (!(await discardChanges())) {
        return;
      }
      state.filters = filters;
      state.offset = 0;
      renderFilters();
      runSearch();
    } catch (error) {
      await showError(error, $("filter-error"));
    }
  });
  listen("clear-filters", "click", async () => {
    if (await discardChanges()) {
      state.filters = normalizeBookmarkFilters();
      state.offset = 0;
      $("filter-error").hidden = true;
      renderFilters();
      runSearch();
    }
  });
}

function renderFilters() {
  const { domain, subdomains, tags, from, to } = state.filters;
  const count =
    Number(!!domain) + Number(!!tags.length) + Number(!!from || !!to);
  document.l10n.setAttributes(
    $("filters-panel").querySelector("summary"),
    prefix + (count ? "filters-active" : "filters"),
    count ? { count } : null
  );
  if (!$("filters-form")) {
    if ($("filters-panel").open) {
      void getFilters()
        .then(() => {
          if (state.alive && $("filters-form")) {
            renderFilters();
          }
        })
        .catch(error => showError(error));
    }
    return;
  }
  $("filter-domain").value = domain;
  $("filter-subdomains").checked = subdomains;
  $("filter-tags").value = tags.join(", ");
  $("filter-from").value = from;
  $("filter-to").value = to;
}

function searchCandidates(
  folder = hasFilters() && !state.scope ? "all" : state.folder
) {
  const previous = state.lastSearch;
  return previous &&
    !state.offset &&
    previous.folder === folder &&
    previous.order === state.order &&
    previous.filters === state.filters &&
    state.query.trim().startsWith(previous.query)
    ? previous.guids
    : null;
}

function runSearch() {
  clearTimeout(searchTimer);
  searchTimer = null;
  saveViewState();
  requestRefresh();
}

function requestRefresh() {
  if (!state.alive) {
    return;
  }
  state.revision++;
  document.body.dataset.ready = "false";
  if (!document.hidden && !state.loading && !state.mutating && !searchTimer) {
    void loadPage();
  }
}

async function loadPage() {
  state.loading = true;
  $("results").setAttribute("aria-busy", "true");
  try {
    while (state.alive && !document.hidden && !searchTimer && !state.mutating) {
      const revision = state.revision;
      const currentFolder = state.folder;
      const folder = hasFilters() && !state.scope ? "all" : state.folder;
      const candidates = searchCandidates(folder);
      const page = await store.readPage({
        folder,
        query: state.query,
        order: state.order,
        offset: state.offset,
        filters: state.filters,
        candidates,
      });
      if (!state.alive || document.hidden) {
        break;
      }
      if (revision !== state.revision) {
        continue;
      }
      const path = !["all", "recent"].includes(currentFolder)
        ? state.path.at(-1)?.guid === currentFolder
          ? state.path
          : await store.path(currentFolder)
        : [];
      if (!state.alive || document.hidden || revision !== state.revision) {
        continue;
      }
      if (!page.items.length && state.offset) {
        state.offset = Math.max(0, state.offset - BOOKMARK_PAGE_SIZE);
        continue;
      }
      state.items = page.items;
      state.path = path;
      state.visible = new Set(page.items.map(item => item.guid));
      state.selected = new Set(
        [...state.selected].filter(guid => state.visible.has(guid))
      );
      if (!state.selected.size && !state.dirty) {
        ++detailRevision;
        state.original = null;
        $("details").hidden = true;
      }
      renderPath();
      renderItems();
      $("previous").disabled = state.offset === 0;
      $("next").disabled = !page.hasMore;
      $("page-range").textContent = page.items.length
        ? await text("page", {
            first: state.offset + 1,
            last: state.offset + page.items.length,
          })
        : await text("empty-page");
      if (revision !== state.revision) {
        continue;
      }
      state.lastSearch =
        !page.hasMore && !state.offset
          ? {
              query: state.query.trim(),
              folder,
              order: state.order,
              filters: state.filters,
              guids: page.items.map(item => item.guid),
            }
          : null;
      document.body.dataset.ready = "true";
      break;
    }
  } catch (error) {
    if (error.message === "invalid_folder" && state.folder !== "all") {
      state.folder = "all";
      state.path = [];
      state.offset = 0;
      state.scope = false;
      $("search-folder").checked = false;
      history.replaceState(null, "", "#all");
      saveViewState();
      queueMicrotask(requestRefresh);
    } else {
      await showError(error);
    }
  } finally {
    state.loading = false;
    $("results").setAttribute("aria-busy", "false");
    updateActions();
  }
}

function renderPath() {
  const fragment = document.createDocumentFragment();
  const path = state.path.length
    ? state.path
    : [{ guid: state.folder, title: labels[state.folder] }];
  for (const [index, item] of path.entries()) {
    if (index) {
      const separator = document.createElement("span");
      separator.textContent = "/";
      separator.setAttribute("aria-hidden", "true");
      fragment.append(separator);
    }
    const button = makeButton(titleFor(item), { "data-folder": item.guid });
    if (index === path.length - 1) {
      button.setAttribute("aria-current", "location");
    }
    fragment.append(button);
  }
  $("breadcrumbs").replaceChildren(fragment);
  for (const button of $("folders").querySelectorAll("[data-folder]")) {
    const current =
      button.dataset.folder === (state.path[0]?.guid ?? state.folder);
    button.toggleAttribute("data-current", current);
    if (current) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  }
  $("search-folder").disabled = !state.path.length;
}

function moveElement(parent, node, before = null) {
  if (parent.moveBefore && node.isConnected) {
    parent.moveBefore(node, before);
  } else {
    parent.insertBefore(node, before);
  }
}

function parkDetails() {
  moveElement($("detail-parking"), $("details"));
  inlineEditor?.remove();
  inlineEditor = null;
}

function placeDetails() {
  if ($("details").hidden) {
    parkDetails();
    return;
  }
  if (state.cards) {
    moveElement(document.querySelector(".workspace"), $("details"));
  } else {
    const row = rowNodes.get(state.original?.guid);
    if (!row) {
      if (state.dirty) {
        moveElement(document.querySelector(".workspace"), $("details"));
        document.l10n.setAttributes(
          $("detail-message"),
          prefix + "draft-outside"
        );
      } else {
        parkDetails();
      }
      return;
    }
    if ($("detail-message").dataset.l10nId === prefix + "draft-outside") {
      $("detail-message").removeAttribute("data-l10n-id");
      $("detail-message").textContent = "";
    }
    if (!inlineEditor) {
      inlineEditor = document.createElement("div");
      inlineEditor.className = "inline-editor";
    }
    row.append(inlineEditor);
    moveElement(inlineEditor, $("details"));
  }
}

async function setPresentation(cards) {
  const revision = ++presentationRevision;
  if (state.cards === cards) {
    return;
  }
  if (cards) {
    await loadStyle("bookmarksCollections.css");
    if (!state.alive || revision !== presentationRevision) {
      return;
    }
  }
  state.cards = cards;
  if (!privateWindow) {
    Services.prefs.setBoolPref("midori.bookmarks.cards", cards);
  }
  document.body.dataset.presentation = cards ? "collections" : "index";
  $("view").setAttribute("aria-pressed", cards);
  $("index-view").setAttribute("aria-pressed", !cards);
  renderItems();
  if (!cards && !$("details").hidden) {
    $("details").scrollIntoView({ block: "nearest", behavior: "instant" });
  }
}

function loadStyle(name) {
  if (!optionalStyles.has(name)) {
    const pending = new Promise((resolve, reject) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "chrome://browser/content/bookmarks/" + name;
      link.addEventListener("load", () => resolve(), { once: true });
      link.addEventListener(
        "error",
        () => {
          link.remove();
          optionalStyles.delete(name);
          reject(new Error("style_failed"));
        },
        { once: true }
      );
      document.head.append(link);
    });
    optionalStyles.set(name, pending);
  }
  return optionalStyles.get(name);
}

function renderItems() {
  const focus = document.activeElement;
  const focusGuid = focus?.closest(".bookmark-row")?.dataset.guid;
  const focusAction = focus?.dataset.action;
  parkDetails();
  if (renderedCards !== state.cards || !resultContainer?.isConnected) {
    rowNodes.clear();
    renderedCards = state.cards;
    resultContainer = document.createElement("ul");
    resultContainer.className = state.cards ? "cards" : "index";
    const heading = document.createElement("div");
    heading.className = "index-heading";
    heading.setAttribute("aria-hidden", "true");
    for (const name of ["", labels.name, labels.folder, labels.date]) {
      const span = document.createElement("span");
      span.textContent = name;
      heading.append(span);
    }
    $("results").replaceChildren(
      ...(state.cards ? [resultContainer] : [heading, resultContainer])
    );
  }
  $("results").querySelector(".empty")?.remove();
  const wanted = state.visible;
  for (const [guid, row] of rowNodes) {
    if (!wanted.has(guid)) {
      row.remove();
      rowNodes.delete(guid);
    }
  }
  const fragment = rowNodes.size ? null : document.createDocumentFragment();
  let nextRow = resultContainer.firstElementChild;
  for (const item of state.items) {
    let row = rowNodes.get(item.guid);
    const previous = row && rowItems.get(row);
    if (
      !previous ||
      ["title", "url", "type", "parentGuid", "parentTitle", "dateAdded"].some(
        key => previous[key] !== item[key]
      )
    ) {
      const replacement = itemRow(item, state.cards);
      if (nextRow === row) {
        nextRow = replacement;
      }
      row?.replaceWith(replacement);
      row = replacement;
      rowNodes.set(item.guid, row);
    }
    rowItems.set(row, item);
    if (fragment) {
      fragment.append(row);
    } else if (row !== nextRow) {
      moveElement(resultContainer, row, nextRow);
    }
    nextRow = row.nextElementSibling;
  }
  if (fragment) {
    resultContainer.append(fragment);
  }
  if (!state.items.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    document.l10n.setAttributes(
      empty,
      prefix + (hasFilters() ? "no-results" : "empty")
    );
    $("results").append(empty);
  }
  updateActions();
  placeDetails();
  if (focusGuid && !focus?.isConnected) {
    const row = rowNodes.get(focusGuid);
    (focusAction
      ? row?.querySelector("[data-action]")
      : row?.querySelector("input")
    )?.focus({ preventScroll: true });
  }
}

function itemRow(item, cards) {
  const row = document.createElement("li");
  row.className = "bookmark-row";
  row.dataset.guid = item.guid;
  row.dataset.type = item.type;
  row.draggable = true;
  row.classList.toggle("selected", state.selected.has(item.guid));
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = state.selected.has(item.guid);
  checkbox.setAttribute(
    "aria-label",
    labels.select.replace("\uFFFC", titleFor(item))
  );
  const icon = document.createElement(item.type === 1 ? "img" : "span");
  icon.className = "item-icon" + (item.type === 2 ? " folder" : "");
  if (item.type === 1) {
    icon.alt = "";
    icon.width = 18;
    icon.height = 18;
    icon.loading = "lazy";
    icon.src = /^https?:/i.test(item.url ?? "")
      ? "page-icon:" + item.url
      : "chrome://global/skin/icons/defaultFavicon.svg";
  } else {
    icon.setAttribute("aria-hidden", "true");
  }
  const title = makeButton(
    item.type === 3 ? labels.separator : titleFor(item),
    {
      class: "item-title",
      "data-action": item.type === 2 ? "folder" : "details",
    }
  );
  title.prepend(icon);
  const address = document.createElement("span");
  address.className = "secondary item-address";
  address.textContent =
    item.url ?? (item.type === 2 ? labels.folder : labels.separator);
  address.title = item.url ?? "";
  row.append(checkbox, title);
  if (cards) {
    const preview = document.createElement("span");
    preview.className = "tile-preview";
    preview.append(icon);
    row.prepend(preview);
    row.append(address);
  } else {
    title.append(address);
    const parent = document.createElement("span");
    parent.className = "secondary item-parent";
    parent.textContent = labels[item.parentGuid] ?? item.parentTitle ?? "";
    const date = document.createElement("time");
    date.className = "secondary item-date";
    date.dateTime = new Date(item.dateAdded).toISOString();
    date.textContent = dateFormat.format(item.dateAdded);
    row.append(parent, date);
  }
  return row;
}

function updateActions() {
  const selected = state.items.filter(item => state.selected.has(item.guid));
  const busy = state.mutating;
  document.querySelector(".selection-actions").dataset.selected = String(
    !!selected.length
  );
  $("open").disabled =
    busy || !selected.length || selected.some(item => item.type !== 1);
  $("tag-selection").disabled = busy || !selected.some(item => item.type === 1);
  $("move").disabled = $("remove").disabled = busy || !selected.length;
  $("undo").disabled = busy || !store.canUndo;
  $("select-page").checked =
    selected.length > 0 && selected.length === state.items.length;
  $("select-page").indeterminate =
    selected.length > 0 && selected.length < state.items.length;
  document.l10n.setAttributes($("selection-count"), prefix + "selected", {
    count: selected.length,
  });
  for (const id of [
    "new-bookmark",
    "new-folder",
    "import",
    "export",
    "manage-tags",
  ]) {
    $(id).disabled = busy;
  }
  tagDialogs?.setBusy(busy);
  for (const row of $("results").querySelectorAll(".bookmark-row")) {
    const checked = state.selected.has(row.dataset.guid);
    row.classList.toggle("selected", checked);
    row.querySelector("input").checked = checked;
  }
  const form = $("detail-form");
  if (form) {
    $("save").disabled = busy || !state.dirty;
    form.setAttribute("aria-busy", busy);
    for (const field of form.querySelectorAll("input, textarea")) {
      field.readOnly = busy;
    }
  }
  document.body.dataset.mutating = String(busy);
}

async function selectItem(guid, toggle = false) {
  if (!(await discardChanges())) {
    updateActions();
    return;
  }
  if (!toggle) {
    state.selected.clear();
  }
  if (toggle && state.selected.has(guid)) {
    state.selected.delete(guid);
  } else {
    state.selected.add(guid);
  }
  updateActions();
  await showDetails(true);
}

async function showDetails(reveal = false) {
  const revision = ++detailRevision;
  if (state.selected.size !== 1) {
    state.original = null;
    $("details").hidden = true;
    parkDetails();
    return;
  }
  try {
    const [item] = await Promise.all([
      store.details([...state.selected][0]),
      getDetails(),
    ]);
    if (revision !== detailRevision) {
      return;
    }
    state.original = item;
    state.dirty = false;
    $("detail-title").value = item.title ?? "";
    $("detail-url").value = item.url?.href ?? "";
    $("detail-tags").value = item.tags.join(", ");
    $("detail-url").required = !!item.url;
    $("detail-link-fields").hidden = !item.url;
    $("detail-message").removeAttribute("data-l10n-id");
    $("detail-message").textContent = "";
    $("details").hidden = item.type === 3;
    document.l10n.setAttributes($("edit-state"), prefix + "edit-ready");
    placeDetails();
    updateActions();
    if (reveal && !state.cards && !$("details").hidden) {
      $("details").scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  } catch (error) {
    await showError(error);
  }
}

async function navigate(folder) {
  if (state.mutating || !(await discardChanges())) {
    if (location.hash.slice(1) !== state.folder) {
      location.hash = state.folder;
    }
    return;
  }
  if (["all", "recent"].includes(folder)) {
    state.order = "newest";
  } else if (["all", "recent"].includes(state.folder)) {
    state.order = "manual";
  }
  state.folder = folder;
  $("sort").value = state.order;
  $("sort").disabled = folder === "recent";
  state.offset = 0;
  state.selected.clear();
  ++detailRevision;
  state.original = null;
  $("details").hidden = true;
  $("error").hidden = true;
  if (location.hash.slice(1) !== folder) {
    location.hash = folder;
  }
  state.scope = false;
  $("search-folder").checked = false;
  saveViewState();
  requestRefresh();
}

async function mutate(action, message, errorTarget = $("error")) {
  if (state.mutating) {
    return false;
  }
  state.mutating = true;
  state.lastSearch = null;
  errorTarget.hidden = true;
  updateActions();
  try {
    await action();
    $("status").textContent = await text(message);
    return true;
  } catch (error) {
    await showError(error, errorTarget);
    return false;
  } finally {
    state.mutating = false;
    clearTimeout(refreshTimer);
    requestRefresh();
    updateActions();
  }
}

function validateURL(value) {
  try {
    return new URL(value).href;
  } catch {
    throw new Error("invalid_url");
  }
}

async function openSelected() {
  const items = state.items.filter(
    item => state.selected.has(item.guid) && item.type === 1
  );
  if (
    items.length > 15 &&
    !(await confirmAction(
      await text("open-title"),
      await text("open-description", { count: items.length }),
      await text("open")
    ))
  ) {
    return;
  }
  const { PlacesUIUtils } = ChromeUtils.importESModule(
    "resource:///modules/PlacesUIUtils.sys.mjs"
  );
  const ownerWindow = window.browsingContext.topChromeWindow;
  for (const item of items) {
    PlacesUIUtils.openNodeIn(
      {
        uri: item.url,
        itemId: item.itemId,
        bookmarkGuid: item.guid,
        type: Ci.nsINavHistoryResultNode.RESULT_TYPE_URI,
      },
      "tab",
      { ownerWindow }
    );
  }
}

function onPlacesChanged(events) {
  state.lastSearch = null;
  if (!state.alive || window.closed || document.hidden) {
    return;
  }
  const pathChanged = events.some(event =>
    state.path.some(item => item.guid === event.guid)
  );
  if (pathChanged) {
    state.path = [];
  }
  const global = hasFilters() || ["all", "recent"].includes(state.folder);
  const relevant =
    pathChanged ||
    global ||
    events.some(
      event =>
        event.guid === state.folder ||
        state.visible.has(event.guid) ||
        event.parentGuid === state.folder ||
        event.oldParentGuid === state.folder
    );
  if (!relevant && !tagDialogs?.managerOpen) {
    return;
  }
  if (!state.mutating) {
    refreshPage ||= relevant;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (refreshPage) {
        refreshPage = false;
        requestRefresh();
      }
      if (tagDialogs?.managerOpen) {
        void tagDialogs.refresh();
      }
    }, 80);
  }
}

function observeVisiblePage() {
  state.lastSearch = null;
  unsubscribe?.();
  unsubscribe = null;
  clearTimeout(refreshTimer);
  refreshPage = false;
  clearTimeout(searchTimer);
  searchTimer = null;
  tagDialogs?.visibilityChanged();
  bookmarkActions?.visibilityChanged();
  if (state.alive && !document.hidden) {
    unsubscribe = store.observe(onPlacesChanged);
    saveViewState();
    requestRefresh();
  } else {
    state.revision++;
  }
}

async function getDialogs() {
  try {
    dialogsPromise ??= Promise.all([
      import("chrome://browser/content/bookmarks/bookmarksForms.mjs"),
      loadStyle("bookmarksForms.css"),
    ]).then(([{ createBookmarkDialogs }]) => {
      if (!state.alive) {
        dialogsPromise = null;
        return;
      }
      createBookmarkDialogs();
    });
    return await dialogsPromise;
  } catch (error) {
    dialogsPromise = null;
    throw error;
  }
}

async function getFilters() {
  try {
    filtersPromise ??= Promise.all([
      import("chrome://browser/content/bookmarks/bookmarksForms.mjs"),
      loadStyle("bookmarksForms.css"),
    ]).then(([{ createBookmarkFilters }]) => {
      if (!state.alive) {
        filtersPromise = null;
        return;
      }
      createBookmarkFilters();
      initializeFilters();
    });
    return await filtersPromise;
  } catch (error) {
    filtersPromise = null;
    throw error;
  }
}

async function getDetails() {
  try {
    detailsPromise ??= Promise.all([
      import("chrome://browser/content/bookmarks/bookmarksForms.mjs"),
      loadStyle("bookmarksDetails.css"),
    ]).then(([{ createBookmarkEditor }]) => {
      if (!state.alive) {
        detailsPromise = null;
        return;
      }
      createBookmarkEditor();
      initializeDetails();
    });
    return await detailsPromise;
  } catch (error) {
    detailsPromise = null;
    throw error;
  }
}

function initializeDetails() {
  listen("detail-form", "input", () => {
    if (state.dirty) {
      return;
    }
    state.dirty = true;
    document.l10n.setAttributes($("edit-state"), prefix + "unsaved");
    $("save").disabled = state.mutating;
  });
  listen("detail-form", "submit", async event => {
    event.preventDefault();
    const original = state.original;
    if (!original) {
      return;
    }
    const url = original.url ? validateURL($("detail-url").value) : null;
    const tags =
      $("detail-tags").value === original.tags.join(", ")
        ? original.tags
        : $("detail-tags").value.split(",");
    document.l10n.setAttributes($("save"), prefix + "saving");
    if (
      await mutate(
        () =>
          store.save(original, { title: $("detail-title").value, url, tags }),
        "saved"
      )
    ) {
      state.dirty = false;
      await showDetails();
      document.l10n.setAttributes($("edit-state"), prefix + "saved");
    }
    document.l10n.setAttributes($("save"), prefix + "save");
  });
  listen("close-details", "click", async () => {
    if (await discardChanges()) {
      const guid = state.original?.guid;
      state.selected.clear();
      await showDetails();
      updateActions();
      (rowNodes.get(guid)?.querySelector("[data-action]") ?? $("search")).focus(
        { preventScroll: true }
      );
    }
  });
  listen(
    "show-folder",
    "click",
    () => state.original && navigate(state.original.parentGuid)
  );
}

async function getActions() {
  try {
    actionsPromise ??= Promise.all([
      import("chrome://browser/content/bookmarks/bookmarksActions.mjs"),
      getDialogs(),
    ]).then(([{ createBookmarkActions }]) => {
      if (!state.alive) {
        actionsPromise = null;
        return null;
      }
      bookmarkActions = createBookmarkActions({
        $,
        state,
        store,
        text,
        labels,
        listen,
        makeButton,
        titleFor,
        showError,
        showDetails,
        discardChanges,
        mutate,
        validateURL,
        BOOKMARK_ROOTS,
        BOOKMARK_PAGE_SIZE,
      });
      return bookmarkActions;
    });
    return await actionsPromise;
  } catch (error) {
    actionsPromise = null;
    throw error;
  }
}

async function getTagDialogs() {
  try {
    tagDialogsPromise ??= Promise.all([
      import("chrome://browser/content/bookmarks/bookmarksTags.mjs"),
      getDialogs(),
    ])
      .then(([{ createTagDialogs }]) =>
        createTagDialogs({
          state,
          store,
          text,
          listen,
          makeButton,
          showError,
          discardChanges,
          confirmAction,
          mutate,
          showDetails,
          renderFilters,
          runSearch,
          normalizeBookmarkFilters,
          BOOKMARK_PAGE_SIZE,
        })
      )
      .then(dialogs => (tagDialogs = dialogs));
    return await tagDialogsPromise;
  } catch (error) {
    tagDialogsPromise = null;
    throw error;
  }
}

function listen(id, event, handler) {
  $(id).addEventListener(event, e => {
    Promise.resolve(handler(e)).catch(error => showError(error));
  });
}

async function init() {
  document.documentElement.lang = Services.locale.appLocaleAsBCP47;
  const names = [
    "all",
    "recent",
    "toolbar",
    "menu",
    "other",
    "mobile",
    "no-title",
    "separator",
    "folder",
    "date",
    "name",
    "address",
    "title",
    "select-page",
  ];
  const values = await document.l10n.formatValues(
    names.map(id => ({ id: prefix + id }))
  );
  labels = Object.fromEntries(
    names.map((name, index) => [name, values[index]])
  );
  Object.assign(
    labels,
    Object.fromEntries(
      BOOKMARK_ROOTS.map((guid, index) => [guid, values[index + 2]])
    ),
    {
      untitled: labels["no-title"],
      select: await text("select-item", { title: "\uFFFC" }),
    }
  );
  state.cards = Services.prefs.getBoolPref("midori.bookmarks.cards", false);
  if (state.cards) {
    await loadStyle("bookmarksCollections.css");
  }
  document.body.dataset.presentation = state.cards ? "collections" : "index";
  $("view").setAttribute("aria-pressed", state.cards);
  $("index-view").setAttribute("aria-pressed", !state.cards);
  if (!privateWindow) {
    try {
      const value = Services.prefs.getStringPref(viewPref, "");
      savedView = value;
      const saved = value.length <= 4096 ? JSON.parse(value) : null;
      if (
        saved?.version === 1 &&
        /^(all|recent|[A-Za-z0-9_-]{12})$/.test(saved.folder) &&
        typeof saved.query === "string" &&
        saved.query.length <= 512 &&
        ["manual", "title", "newest", "oldest", "address"].includes(saved.order)
      ) {
        state.filters = normalizeBookmarkFilters(saved.filters);
        state.folder = saved.folder;
        state.query = saved.query;
        state.order = saved.order;
        state.scope = saved.scope === true;
      }
    } catch {}
  }
  const initial = location.hash.slice(1);
  if (
    /^(all|recent|[A-Za-z0-9_-]{12})$/.test(initial) &&
    initial !== state.folder
  ) {
    state.folder = initial;
    state.order = ["all", "recent"].includes(initial) ? "newest" : "manual";
  }
  if (!["all", "recent"].includes(state.folder)) {
    try {
      state.path = await store.path(state.folder);
    } catch {
      state.folder = "all";
      state.scope = false;
    }
  } else {
    state.scope = false;
  }
  $("search").value = state.query;
  $("search-folder").checked = state.scope;
  $("sort").value = state.order;
  $("sort").disabled = state.folder === "recent";
  $("filters-panel").open =
    hasFilters() &&
    !!(
      state.filters.domain ||
      state.filters.tags.length ||
      state.filters.from ||
      state.filters.to
    );
  if ($("filters-panel").open) {
    await getFilters();
  }
  renderFilters();
  listen("filters-panel", "toggle", () => {
    if ($("filters-panel").open) {
      renderFilters();
    }
  });

  for (const id of ["folders", "breadcrumbs"]) {
    listen(id, "click", event => {
      const target = event.target.closest("[data-folder]");
      if (target) {
        return navigate(target.dataset.folder);
      }
    });
  }
  const searchInput = async event => {
    if (event.isComposing) {
      return;
    }
    if (!(await discardChanges())) {
      $("search").value = state.query;
      return;
    }
    state.query = $("search").value;
    state.offset = 0;
    state.revision++;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, searchCandidates() === null ? 160 : 40);
  };
  listen("search", "input", searchInput);
  listen("search", "compositionend", searchInput);
  listen("search-form", "submit", event => {
    event.preventDefault();
    runSearch();
  });
  listen("search-folder", "change", async () => {
    if (!(await discardChanges())) {
      $("search-folder").checked = state.scope;
      return;
    }
    state.scope = $("search-folder").checked;
    state.offset = 0;
    runSearch();
  });
  listen("sort", "change", async () => {
    if (await discardChanges()) {
      state.order = $("sort").value;
      state.offset = 0;
      runSearch();
    } else {
      $("sort").value = state.order;
    }
  });
  listen("view", "click", () => setPresentation(true));
  listen("index-view", "click", () => setPresentation(false));
  for (const [id, delta] of [
    ["previous", -1],
    ["next", 1],
  ]) {
    listen(id, "click", async () => {
      if (await discardChanges()) {
        state.offset += delta * BOOKMARK_PAGE_SIZE;
        state.selected.clear();
        await showDetails();
        requestRefresh();
      }
    });
  }
  listen("results", "click", async event => {
    const row = event.target.closest(".bookmark-row");
    if (
      !row ||
      event.target.closest("#details") ||
      event.target.matches("input")
    ) {
      return;
    }
    if (event.target.closest("[data-action='folder']")) {
      await navigate(row.dataset.guid);
    } else {
      await selectItem(row.dataset.guid, event.ctrlKey || event.metaKey);
    }
  });
  listen("results", "change", event => {
    const row = event.target.closest(".bookmark-row");
    if (
      row &&
      !event.target.closest("#details") &&
      event.target.matches("input[type='checkbox']")
    ) {
      return selectItem(row.dataset.guid, true);
    }
    return undefined;
  });
  listen("results", "dblclick", event => {
    const row = event.target.closest(".bookmark-row");
    if (
      row?.dataset.type === "1" &&
      !event.target.closest("#details") &&
      !state.dirty &&
      !document.querySelector("dialog[open]")
    ) {
      return openSelected();
    }
  });
  listen("select-page", "change", async () => {
    if (await discardChanges()) {
      state.selected = $("select-page").checked
        ? new Set(state.items.map(item => item.guid))
        : new Set();
      await showDetails();
    }
    updateActions();
  });
  listen("open", "click", openSelected);
  listen("new-bookmark", "click", async () =>
    (await getActions())?.createItem(false)
  );
  listen("new-folder", "click", async () =>
    (await getActions())?.createItem(true)
  );
  listen("remove", "click", async () => {
    const guids = [...state.selected];
    if (
      !(await discardChanges()) ||
      !(await confirmAction(
        await text("delete-title"),
        await text("delete-description", { count: guids.length }),
        await text("delete")
      ))
    ) {
      return;
    }
    if (await mutate(() => store.remove(guids), "deleted")) {
      state.selected.clear();
      await showDetails();
    }
  });
  listen("undo", "click", async () => {
    if (
      (await discardChanges()) &&
      (await mutate(() => store.undo(), "undone"))
    ) {
      state.selected.clear();
      await showDetails();
    }
  });
  listen("move", "click", async () => (await getActions())?.chooseMove());
  listen("tag-selection", "click", async () =>
    (await getTagDialogs())?.openSelection()
  );
  listen("manage-tags", "click", async () =>
    (await getTagDialogs())?.openManager()
  );
  listen("import", "click", async () =>
    (await getActions())?.importExport(true)
  );
  listen("export", "click", async () =>
    (await getActions())?.importExport(false)
  );
  listen("results", "dragstart", event => {
    if (event.target.closest("#details")) {
      return;
    }
    const row = event.target.closest(".bookmark-row");
    if (!row || state.dirty) {
      event.preventDefault();
      return;
    }
    const guids = state.selected.has(row.dataset.guid)
      ? [...state.selected]
      : [row.dataset.guid];
    event.dataTransfer.setData(
      "application/x-midori-bookmark-guids",
      JSON.stringify(guids)
    );
    event.dataTransfer.setDragImage(row.querySelector("[data-action]"), 0, 0);
    event.dataTransfer.effectAllowed = "move";
  });
  document.addEventListener("dragover", event => {
    if (
      !event.target.closest("#details") &&
      event.dataTransfer.types.includes(
        "application/x-midori-bookmark-guids"
      ) &&
      event.target.closest("[data-folder], .bookmark-row")
    ) {
      event.preventDefault();
    }
  });
  document.addEventListener("drop", async event => {
    if (event.target.closest("#details")) {
      return;
    }
    const data = event.dataTransfer.getData(
      "application/x-midori-bookmark-guids"
    );
    if (!data || state.dirty || state.mutating) {
      return;
    }
    event.preventDefault();
    try {
      const guids = JSON.parse(data);
      if (
        !Array.isArray(guids) ||
        !guids.length ||
        guids.length > BOOKMARK_PAGE_SIZE
      ) {
        return;
      }
      const target = event.target.closest("[data-folder], .bookmark-row");
      const item = state.items.find(
        entry => entry.guid === target?.dataset.guid
      );
      const folder =
        target?.dataset.folder ?? (item?.type === 2 ? item.guid : null);
      if (folder && !["all", "recent"].includes(folder)) {
        await mutate(() => store.move(guids, folder), "moved");
      } else if (
        item &&
        state.path.length &&
        state.order === "manual" &&
        !hasFilters()
      ) {
        await mutate(
          () => store.move(guids, state.folder, item.index),
          "moved"
        );
      }
    } catch (error) {
      await showError(error);
    }
  });
  $("results").addEventListener("keydown", event => {
    if (
      !event.target.closest("#details") &&
      !event.target.matches("input:not([type=checkbox]), textarea, select") &&
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "a"
    ) {
      event.preventDefault();
      $("select-page").checked = true;
      $("select-page").dispatchEvent(new Event("change"));
    }
  });
  document.addEventListener("keydown", event => {
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === "k" &&
      !document.querySelector("dialog[open]")
    ) {
      event.preventDefault();
      $("search").focus();
      $("search").select();
    }
    if (
      event.key === "F2" &&
      state.selected.size === 1 &&
      !document.querySelector("dialog[open]")
    ) {
      event.preventDefault();
      $("detail-title")?.focus();
      $("detail-title")?.select();
    }
  });
  window.addEventListener("hashchange", () => {
    const folder = location.hash.slice(1);
    if (
      folder !== state.folder &&
      /^(all|recent|[A-Za-z0-9_-]{12})$/.test(folder)
    ) {
      void navigate(folder);
    }
  });
  document.addEventListener("visibilitychange", observeVisiblePage);
  const release = () => {
    state.lastSearch = null;
    saveViewState();
    state.alive = false;
    unsubscribe?.();
    unsubscribe = null;
    clearTimeout(refreshTimer);
    clearTimeout(searchTimer);
    searchTimer = null;
    tagDialogs?.release();
    ++state.revision;
    ++detailRevision;
  };
  window.addEventListener("pagehide", release);
  window.addEventListener("unload", release, { once: true });
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      state.alive = true;
      observeVisiblePage();
    }
  });
  window.addEventListener("beforeunload", event => {
    if (state.dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  observeVisiblePage();
}

init().catch(error => showError(error));
