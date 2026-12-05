/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export async function createTagDialogs({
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
}) {
  const $ = id => document.getElementById(id);
  const parsed = new DOMParser().parseFromString(
    `
    <dialog id="tag-selection-dialog" aria-labelledby="tag-selection-title">
      <form id="tag-selection-form">
        <h1
          id="tag-selection-title"
          data-l10n-id="midori-bookmarks-tag-selection"
        ></h1>
        <p class="hint" data-l10n-id="midori-bookmarks-tags-hint"></p>
        <label for="bulk-tags" data-l10n-id="midori-bookmarks-tags"></label>
        <input id="bulk-tags" maxlength="2020" required autofocus />
        <label
          for="bulk-tag-action"
          data-l10n-id="midori-bookmarks-tag-action"
        ></label>
        <select id="bulk-tag-action">
          <option value="add" data-l10n-id="midori-bookmarks-add-tags"></option>
          <option
            value="remove"
            data-l10n-id="midori-bookmarks-remove-tags"
          ></option>
        </select>
        <p id="bulk-tag-error" role="alert" hidden></p>
        <div class="dialog-actions">
          <button
            type="button"
            command="close"
            commandfor="tag-selection-dialog"
            data-l10n-id="midori-bookmarks-cancel"
          ></button>
          <button
            id="bulk-tag-confirm"
            type="submit"
            class="primary"
            data-l10n-id="midori-bookmarks-save"
          ></button>
        </div>
      </form>
    </dialog>
    <dialog id="tags-dialog" aria-labelledby="tags-title">
      <h1 id="tags-title" data-l10n-id="midori-bookmarks-manage-tags"></h1>
      <label
        for="tag-search"
        data-l10n-id="midori-bookmarks-search-tags"
      ></label>
      <input id="tag-search" type="search" maxlength="100" autofocus />
      <div
        id="tag-list"
        role="group"
        data-l10n-id="midori-bookmarks-tags-label"
      ></div>
      <div class="pagination">
        <button
          id="tag-previous"
          data-l10n-id="midori-bookmarks-previous"
        ></button>
        <button id="tag-next" data-l10n-id="midori-bookmarks-next"></button>
      </div>
      <form id="rename-tag-form" hidden>
        <p id="current-tag"></p>
        <label
          for="rename-tag"
          data-l10n-id="midori-bookmarks-new-tag-name"
        ></label>
        <input id="rename-tag" required maxlength="100" />
        <p class="hint" data-l10n-id="midori-bookmarks-rename-tag-hint"></p>
        <div class="dialog-actions">
          <button
            id="show-tag"
            type="button"
            data-l10n-id="midori-bookmarks-show-tag"
          ></button>
          <button
            id="delete-tag"
            type="button"
            data-l10n-id="midori-bookmarks-delete-tag"
          ></button>
          <button
            id="rename-tag-confirm"
            type="submit"
            data-l10n-id="midori-bookmarks-rename-tag"
          ></button>
        </div>
      </form>
      <p id="tag-error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button
          command="close"
          commandfor="tags-dialog"
          data-l10n-id="midori-bookmarks-close"
        ></button>
      </div>
    </dialog>
`,
    "text/html"
  );
  const fragment = document.createDocumentFragment();
  fragment.append(...parsed.body.children);
  await document.l10n.translateFragment(fragment);
  if (!state.alive) {
    return null;
  }
  document.body.append(fragment);

  let tagTimer;
  let tagRevision = 0;
  let tagLoading = false;
  let tagOffset = 0;
  let tagQuery = "";
  let currentTag = "";

  async function loadTags() {
    ++tagRevision;
    if (tagLoading || tagTimer || !state.alive || document.hidden) {
      return;
    }
    tagLoading = true;
    try {
      while (
        $("tags-dialog").open &&
        state.alive &&
        !document.hidden &&
        !tagTimer
      ) {
        const revision = tagRevision;
        const page = await store.readTags({
          query: tagQuery,
          offset: tagOffset,
        });
        if (!state.alive || document.hidden || !$("tags-dialog").open) {
          break;
        }
        if (revision !== tagRevision) {
          continue;
        }
        if (!page.tags.length && tagOffset) {
          tagOffset = Math.max(0, tagOffset - BOOKMARK_PAGE_SIZE);
          continue;
        }
        $("tag-list").replaceChildren(
          ...page.tags.map(tag =>
            makeButton(tag, {
              "data-tag": tag,
              "aria-pressed": String(tag === currentTag),
            })
          )
        );
        if (!page.tags.length) {
          const empty = document.createElement("p");
          document.l10n.setAttributes(empty, "midori-bookmarks-no-tags");
          $("tag-list").append(empty);
        }
        $("tag-previous").disabled = tagOffset === 0;
        $("tag-next").disabled = !page.hasMore;
        if (!page.tags.includes(currentTag)) {
          currentTag = "";
          $("rename-tag-form").hidden = true;
        }
        break;
      }
    } catch (error) {
      await showError(error, $("tag-error"));
    } finally {
      tagLoading = false;
    }
  }

  async function openSelection() {
    if (
      (await discardChanges()) &&
      state.alive &&
      !document.hidden &&
      !state.mutating
    ) {
      $("bulk-tags").value = "";
      $("bulk-tag-action").value = "add";
      $("bulk-tag-error").hidden = true;
      $("tag-selection-dialog").showModal();
    }
  }

  async function openManager() {
    if (
      (await discardChanges()) &&
      state.alive &&
      !document.hidden &&
      !state.mutating
    ) {
      tagOffset = 0;
      tagQuery = "";
      currentTag = "";
      $("tag-search").value = "";
      $("rename-tag-form").hidden = true;
      $("tag-error").hidden = true;
      $("tags-dialog").showModal();
      await loadTags();
    }
  }

  listen("tag-selection-form", "submit", async event => {
    event.preventDefault();
    const guids = state.items
      .filter(item => item.type === 1 && state.selected.has(item.guid))
      .map(item => item.guid);
    if (
      await mutate(
        () =>
          store.changeTags(
            guids,
            $("bulk-tags").value.split(","),
            $("bulk-tag-action").value === "remove"
          ),
        "tags-saved",
        $("bulk-tag-error")
      )
    ) {
      $("tag-selection-dialog").close();
      await showDetails();
    }
  });
  listen("tag-search", "input", event => {
    if (event.isComposing) {
      return;
    }
    tagQuery = $("tag-search").value;
    tagOffset = 0;
    ++tagRevision;
    clearTimeout(tagTimer);
    tagTimer = setTimeout(() => {
      tagTimer = null;
      void loadTags();
    }, 120);
  });
  listen("tag-search", "compositionend", () =>
    $("tag-search").dispatchEvent(new Event("input"))
  );
  for (const [id, delta] of [
    ["tag-previous", -1],
    ["tag-next", 1],
  ]) {
    listen(id, "click", () => {
      tagOffset += delta * BOOKMARK_PAGE_SIZE;
      return loadTags();
    });
  }
  listen("tag-list", "click", event => {
    const button = event.target.closest("[data-tag]");
    if (button && !state.mutating) {
      currentTag = button.dataset.tag;
      $("current-tag").textContent = currentTag;
      $("rename-tag").value = currentTag;
      $("rename-tag-form").hidden = false;
      for (const item of $("tag-list").querySelectorAll("button")) {
        item.setAttribute("aria-pressed", String(item === button));
      }
    }
  });
  listen("rename-tag-form", "submit", async event => {
    event.preventDefault();
    const old = currentTag;
    const name = $("rename-tag").value.trim();
    if (
      !old ||
      !name ||
      old === name ||
      !(await confirmAction(
        await text("merge-tag-title"),
        await text("merge-tag-description", { old, name }),
        await text("rename-tag")
      ))
    ) {
      return;
    }
    if (
      await mutate(
        () => store.renameTag(old, name),
        "tags-saved",
        $("tag-error")
      )
    ) {
      currentTag = "";
      $("rename-tag-form").hidden = true;
      await loadTags();
      await showDetails();
    }
  });
  listen("show-tag", "click", () => {
    state.filters = normalizeBookmarkFilters({
      ...state.filters,
      tags: [currentTag],
    });
    state.scope = false;
    state.offset = 0;
    $("search-folder").checked = false;
    $("tags-dialog").close();
    $("filters-panel").open = true;
    renderFilters();
    runSearch();
  });
  listen("delete-tag", "click", async () => {
    const tag = currentTag;
    if (
      !tag ||
      !(await confirmAction(
        await text("delete-tag-title"),
        await text("delete-tag-description", { tag }),
        await text("delete-tag")
      ))
    ) {
      return;
    }
    if (
      await mutate(() => store.removeTag(tag), "tags-saved", $("tag-error"))
    ) {
      currentTag = "";
      $("rename-tag-form").hidden = true;
      await loadTags();
      await showDetails();
    }
  });
  const cancelPending = () => {
    clearTimeout(tagTimer);
    tagTimer = null;
    ++tagRevision;
  };
  listen("tags-dialog", "close", () => {
    cancelPending();
    $("tag-list").replaceChildren();
  });
  return {
    openSelection,
    openManager,
    refresh: loadTags,
    get managerOpen() {
      return $("tags-dialog").open;
    },
    setBusy(busy) {
      for (const id of [
        "bulk-tag-confirm",
        "rename-tag-confirm",
        "delete-tag",
        "show-tag",
      ]) {
        $(id).disabled = busy;
      }
    },
    visibilityChanged() {
      cancelPending();
      if (state.alive && !document.hidden && $("tags-dialog").open) {
        void loadTags();
      }
    },
    release() {
      cancelPending();
      $("tag-list").replaceChildren();
    },
  };
}
