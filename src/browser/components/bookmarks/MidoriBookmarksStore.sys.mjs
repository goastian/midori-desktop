/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { PlacesUtils } from "resource://gre/modules/PlacesUtils.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PlacesTransactions: "resource://gre/modules/PlacesTransactions.sys.mjs",
});

export const BOOKMARK_PAGE_SIZE = 100;
export const BOOKMARK_ROOTS = Object.freeze([
  "toolbar_____",
  "menu________",
  "unfiled_____",
  "mobile______",
]);

const EVENTS = [
  "bookmark-added",
  "bookmark-removed",
  "bookmark-moved",
  "bookmark-title-changed",
  "bookmark-url-changed",
  "bookmark-time-changed",
  "bookmark-tags-changed",
  "bookmark-keyword-changed",
  "bookmark-guid-changed",
];
const ORDERS = Object.freeze({
  manual: "b.position, b.id",
  title: "b.title COLLATE NOCASE, b.id",
  newest: "b.dateAdded DESC, b.id DESC",
  oldest: "b.dateAdded, b.id",
  address: "p.url COLLATE NOCASE, b.id",
});

const escapeLike = value =>
  value.replaceAll("/", "//").replaceAll("%", "/%").replaceAll("_", "/_");
const GUID_PARAMS = Array.from(
  { length: BOOKMARK_PAGE_SIZE },
  (_, index) => ":guid" + index
).join(",");

function bindGuids(guids, params = {}) {
  for (let index = 0; index < BOOKMARK_PAGE_SIZE; index++) {
    params["guid" + index] = guids[index] ?? null;
  }
  return params;
}

function cleanTags(tags) {
  if (!Array.isArray(tags) || tags.length > 20) {
    throw new Error("invalid_query");
  }
  const result = [...new Set(tags.map(tag => tag.trim()).filter(Boolean))];
  if (result.some(tag => tag.length > 100)) {
    throw new Error("invalid_query");
  }
  return result;
}

function dateBoundary(value, next = false) {
  if (!value) {
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("invalid_dates");
  }
  try {
    const date = globalThis.Temporal.PlainDate.from(value);
    return (next ? date.add({ days: 1 }) : date).toZonedDateTime(
      globalThis.Temporal.Now.timeZoneId()
    ).epochMilliseconds;
  } catch {
    throw new Error("invalid_dates");
  }
}

