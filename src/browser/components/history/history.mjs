/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  dayBoundary,
  formatDay,
  formatPeriod,
  getDays,
  getPeriod,
  locale,
  renderActivity,
  renderCalendar,
  today,
  updateCalendar,
} from "./historyActivity.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  MidoriHistoryStore: "resource:///modules/MidoriHistoryStore.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const $ = id => document.getElementById(id);
const setText = (node, id, args) =>
  document.l10n.setAttributes(node, "midori-history-" + id, args);
const browserWindow = window.browsingContext.topChromeWindow;

function syncThemeSurface() {
  if (!browserWindow) {
    return;
  }
  const root = document.documentElement;
  const chromeRoot = browserWindow.document.documentElement;
  const style = browserWindow.getComputedStyle(chromeRoot);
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
    browserWindow.matchMedia("(-moz-system-dark-theme)").matches;
  root.style.colorScheme =
    scheme === "dark" || (scheme !== "light" && systemDark)
      ? "dark"
      : "light";
}

function watchThemeSurface() {
  if (!browserWindow) {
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
  const prefService = globalThis.Services?.prefs;
  if (prefService) {
    for (const pref of prefs) {
      prefService.addObserver(pref, schedule);
    }
  }
  browserWindow.addEventListener("windowlwthemeupdate", schedule);
  const darkMode = browserWindow.matchMedia("(-moz-system-dark-theme)");
  darkMode.addEventListener("change", schedule);
  window.addEventListener(
    "unload",
    () => {
      cancelAnimationFrame(frame);
      if (prefService) {
        for (const pref of prefs) {
          prefService.removeObserver(pref, schedule);
        }
      }
      browserWindow.removeEventListener("windowlwthemeupdate", schedule);
      darkMode.removeEventListener("change", schedule);
    },
    { once: true }
  );
}

watchThemeSurface();

const sanitize = browserWindow?.document.getElementById("Tools:Sanitize");
const timeFormat = new Intl.DateTimeFormat(locale, { timeStyle: "short" });
const itemsByButton = new WeakMap();
const { Temporal } = globalThis;
const timeZone = Temporal.Now.timeZoneId();

let mode = "list";
let date = today();
let selectedDay = null;
let period = getPeriod(mode, date);
let calendarKey = "";
let query = "";
let cursors = [null];
let nextCursor;
let listRevision = 0;
let listPending = false;
let listing = false;
let dirty = false;
let userInputTimer;
let placesTimer;
let stopObserving;
let opened = false;
let activityRequest;
let activityIdle;
let activityLoading = false;
let activityCache;
let activityShown = true;
let activityRendered;
let menuItem;
let actionInProgress = false;
const activityKey = () => `${period.start}/${period.end}/${query}`;

function create(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function syncControls() {
  const calendar = mode === "week" || mode === "month";
  period = getPeriod(mode, date);
  $("period-buttons").hidden = mode === "list";
  $("next-period").disabled =
    Temporal.PlainDate.compare(period.end, today()) > 0;
  $("date").max = today().toString();
  $("date").value = (selectedDay ?? date).toString();
  $("calendar-panel").hidden = !calendar;
  $("whole-period").hidden = !selectedDay;
  for (const button of $("modes").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", button.dataset.mode === mode);
  }
  const title = $("list-title");
  if (selectedDay || mode === "day") {
    title.removeAttribute("data-l10n-id");
    title.textContent = formatDay(selectedDay ?? date);
  } else if (mode === "list") {
    setText(title, "list");
  } else {
    setText(title, "period-visits");
  }
  const key = calendar ? `${mode}:${period.start}` : "";
  if (calendar && calendarKey !== key) {
    $("calendar-title").textContent = formatPeriod(mode, period);
    renderCalendar(period);
  }
  calendarKey = key;
  if (calendar) {
    for (const button of $("calendar").querySelectorAll("button")) {
      button.setAttribute(
        "aria-pressed",
        selectedDay?.toString() === button.dataset.date
      );
    }
  }
}

function setStatus(message) {
  $("status").hidden = !message;
  if (message) {
    setText($("status"), message);
  }
}

function renderVisits(items, next) {
  const fragment = document.createDocumentFragment();
  let group;
  let previousDay;
  for (const item of items) {
    const instant = new Date(Math.floor(item.date / 1000));
    const localDay = instant.toDateString();
    if (localDay !== previousDay) {
      previousDay = localDay;
      group = create("tbody");
      const groupRow = create("tr");
      const groupTitle = create(
        "th",
        formatDay(
          new Temporal.PlainDate(
            instant.getFullYear(),
            instant.getMonth() + 1,
            instant.getDate()
          )
        )
      );
      groupTitle.colSpan = 4;
      groupTitle.scope = "rowgroup";
      groupRow.append(groupTitle);
      group.append(groupRow);
      fragment.append(group);
    }

    const row = create("tr");
    const page = create("td");
    const title = item.title || item.url;
    const openable = /^(https?|ftp|file):/i.test(item.url);
    const label = create(openable ? "a" : "span");
    label.className = "page-link";
    label.title = title;
    if (openable) {
      label.href = item.url;
      label.rel = "noreferrer";
      const icon = create("img");
      icon.src = "page-icon:" + item.url;
      icon.alt = "";
      icon.loading = "lazy";
      label.append(icon);
    }
    label.append(create("span", title));
    page.append(label);

    const address = create("td", item.url);
    address.title = item.url;
    address.className = "address secondary";
    const time = create("td");
    const timestamp = create("time", timeFormat.format(instant));
    timestamp.dateTime = instant.toISOString();
    time.append(timestamp);
    time.className = "time secondary";

    const actions = create("td");
    actions.className = "actions";
    const button = create("button");
    button.className = "icon more";
    button.setAttribute("popovertarget", "row-menu");
    setText(button, "row-actions", { title });
    itemsByButton.set(button, { ...item, openable });
    actions.append(button);
    row.append(page, address, time, actions);
    group.append(row);
  }
  const table = $("visits");
  for (const body of Array.from(table.tBodies)) {
    body.remove();
  }
  table.append(fragment);
  table.hidden = !items.length;
  const empty = mode === "list" ? "empty-list" : "empty";
  setStatus(items.length ? "" : query ? "no-matches" : empty);
  nextCursor = next;
  $("pagination").hidden = cursors.length === 1 && !next;
  $("previous-page").disabled = cursors.length === 1;
  $("next-page").disabled = !next;
  setText($("page-number"), "page-number", { page: cursors.length });
  $("results").scrollTop = 0;
}

function refreshList(reset = true) {
  if (reset) {
    cursors = [null];
  }
  if ($("row-menu").matches(":popover-open")) {
    $("row-menu").hidePopover();
  }
  ++listRevision;
  listPending = true;
  $("results").setAttribute("aria-busy", "true");
  $("visits").hidden = true;
  $("next-page").disabled = true;
  $("previous-page").disabled = true;
  setStatus("loading");
  loadList();
}

async function loadList() {
  if (listing) {
    return;
  }
  listing = true;
  try {
    while (listPending && opened && !document.hidden) {
      listPending = false;
      const revision = listRevision;
      const range = selectedDay ? getPeriod("day", selectedDay) : period;
      const all = mode === "list";
      try {
        const { items, next } = await lazy.MidoriHistoryStore.readPage({
          query,
          start: all ? null : dayBoundary(range.start, timeZone),
          end: all ? null : dayBoundary(range.end, timeZone),
          cursor: cursors.at(-1),
        });
        if (revision === listRevision && opened) {
          renderVisits(items, next);
        }
      } catch (error) {
        if (revision === listRevision && opened) {
          setStatus("error");
          $("pagination").hidden = true;
          console.error(error);
        }
      } finally {
        if (revision === listRevision && opened) {
          $("results").setAttribute("aria-busy", "false");
          requestActivity();
        }
      }
    }
  } finally {
    listing = false;
  }
}

function displayActivity(request, summary) {
  if (activityShown && activityRendered !== summary) {
    renderActivity(request.period, summary);
    activityRendered = summary;
  }
  if (calendarKey) {
    updateCalendar(summary);
  }
  $("activity-data").hidden = false;
  $("activity-status").hidden = true;
  $("activity").setAttribute("aria-busy", "false");
}

function runActivityWhenIdle() {
  if (
    !activityRequest ||
    activityLoading ||
    activityIdle !== undefined ||
    document.hidden ||
    !opened
  ) {
    return;
  }
  activityIdle = window.requestIdleCallback(
    async () => {
      activityIdle = undefined;
      const request = activityRequest;
      if (!request || document.hidden || !opened) {
        return;
      }
      activityLoading = true;
      try {
        const dates = [...getDays(request.period), request.period.end];
        const summary = await lazy.MidoriHistoryStore.readActivity({
          query: request.query,
          boundaries: dates.map(day => dayBoundary(day, timeZone)),
        });
        if (activityRequest === request && opened) {
          activityCache = { key: request.key, summary };
          if (!document.hidden) {
            displayActivity(request, summary);
          }
        }
      } catch (error) {
        if (activityRequest === request && opened) {
          setText($("activity-status"), "activity-error");
          $("activity").setAttribute("aria-busy", "false");
          console.error(error);
        }
      } finally {
        activityLoading = false;
        if (activityRequest === request) {
          activityRequest = null;
        }
        runActivityWhenIdle();
      }
    },
    { timeout: 250 }
  );
}

function requestActivity() {
  if (!opened || document.hidden || (!activityShown && !calendarKey)) {
    activityRequest = null;
    return;
  }
  const range = $("activity-range");
  if (mode === "list") {
    setText(range, "recent-activity");
  } else {
    range.removeAttribute("data-l10n-id");
    range.textContent = formatPeriod(mode, period);
  }
  const key = activityKey();
  const request = { key, period, query };
  if (activityCache?.key === key) {
    activityRequest = null;
    displayActivity(request, activityCache.summary);
    return;
  }
  if (activityRequest?.key !== key) {
    activityRequest = request;
    if (calendarKey) {
      updateCalendar(null);
    }
    $("activity-data").hidden = true;
    $("types-section").hidden = true;
    $("domains-section").hidden = true;
    activityRendered = undefined;
    $("activity-status").hidden = false;
    setText($("activity-status"), "loading");
    $("activity").setAttribute("aria-busy", "true");
  }
  runActivityWhenIdle();
}

function invalidateActivity() {
  activityCache = null;
  activityRequest = null;
}

function changeView() {
  window.clearTimeout(userInputTimer);
  query = $("search").value.trim();
  syncControls();
  if (activityRequest && activityRequest.key !== activityKey()) {
    activityRequest = null;
  }
  refreshList();
}

function selectDay(day) {
  if (mode === "week" || mode === "month") {
    selectedDay = day;
  } else {
    mode = "day";
    date = day;
  }
  changeView();
}

function movePeriod(direction) {
  const unit = { day: "days", week: "weeks", month: "months" }[mode];
  date = period.start.add({ [unit]: direction });
  selectedDay = null;
  changeView();
}

function onPlacesChange() {
  dirty = true;
  invalidateActivity();
  window.clearTimeout(placesTimer);
  if (!document.hidden) {
    placesTimer = window.setTimeout(refreshAfterChange, 180);
  }
}

function refreshAfterChange() {
  if (opened && !document.hidden && dirty) {
    dirty = false;
    changeView();
  }
}

function showActionError(error) {
  console.error(error);
  setStatus("action-error");
}

function initialize() {
  $("search-form").hidden = false;
  $("workspace").hidden = false;
  $("clear").hidden = !sanitize || sanitize.hasAttribute("disabled");
  $("clear").addEventListener("click", () => sanitize.doCommand());

  $("search-form").addEventListener("submit", event => {
    event.preventDefault();
    changeView();
  });
  $("search").addEventListener("input", event => {
    if (event.isComposing) {
      return;
    }
    window.clearTimeout(userInputTimer);
    userInputTimer = window.setTimeout(changeView, 160);
  });
  $("modes").addEventListener("click", event => {
    const button = event.target.closest("button[data-mode]");
    if (button && mode !== button.dataset.mode) {
      mode = button.dataset.mode;
      date = selectedDay ?? date;
      selectedDay = null;
      changeView();
    }
  });
  $("date").addEventListener("change", event => {
    if (event.target.value && event.target.validity.valid) {
      date = Temporal.PlainDate.from(event.target.value);
      mode = "day";
      selectedDay = null;
      changeView();
    }
  });
  $("today").addEventListener("click", () => {
    date = today();
    selectedDay = null;
    changeView();
  });
  $("previous-period").addEventListener("click", () => movePeriod(-1));
  $("next-period").addEventListener("click", () => movePeriod(1));
  $("whole-period").addEventListener("click", () => {
    selectedDay = null;
    changeView();
  });
  for (const id of ["calendar", "activity-chart"]) {
    $(id).addEventListener("click", event => {
      const cell = event.target.closest("button[data-date]");
      if (cell) {
        const day = Temporal.PlainDate.from(cell.dataset.date);
        if (Temporal.PlainDate.compare(day, today()) <= 0) {
          selectDay(day);
        }
      }
    });
  }
  $("toggle-activity").addEventListener("click", event => {
    activityShown = !activityShown;
    $("activity").hidden = !activityShown;
    event.currentTarget.setAttribute("aria-expanded", activityShown);
    requestActivity();
  });
  $("previous-page").addEventListener("click", () => {
    cursors.pop();
    $("list-title").focus();
    refreshList(false);
  });
  $("next-page").addEventListener("click", () => {
    cursors.push(nextCursor);
    $("list-title").focus();
    refreshList(false);
  });
  $("visits").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (button) {
      menuItem = itemsByButton.get(button);
      $("bookmark-page").hidden = !menuItem.openable;
    }
  });
  $("bookmark-page").addEventListener("click", () => {
    $("row-menu").hidePopover();
    if (menuItem?.openable) {
      browserWindow.PlacesCommandHook.bookmarkLink(
        menuItem.url,
        menuItem.title || menuItem.url
      ).catch(showActionError);
    }
  });
  $("remove-page").addEventListener("click", () => {
    $("row-menu").hidePopover();
    if (menuItem) {
      setText($("remove-message"), "remove-message", { url: menuItem.url });
      $("remove-dialog").returnValue = "";
      $("remove-dialog").showModal();
    }
  });
  $("remove-dialog").addEventListener("close", async event => {
    if (
      event.target.returnValue !== "confirm" ||
      actionInProgress ||
      !menuItem
    ) {
      return;
    }
    actionInProgress = true;
    try {
      await lazy.MidoriHistoryStore.remove(menuItem.url);
    } catch (error) {
      showActionError(error);
    } finally {
      actionInProgress = false;
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      window.clearTimeout(placesTimer);
    } else if (dirty) {
      refreshAfterChange();
    } else {
      loadList();
      requestActivity();
    }
  });
  window.addEventListener("pageshow", () => {
    if (!opened) {
      activate();
    }
  });
  window.addEventListener("pagehide", () => {
    opened = false;
    ++listRevision;
    stopObserving?.();
    invalidateActivity();
    window.clearTimeout(placesTimer);
    window.clearTimeout(userInputTimer);
    if (activityIdle !== undefined) {
      window.cancelIdleCallback(activityIdle);
      activityIdle = undefined;
    }
  });
  activate();
}

function activate() {
  opened = true;
  stopObserving = lazy.MidoriHistoryStore.observe(onPlacesChange);
  changeView();
}

$("bookmarks").addEventListener("click", () =>
  browserWindow.PlacesCommandHook.showPlacesOrganizer("AllBookmarks")
);
if (lazy.PrivateBrowsingUtils.isWindowPrivate(browserWindow)) {
  $("private").hidden = false;
} else {
  initialize();
}
