/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { PlacesUtils } from "resource://gre/modules/PlacesUtils.sys.mjs";

const PAGE_SIZE = 80;
const EVENTS = [
  "page-visited",
  "page-title-changed",
  "page-removed",
  "history-cleared",
];

const { TRANSITION_EMBED, TRANSITION_DOWNLOAD, TRANSITION_FRAMED_LINK } =
  Ci.nsINavHistoryService;
const visible = `p.hidden = 0
  AND v.visit_type NOT IN (0, ${TRANSITION_EMBED}, ${TRANSITION_DOWNLOAD}, ${TRANSITION_FRAMED_LINK})`;
const matches = `AND AUTOCOMPLETE_MATCH(
  :query, p.url, p.title, NULL, 1, 0, 0, 0,
  ${Ci.mozIPlacesAutoComplete.MATCH_ANYWHERE_UNMODIFIED},
  ${Ci.mozIPlacesAutoComplete.BEHAVIOR_HISTORY}, NULL
)`;

export const MidoriHistoryStore = {
  async readPage({ query, start, end, cursor }) {
    const params = { limit: PAGE_SIZE + 1 };
    const conditions = [visible];
    if (start !== null) {
      conditions.push("v.visit_date >= :start");
      params.start = start;
    }
    if (cursor) {
      // Constrain the index walk even when several visits share a timestamp.
      conditions.push(
        "v.visit_date <= :date AND (v.visit_date, v.id) < (:date, :id)"
      );
      Object.assign(params, cursor);
    } else if (end !== null) {
      conditions.push("v.visit_date < :end");
      params.end = end;
    }
    if (query) {
      params.query = query;
    }
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.executeCached(
      `SELECT v.id, v.visit_date AS date, p.url, p.title
       FROM moz_historyvisits v CROSS JOIN moz_places p ON p.id = v.place_id
       WHERE ${conditions.join(" AND ")} ${query ? matches : ""}
       ORDER BY v.visit_date DESC, v.id DESC
       LIMIT :limit`,
      params
    );
    const hasMore = rows.length > PAGE_SIZE;
    const items = rows.slice(0, PAGE_SIZE).map(row => ({
      id: row.getResultByName("id"),
      date: row.getResultByName("date"),
      url: row.getResultByName("url"),
      title: row.getResultByName("title"),
    }));
    const last = items.at(-1);
    return { items, next: hasMore ? { date: last.date, id: last.id } : null };
  },

  async readActivity({ boundaries, query }) {
    // Bind local day boundaries so SQLite can use the visit-date index across DST changes.
    const params = { boundaries: JSON.stringify(boundaries) };
    if (query) {
      params.query = query;
    }
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.executeCached(
      `WITH days AS (
         SELECT key AS day, value AS start, LEAD(value) OVER (ORDER BY key) AS end
         FROM json_each(:boundaries)
       ), activity AS MATERIALIZED (
         SELECT d.day, v.place_id, v.visit_type AS type, p.rev_host AS host,
                COUNT(*) AS visits
         FROM days d
         CROSS JOIN moz_historyvisits v ON v.visit_date >= d.start AND v.visit_date < d.end
         CROSS JOIN moz_places p ON p.id = v.place_id
         WHERE ${visible} ${query ? matches : ""}
         GROUP BY d.day, v.place_id, v.visit_type
       ), domains AS (
         SELECT host, SUM(visits) AS visits
         FROM activity WHERE host > '.'
         GROUP BY host ORDER BY visits DESC, host LIMIT 5
       )
       SELECT 'total' AS kind, NULL AS key, COUNT(DISTINCT place_id) AS pages,
              IFNULL(SUM(visits), 0) AS visits FROM activity
       UNION ALL
       SELECT 'day', day, COUNT(DISTINCT place_id), SUM(visits)
       FROM activity GROUP BY day
       UNION ALL
       SELECT 'type', type, NULL, SUM(visits) FROM activity GROUP BY type
       UNION ALL
       SELECT 'host', get_unreversed_host(host), NULL, visits FROM domains
       ORDER BY kind, visits DESC, key`,
      params
    );

    const summary = {
      pages: 0,
      visits: 0,
      days: Array.from({ length: boundaries.length - 1 }, () => ({
        pages: 0,
        visits: 0,
      })),
      types: [],
      domains: [],
    };
    for (const row of rows) {
      const kind = row.getResultByName("kind");
      const key = row.getResultByName("key");
      const pages = row.getResultByName("pages");
      const visits = row.getResultByName("visits");
      switch (kind) {
        case "total":
          Object.assign(summary, { pages, visits });
          break;
        case "day":
          summary.days[key] = { pages, visits };
          break;
        case "type":
          summary.types.push({ type: key, visits });
          break;
        case "host":
          summary.domains.push({ host: key, visits });
          break;
      }
    }
    return summary;
  },

  observe(callback) {
    PlacesUtils.observers.addListener(EVENTS, callback);
    return () => PlacesUtils.observers.removeListener(EVENTS, callback);
  },

  remove(url) {
    return PlacesUtils.history.remove(url);
  },
};