export function normalizeBookmarkFilters({
  domain = "",
  subdomains = true,
  tags = [],
  from = "",
  to = "",
} = {}) {
  domain = domain.trim();
  if (domain) {
    try {
      if (
        domain.length > 253 ||
        /[\s\\/@?#]/.test(domain) ||
        (!domain.startsWith("[") && domain.includes(":"))
      ) {
        throw new Error();
      }
      const url = new URL("https://" + domain);
      if (
        url.username ||
        url.password ||
        url.port ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
      ) {
        throw new Error();
      }
      domain = url.hostname.toLowerCase();
    } catch {
      throw new Error("invalid_domain");
    }
  }
  const start = dateBoundary(from);
  const end = dateBoundary(to, true);
  if (start !== null && end !== null && start >= end) {
    throw new Error("invalid_dates");
  }
  return { domain, subdomains: !!subdomains, tags: cleanTags(tags), from, to };
}

function validGuid(guid) {
  if (!PlacesUtils.isValidGuid(guid)) {
    throw new Error("invalid_folder");
  }
}

function editable(guid) {
  validGuid(guid);
  if (BOOKMARK_ROOTS.includes(guid) || PlacesUtils.isRootItem(guid)) {
    throw new Error("protected_root");
  }
}

function fromRow(row) {
  const value = {};
  for (const key of [
    "guid",
    "parentGuid",
    "title",
    "url",
    "parentTitle",
    "type",
    "itemId",
    "index",
    "dateAdded",
  ]) {
    value[key] = row.getResultByName(key);
  }
  value.dateAdded /= 1000;
  return value;
}

export class MidoriBookmarksStore {
  #undoEntry = null;

  // Places has no paginated folder/search API. Reads share its connection;
  // mutations use its native, undoable transactions.
  async readPage({
    folder = "all",
    query = "",
    order = "manual",
    offset = 0,
    foldersOnly = false,
    filters = {},
    candidates = null,
  } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0 || query.length > 512) {
      throw new Error("invalid_query");
    }
    const isFolder = !["all", "recent"].includes(folder);
    if (isFolder) {
      validGuid(folder);
    }
    const { domain, subdomains, tags, from, to } =
      normalizeBookmarkFilters(filters);
    if (candidates !== null) {
      if (
        !Array.isArray(candidates) ||
        candidates.length > BOOKMARK_PAGE_SIZE
      ) {
        throw new Error("invalid_query");
      }
      candidates.forEach(validGuid);
      if (!candidates.length) {
        return { items: [], hasMore: false };
      }
    }
    const connection = await PlacesUtils.promiseDBConnection();
    const params = { limit: BOOKMARK_PAGE_SIZE + 1, offset };
    const conditions = [
      "parent.parent <> (SELECT id FROM moz_bookmarks WHERE guid = 'tags________')",
      "b.parent <> (SELECT id FROM moz_bookmarks WHERE guid = 'tags________')",
    ];
    if (isFolder) {
      conditions.push(
        "b.parent = (SELECT id FROM moz_bookmarks WHERE guid = :folder)"
      );
      params.folder = folder;
    } else {
      conditions.push("b.type = 1");
    }
    if (foldersOnly) {
      conditions.push("b.type = 2");
    }
    if (candidates) {
      bindGuids(candidates, params);
      conditions.push(`b.guid IN (${GUID_PARAMS})`);
    }
    if (domain) {
      params.host = [...domain].reverse().join("") + ".";
      if (subdomains) {
        params.hostEnd = params.host.slice(0, -1) + "/";
        conditions.push(
          "b.fk IN (SELECT id FROM moz_places WHERE rev_host >= :host AND rev_host < :hostEnd)"
        );
      } else {
        conditions.push(
          "b.fk IN (SELECT id FROM moz_places WHERE rev_host = :host)"
        );
      }
    }
    for (const [index, tag] of tags.entries()) {
      params["tag" + index] = tag;
      conditions.push(`b.fk IN (
        SELECT tagged.fk FROM moz_bookmarks tagged JOIN moz_bookmarks tag ON tag.id = tagged.parent
        WHERE tag.parent = (SELECT id FROM moz_bookmarks WHERE guid = 'tags________')
          AND tag.title = :tag${index} COLLATE NOCASE
      )`);
    }
    if (from) {
      params.from = dateBoundary(from) * 1000;
      conditions.push("b.dateAdded >= :from");
    }
    if (to) {
      params.to = dateBoundary(to, true) * 1000;
      conditions.push("b.dateAdded < :to");
    }
    if (query.trim()) {
      params.query = `%${escapeLike(query.trim())}%`;
      conditions.push(`(b.title LIKE :query ESCAPE '/' OR p.url LIKE :query ESCAPE '/' OR b.fk IN (
        SELECT tagged.fk FROM moz_bookmarks tagged JOIN moz_bookmarks tag ON tag.id = tagged.parent
        WHERE tag.parent = (SELECT id FROM moz_bookmarks WHERE guid = 'tags________')
          AND tag.title LIKE :query ESCAPE '/'
      ))`);
    }
    const sorting =
      folder === "recent" ? ORDERS.newest : (ORDERS[order] ?? ORDERS.manual);
    const rows = await connection.executeCached(
      `
      SELECT b.guid, parent.guid AS parentGuid, b.title, p.url, parent.title AS parentTitle,
             b.type, b.id AS itemId, b.position AS "index", b.dateAdded
      FROM moz_bookmarks b
      LEFT JOIN moz_places p ON p.id = b.fk
      JOIN moz_bookmarks parent ON parent.id = b.parent
      WHERE ${conditions.join(" AND ")}
      ORDER BY ${sorting}
      LIMIT :limit OFFSET :offset`,
      params
    );
    return {
      items: rows.slice(0, BOOKMARK_PAGE_SIZE).map(fromRow),
      hasMore: rows.length > BOOKMARK_PAGE_SIZE,
    };
  }

  async readTags({ query = "", offset = 0 } = {}) {
    if (query.length > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Error("invalid_query");
    }
    const connection = await PlacesUtils.promiseDBConnection();
    const rows = await connection.executeCached(
      `
      SELECT title FROM moz_bookmarks
      WHERE parent = (SELECT id FROM moz_bookmarks WHERE guid = 'tags________')
        AND title LIKE :query ESCAPE '/'
      ORDER BY title COLLATE NOCASE, id LIMIT :limit OFFSET :offset`,
      {
        query: `%${escapeLike(query.trim())}%`,
        limit: BOOKMARK_PAGE_SIZE + 1,
        offset,
      }
    );
    return {
      tags: rows
        .slice(0, BOOKMARK_PAGE_SIZE)
        .map(row => row.getResultByName("title")),
      hasMore: rows.length > BOOKMARK_PAGE_SIZE,
    };
  }

  async changeTags(guids, tags, remove = false) {
    if (!guids.length || guids.length > BOOKMARK_PAGE_SIZE) {
      throw new Error("invalid_query");
    }
    const wanted = cleanTags(tags);
    if (!wanted.length) {
      throw new Error("invalid_query");
    }
    guids.forEach(editable);
    const params = bindGuids(guids);
    const connection = await PlacesUtils.promiseDBConnection();
    const rows = await connection.executeCached(
      `
      SELECT b.guid, p.url FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk
      WHERE b.guid IN (${GUID_PARAMS})`,
      params
    );
    if (rows.length !== new Set(guids).size) {
      throw new Error("missing_item");
    }
    const urls = new Set(
      rows.map(row => row.getResultByName("url")).filter(Boolean)
    );
    if (urls.size) {
      await this.#transact([
        lazy.PlacesTransactions[remove ? "Untag" : "Tag"]({
          urls: [...urls],
          tags: wanted,
        }),
      ]);
    }
  }

  async renameTag(oldTag, tag) {
    [oldTag, tag] = [oldTag, tag].map(value => cleanTags([value])[0]);
    if (!oldTag || !tag || oldTag === tag) {
      throw new Error("invalid_query");
    }
    await this.#transact([lazy.PlacesTransactions.RenameTag({ oldTag, tag })]);
  }

  async removeTag(tag) {
    [tag] = cleanTags([tag]);
    if (!tag) {
      throw new Error("invalid_query");
    }
    const urls = new Set();
    await PlacesUtils.bookmarks.fetch({ tags: [tag] }, item =>
      urls.add(item.url.href)
    );
    if (urls.size) {
      await this.#transact([
        lazy.PlacesTransactions.Untag({ urls: [...urls], tags: [tag] }),
      ]);
    }
  }

  async path(guid) {
    validGuid(guid);
    const connection = await PlacesUtils.promiseDBConnection();
    const rows = await connection.executeCached(
      `
      WITH RECURSIVE ancestors(id, parent, guid, title, depth) AS (
        SELECT id, parent, guid, title, 0 FROM moz_bookmarks WHERE guid = :guid AND type = 2
        UNION ALL
        SELECT b.id, b.parent, b.guid, b.title, a.depth + 1
        FROM moz_bookmarks b JOIN ancestors a ON b.id = a.parent
        WHERE a.depth < 255 AND a.guid NOT IN ('toolbar_____', 'menu________', 'unfiled_____', 'mobile______')
      ) SELECT guid, title FROM ancestors ORDER BY depth DESC`,
      { guid }
    );
    const path = rows.map(row => ({
      guid: row.getResultByName("guid"),
      title: row.getResultByName("title"),
    }));
    if (!path.length || !BOOKMARK_ROOTS.includes(path[0].guid)) {
      throw new Error("invalid_folder");
    }
    return path;
  }

  async details(guid) {
    const item = await PlacesUtils.bookmarks.fetch(guid);
    if (!item) {
      throw new Error("missing_item");
    }
    const tags = item.url
      ? PlacesUtils.tagging.getTagsForURI(Services.io.newURI(item.url.href))
      : [];
    return { ...item, tags };
  }

  observe(listener) {
    const callback = events => listener(events);
    PlacesUtils.observers.addListener(EVENTS, callback);
    return () => PlacesUtils.observers.removeListener(EVENTS, callback);
  }

  get canUndo() {
    return (
      this.#undoEntry !== null &&
      lazy.PlacesTransactions.topUndoEntry === this.#undoEntry
    );
  }

  async #transact(transactions) {
    const results =
      transactions.length === 1
        ? [await transactions[0].transact()]
        : await lazy.PlacesTransactions.batch(transactions);
    this.#undoEntry = lazy.PlacesTransactions.topUndoEntry;
    return results;
  }

  async create({ parentGuid, title, url, folder = false }) {
    await this.path(parentGuid);
    const transaction = folder
      ? lazy.PlacesTransactions.NewFolder({ parentGuid, title })
      : lazy.PlacesTransactions.NewBookmark({ parentGuid, title, url });
    return (await this.#transact([transaction]))[0];
  }

  async save(original, { title, url, tags }) {
    editable(original.guid);
    const current = await this.details(original.guid);
    if (
      current.lastModified.getTime() !== original.lastModified.getTime() ||
      JSON.stringify(current.tags) !== JSON.stringify(original.tags)
    ) {
      throw new Error("item_changed");
    }
    const transactions = [];
    let wantedTags = [];
    let removedTags = [];
    let targetURL = null;
    if (current.title !== title) {
      transactions.push(
        lazy.PlacesTransactions.EditTitle({ guid: current.guid, title })
      );
    }
    if (current.url) {
      targetURL = new URL(url).href;
      if (current.url.href !== targetURL) {
        transactions.push(
          lazy.PlacesTransactions.EditUrl({
            guid: current.guid,
            url: targetURL,
          })
        );
      }
      const wanted = [...new Set(tags.map(tag => tag.trim()).filter(Boolean))];
      const remove = current.tags.filter(tag => !wanted.includes(tag));
      const add = wanted.filter(tag => !current.tags.includes(tag));
      wantedTags = wanted;
      removedTags = remove;
      if (remove.length) {
        transactions.push(
          lazy.PlacesTransactions.Untag({ urls: [targetURL], tags: remove })
        );
      }
      if (add.length) {
        transactions.push(
          lazy.PlacesTransactions.Tag({ urls: [targetURL], tags: add })
        );
      }
    }
    if (transactions.length) {
      await this.#transact(transactions);
      const saved = await this.details(original.guid);
      if (
        saved.title !== title ||
        (targetURL &&
          (saved.url?.href !== targetURL ||
            wantedTags.some(tag => !saved.tags.includes(tag)) ||
            removedTags.some(tag => saved.tags.includes(tag))))
      ) {
        throw new Error("transaction_failed");
      }
    }
  }

  async move(
    guids,
    newParentGuid,
    newIndex = PlacesUtils.bookmarks.DEFAULT_INDEX
  ) {
    guids.forEach(editable);
    const path = await this.path(newParentGuid);
    if (path.some(item => guids.includes(item.guid))) {
      throw new Error("invalid_move");
    }
    await this.#transact([
      lazy.PlacesTransactions.Move({ guids, newParentGuid, newIndex }),
    ]);
  }

  async remove(guids) {
    guids.forEach(editable);
    await this.#transact([lazy.PlacesTransactions.Remove({ guids })]);
  }

  async undo() {
    if (!this.canUndo) {
      return false;
    }
    await lazy.PlacesTransactions.undo();
    this.#undoEntry = null;
    return true;
  }
}
