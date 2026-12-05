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
  } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0 || query.length > 512) {
      throw new Error("invalid_query");
    }
    const isFolder = !["all", "recent"].includes(folder);
    if (isFolder) {
      validGuid(folder);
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
    if (query.trim()) {
      params.query = `%${query.trim().replaceAll("/", "//").replaceAll("%", "/%").replaceAll("_", "/_")}%`;
      conditions.push(`(b.title LIKE :query ESCAPE '/' OR p.url LIKE :query ESCAPE '/' OR EXISTS (
        SELECT 1 FROM moz_bookmarks tagged JOIN moz_bookmarks tag ON tag.id = tagged.parent
        WHERE tagged.fk = b.fk AND tag.parent = (SELECT id FROM moz_bookmarks WHERE guid = 'tags________')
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
