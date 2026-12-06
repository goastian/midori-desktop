/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const locale = Services.locale.appLocaleAsBCP47;
const { Temporal } = globalThis;
const firstDay = new Intl.Locale(locale).getWeekInfo().firstDay;
const number = new Intl.NumberFormat(locale);
const dateFormat = new Intl.DateTimeFormat(locale, {
  dateStyle: "full",
  timeZone: "UTC",
  calendar: "gregory",
});
const shortDateFormat = new Intl.DateTimeFormat(locale, {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
  calendar: "gregory",
});
const rangeFormat = new Intl.DateTimeFormat(locale, {
  dateStyle: "medium",
  timeZone: "UTC",
  calendar: "gregory",
});
const monthFormat = new Intl.DateTimeFormat(locale, {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
  calendar: "gregory",
});
const weekdayFormat = new Intl.DateTimeFormat(locale, {
  weekday: "short",
  timeZone: "UTC",
});
const utc = date => date.toZonedDateTime("UTC").epochMilliseconds;
export const today = () => Temporal.Now.plainDateISO();
export const formatDay = date => dateFormat.format(utc(date));
export const formatNumber = value => number.format(value);
export const dayBoundary = (date, zone) =>
  date.toZonedDateTime(zone).epochMilliseconds * 1000;
export const weekStart = date =>
  date.subtract({ days: (date.dayOfWeek - firstDay + 7) % 7 });

export function getPeriod(mode, date) {
  switch (mode) {
    case "day":
      return { start: date, end: date.add({ days: 1 }) };
    case "week": {
      const start = weekStart(date);
      return { start, end: start.add({ weeks: 1 }) };
    }
    case "month": {
      const start = date.with({ day: 1 });
      return { start, end: start.add({ months: 1 }) };
    }
    default: {
      const now = today();
      return { start: now.subtract({ days: 29 }), end: now.add({ days: 1 }) };
    }
  }
}

export function formatPeriod(mode, { start, end }) {
  switch (mode) {
    case "day":
      return formatDay(start);
    case "month":
      return monthFormat.format(utc(start));
    default:
      return rangeFormat.formatRange(
        utc(start),
        utc(end.subtract({ days: 1 }))
      );
  }
}

export function getDays({ start, end }) {
  return Array.from({ length: start.until(end).days }, (_, index) =>
    start.add({ days: index })
  );
}

const $ = id => document.getElementById(id);
const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
};

function describeDay(button, date, counts) {
  document.l10n.setAttributes(button, "midori-history-day-activity", {
    date: formatDay(date),
    ...counts,
  });
}

export function renderCalendar(period) {
  const startOfGrid = weekStart(period.start);
  const weekdays = Array.from({ length: 7 }, (_, index) =>
    element("span", weekdayFormat.format(utc(startOfGrid.add({ days: index }))))
  );
  const padding = startOfGrid.until(period.start).days;
  const cells = Array.from({ length: padding }, () => element("span"));
  const now = today();
  for (const date of getDays(period)) {
    const button = element("button");
    const dateText = element("span", number.format(date.day));
    dateText.className = "day-number";
    const count = element("span");
    count.className = "day-count";
    button.append(dateText, count);
    button.dataset.date = date.toString();
    button.disabled = Temporal.PlainDate.compare(date, now) > 0;
    if (date.equals(now)) {
      button.setAttribute("aria-current", "date");
    }
    button.setAttribute("aria-label", formatDay(date));
    cells.push(button);
  }
  $("weekdays").replaceChildren(...weekdays);
  $("calendar").replaceChildren(...cells);
}

export function updateCalendar(summary) {
  let index = 0;
  for (const button of $("calendar").querySelectorAll("button")) {
    const counts = summary?.days[index++] ?? { pages: 0, visits: 0 };
    button.lastElementChild.textContent = counts.visits
      ? number.format(counts.visits)
      : "";
    describeDay(button, Temporal.PlainDate.from(button.dataset.date), counts);
  }
}

const transitions = {
  1: "link",
  2: "typed",
  3: "bookmark",
  5: "redirect",
  6: "redirect",
  9: "reload",
};

function renderRanking(list, entries, total) {
  const rows = entries.map(({ id, name, visits }) => {
    const row = element("li");
    const label = element("span", name);
    const count = element("span", number.format(visits));
    count.className = "secondary";
    const bar = element("progress");
    bar.max = total;
    bar.value = visits;
    bar.setAttribute("aria-hidden", "true");
    if (id) {
      document.l10n.setAttributes(label, "midori-history-transition-" + id);
    }
    row.append(label, count, bar);
    return row;
  });
  list.replaceChildren(...rows);
}

export function renderActivity(period, summary) {
  $("pages").textContent = number.format(summary.pages);
  $("views").textContent = number.format(summary.visits);
  const days = getDays(period);
  const peak = Math.max(1, ...summary.days.map(day => day.visits));
  const bars = days.map((date, index) => {
    const counts = summary.days[index];
    const button = element("button");
    button.dataset.date = date.toString();
    button.disabled = !counts.visits;
    describeDay(button, date, counts);
    for (const key of ["pages", "visits"]) {
      const bar = element("span");
      bar.className = key;
      bar.style.blockSize = `${(counts[key] / peak) * 100}%`;
      button.append(bar);
    }
    return button;
  });
  $("activity-chart").replaceChildren(...(summary.visits ? bars : []));
  $("chart-axis").hidden = !summary.visits;
  const formatShort = date => shortDateFormat.format(utc(date));
  $("chart-axis").replaceChildren(
    element("span", formatShort(days[0])),
    ...(days.length > 1 ? [element("span", formatShort(days.at(-1)))] : [])
  );

  const types = new Map();
  for (const { type, visits } of summary.types) {
    const id = transitions[type] ?? "other";
    types.set(id, (types.get(id) ?? 0) + visits);
  }
  renderRanking(
    $("types"),
    [...types.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, visits]) => ({ id, visits })),
    summary.visits
  );
  renderRanking(
    $("domains"),
    summary.domains.map(({ host, visits }) => ({ name: host, visits })),
    summary.visits
  );
  $("types-section").hidden = !types.size;
  $("domains-section").hidden = !summary.domains.length;
}
