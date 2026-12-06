/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function createBookmarkActions({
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
}) {
  let createFolder = false;
  let createParent;
  let moveFolder;
  let moveOffset = 0;
  let moveGuids = [];
  let moveRevision = 0;
  let moveLoading = false;
  $("move-roots").replaceChildren(
    ...BOOKMARK_ROOTS.map(guid =>
      makeButton(labels[guid], { "data-move-folder": guid })
    )
  );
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
      while ($("move-dialog").open && state.alive && !document.hidden) {
        const revision = moveRevision;
        const page = await store.readPage({
          folder: moveFolder,
          offset: moveOffset,
          foldersOnly: true,
          order: "title",
        });
        if (!state.alive || document.hidden) {
          break;
        }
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

  return {
    createItem,
    chooseMove,
    importExport,
    visibilityChanged() {
      ++moveRevision;
      if (state.alive && !document.hidden && $("move-dialog").open) {
        void loadMoveFolders();
      }
    },
  };
}
