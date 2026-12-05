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
let tagDialogs;
let tagDialogsPromise;
let savedView = "";
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs"
);
const privateWindow = PrivateBrowsingUtils.isWindowPrivate(
  window.browsingContext.topChromeWindow
);
const viewPref = "midori.bookmarks.viewState";
let detailRevision = 0;
let createFolder = false;
let createParent;
let moveFolder;
let moveOffset = 0;
let moveGuids = [];
let moveRevision = 0;
let moveLoading = false;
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
  if ($("confirm-dialog").open) {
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
  dialog.showModal();
  return closed;
}

async function discardChanges() {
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
  if ($("filters-form")) {
    return;
  }
  const template = $("filters-template");
  template.replaceWith(template.content);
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
    if (!$("filters-panel").open) {
      return;
    }
    initializeFilters();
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

function renderItems() {
  const fragment = document.createDocumentFragment();
  if (!state.items.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    document.l10n.setAttributes(
      empty,
      prefix + (hasFilters() ? "no-results" : "empty")
    );
    fragment.append(empty);
  } else if (state.cards) {
    const list = document.createElement("ul");
    list.className = "cards";
    for (const item of state.items) {
      list.append(itemRow(item, true));
    }
    fragment.append(list);
  } else {
    const table = document.createElement("table");
    const caption = document.createElement("caption");
    caption.className = "visually-hidden";
    caption.textContent = labels.title;
    const head = document.createElement("thead");
    const row = document.createElement("tr");
    for (const name of [
      "",
      labels.name,
      labels.address,
      labels.folder,
      labels.date,
    ]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = name;
      row.append(cell);
    }
    head.append(row);
    const body = document.createElement("tbody");
    for (const item of state.items) {
      body.append(itemRow(item, false));
    }
    table.append(caption, head, body);
    fragment.append(table);
  }
  $("results").replaceChildren(fragment);
  updateActions();
}

function itemRow(item, cards) {
  const row = document.createElement(cards ? "li" : "tr");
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
  const title = document.createElement("div");
  title.className = "item-title";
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
  const button = makeButton(
    item.type === 3 ? labels.separator : titleFor(item),
    {
      "data-action": item.type === 2 ? "folder" : "details",
    }
  );
  title.append(icon, button);
  const address = document.createElement(cards ? "div" : "td");
  address.className = "secondary";
  address.textContent =
    item.url ?? (item.type === 2 ? labels.folder : labels.separator);
  address.title = item.url ?? "";
  const parent = document.createElement(cards ? "div" : "td");
  parent.className = "secondary";
  parent.textContent = labels[item.parentGuid] ?? item.parentTitle ?? "";
  const date = document.createElement(cards ? "div" : "td");
  date.className = "secondary";
  date.textContent = dateFormat.format(item.dateAdded);
  for (const node of [checkbox, title]) {
    if (cards) {
      row.append(node);
    } else {
      const cell = document.createElement("td");
      cell.append(node);
      row.append(cell);
    }
  }
  row.append(address, parent, date);
  return row;
}

function updateActions() {
  const selected = state.items.filter(item => state.selected.has(item.guid));
  const busy = state.mutating;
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
    "save",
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
  await showDetails();
}

async function showDetails() {
  const revision = ++detailRevision;
  if (state.selected.size !== 1) {
    state.original = null;
    $("details").hidden = true;
    return;
  }
  try {
    const item = await store.details([...state.selected][0]);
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
    $("detail-message").textContent = "";
    $("details").hidden = item.type === 3;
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

async function createItem(folder) {
  if (!(await discardChanges())) {
    return;
  }
  createFolder = folder;
  createParent = state.path.at(-1)?.guid ?? "unfiled_____";
  $("create-title").textContent = await text(folder ? "new-folder" : "add");
  $("create-location").textContent = titleFor(
    state.path.at(-1) ?? { guid: createParent }
  );
  $("create-name").value = "";
  $("create-url").value = "";
  $("create-url").required = !folder;
  $("create-url-fields").hidden = folder;
  $("create-error").hidden = true;
  $("create-dialog").showModal();
}

async function loadMoveFolders() {
  ++moveRevision;
  if (moveLoading) {
    return;
  }
  moveLoading = true;
  $("move-confirm").disabled = true;
  try {
    while ($("move-dialog").open) {
      const revision = moveRevision;
      const page = await store.readPage({
        folder: moveFolder,
        offset: moveOffset,
        foldersOnly: true,
        order: "title",
      });
      const path = await store.path(moveFolder);
      if (revision !== moveRevision) {
        continue;
      }
      const fragment = document.createDocumentFragment();
      for (const item of page.items) {
        const button = makeButton(titleFor(item), {
          "data-move-folder": item.guid,
        });
        button.disabled = moveGuids.includes(item.guid);
        fragment.append(button);
      }
      $("move-folders").replaceChildren(fragment);
      $("move-path").replaceChildren(
        ...path.map(item =>
          makeButton(titleFor(item), { "data-move-folder": item.guid })
        )
      );
      $("move-previous").disabled = moveOffset === 0;
      $("move-next").disabled = !page.hasMore;
      $("move-confirm").disabled = moveGuids.includes(moveFolder);
      break;
    }
  } catch (error) {
    await showError(error, $("move-error"));
  } finally {
    moveLoading = false;
  }
}

async function chooseMove() {
  if (!(await discardChanges())) {
    return;
  }
  moveGuids = [...state.selected];
  moveFolder = state.path.at(-1)?.guid ?? "unfiled_____";
  moveOffset = 0;
  $("move-error").hidden = true;
  $("move-dialog").showModal();
  await loadMoveFolders();
}

async function importExport(importing) {
  if (!(await discardChanges())) {
    return;
  }
  const picker = Cc["@mozilla.org/filepicker;1"].createInstance(
    Ci.nsIFilePicker
  );
  picker.init(
    window.browsingContext,
    await text(importing ? "import-title" : "export-title"),
    importing ? Ci.nsIFilePicker.modeOpen : Ci.nsIFilePicker.modeSave
  );
  picker.appendFilters(Ci.nsIFilePicker.filterHTML);
  picker.defaultExtension = "html";
  picker.defaultString = "bookmarks.html";
  const result = await new Promise(resolve => picker.open(resolve));
  if (
    ![Ci.nsIFilePicker.returnOK, Ci.nsIFilePicker.returnReplace].includes(
      result
    )
  ) {
    return;
  }
  await mutate(
    async () => {
      const { BookmarkHTMLUtils } = ChromeUtils.importESModule(
        "resource://gre/modules/BookmarkHTMLUtils.sys.mjs"
      );
      if (importing) {
        await BookmarkHTMLUtils.importFromFile(picker.file.path);
      } else {
        await BookmarkHTMLUtils.exportToFile(picker.file.path);
      }
    },
    importing ? "imported" : "exported"
  );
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
  if (state.alive && !document.hidden) {
    unsubscribe = store.observe(onPlacesChanged);
    saveViewState();
    requestRefresh();
  } else {
    state.revision++;
  }
}

async function getTagDialogs() {
  try {
    tagDialogsPromise ??=
      import("chrome://browser/content/bookmarks/bookmarksTags.mjs")
        .then(({ createTagDialogs }) =>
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
  $("view").setAttribute("aria-pressed", state.cards);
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
  renderFilters();
  listen("filters-panel", "toggle", () => {
    if ($("filters-panel").open) {
      renderFilters();
    }
  });
  $("move-roots").replaceChildren(
    ...BOOKMARK_ROOTS.map(guid =>
      makeButton(labels[guid], { "data-move-folder": guid })
    )
  );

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
  listen("view", "click", () => {
    state.cards = !state.cards;
    Services.prefs.setBoolPref("midori.bookmarks.cards", state.cards);
    $("view").setAttribute("aria-pressed", state.cards);
    renderItems();
  });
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
    if (!row || event.target.matches("input")) {
      return;
    }
    if (event.target.closest("[data-action='folder']")) {
      await navigate(row.dataset.guid);
    } else {
      await selectItem(row.dataset.guid, event.ctrlKey || event.metaKey);
    }
  });
  listen("results", "change", event =>
    selectItem(event.target.closest(".bookmark-row").dataset.guid, true)
  );
  listen("results", "dblclick", event => {
    const row = event.target.closest(".bookmark-row");
    if (row?.dataset.type === "1") {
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
  listen("new-bookmark", "click", () => createItem(false));
  listen("new-folder", "click", () => createItem(true));
  listen("create-form", "submit", async event => {
    event.preventDefault();
    const url = createFolder ? null : validateURL($("create-url").value);
    if (
      await mutate(
        () =>
          store.create({
            parentGuid: createParent,
            title: $("create-name").value,
            url,
            folder: createFolder,
          }),
        "created",
        $("create-error")
      )
    ) {
      $("create-dialog").close();
    }
  });
  listen("detail-form", "input", () => {
    state.dirty = true;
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
    if (
      await mutate(
        () =>
          store.save(original, { title: $("detail-title").value, url, tags }),
        "saved"
      )
    ) {
      state.dirty = false;
      await showDetails();
    }
  });
  listen("close-details", "click", async () => {
    if (await discardChanges()) {
      state.selected.clear();
      await showDetails();
      updateActions();
    }
  });
  listen(
    "show-folder",
    "click",
    () => state.original && navigate(state.original.parentGuid)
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
  listen("move", "click", chooseMove);
  for (const id of ["move-roots", "move-path", "move-folders"]) {
    listen(id, "click", event => {
      const button = event.target.closest("[data-move-folder]");
      if (button) {
        moveFolder = button.dataset.moveFolder;
        moveOffset = 0;
        return loadMoveFolders();
      }
    });
  }
  for (const [id, delta] of [
    ["move-previous", -1],
    ["move-next", 1],
  ]) {
    listen(id, "click", () => {
      moveOffset += delta * BOOKMARK_PAGE_SIZE;
      return loadMoveFolders();
    });
  }
  listen("move-confirm", "click", async () => {
    if (
      await mutate(
        () => store.move(moveGuids, moveFolder),
        "moved",
        $("move-error")
      )
    ) {
      $("move-dialog").close();
      state.selected.clear();
      await showDetails();
    }
  });
  listen("tag-selection", "click", async () =>
    (await getTagDialogs())?.openSelection()
  );
  listen("manage-tags", "click", async () =>
    (await getTagDialogs())?.openManager()
  );
  listen("import", "click", () => importExport(true));
  listen("export", "click", () => importExport(false));
  listen("results", "dragstart", event => {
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
    event.dataTransfer.effectAllowed = "move";
  });
  document.addEventListener("dragover", event => {
    if (
      event.dataTransfer.types.includes(
        "application/x-midori-bookmark-guids"
      ) &&
      event.target.closest("[data-folder], .bookmark-row")
    ) {
      event.preventDefault();
    }
  });
  document.addEventListener("drop", async event => {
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
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      $("select-page").checked = true;
      $("select-page").dispatchEvent(new Event("change"));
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
