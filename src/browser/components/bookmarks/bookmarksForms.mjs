/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

function element(tag, attributes, children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

export function createBookmarkEditor() {
  document.getElementById("details").append(
    element("div", { class: "detail-heading" }, [
      element(
        "h2",
        { "data-l10n-id": "midori-bookmarks-details", id: "detail-heading" },
        []
      ),
      element("span", { id: "edit-state", role: "status" }, []),
      element(
        "button",
        { id: "close-details", "data-l10n-id": "midori-bookmarks-close" },
        []
      ),
    ]),
    element("form", { id: "detail-form" }, [
      element(
        "label",
        { for: "detail-title", "data-l10n-id": "midori-bookmarks-name" },
        []
      ),
      element("input", { id: "detail-title", maxlength: "4096" }, []),
      element("div", { id: "detail-link-fields" }, [
        element(
          "label",
          { for: "detail-url", "data-l10n-id": "midori-bookmarks-address" },
          []
        ),
        element(
          "input",
          {
            id: "detail-url",
            type: "url",
            required: "",
            maxlength: "65536",
            spellcheck: "false",
          },
          []
        ),
        element(
          "label",
          { for: "detail-tags", "data-l10n-id": "midori-bookmarks-tags" },
          []
        ),
        element(
          "p",
          { id: "tags-hint", "data-l10n-id": "midori-bookmarks-tags-hint" },
          []
        ),
        element(
          "input",
          { id: "detail-tags", "aria-describedby": "tags-hint" },
          []
        ),
      ]),
      element("div", { class: "detail-actions" }, [
        element(
          "button",
          {
            id: "show-folder",
            type: "button",
            "data-l10n-id": "midori-bookmarks-show-folder",
          },
          []
        ),
        element(
          "button",
          {
            id: "save",
            type: "submit",
            class: "primary",
            "data-l10n-id": "midori-bookmarks-save",
          },
          []
        ),
      ]),
    ]),
    element("p", { id: "detail-message", role: "status" }, [])
  );
}

export function createBookmarkDialogs() {
  document.body.append(
    element(
      "dialog",
      { id: "create-dialog", "aria-labelledby": "create-title" },
      [
        element("form", { id: "create-form" }, [
          element("h1", { id: "create-title" }, []),
          element("p", { id: "create-location" }, []),
          element(
            "label",
            { for: "create-name", "data-l10n-id": "midori-bookmarks-name" },
            []
          ),
          element(
            "input",
            { id: "create-name", maxlength: "4096", autofocus: "" },
            []
          ),
          element("div", { id: "create-url-fields" }, [
            element(
              "label",
              { for: "create-url", "data-l10n-id": "midori-bookmarks-address" },
              []
            ),
            element(
              "input",
              {
                id: "create-url",
                type: "url",
                required: "",
                maxlength: "65536",
                spellcheck: "false",
              },
              []
            ),
          ]),
          element("p", { id: "create-error", role: "alert", hidden: "" }, []),
          element("div", { class: "dialog-actions" }, [
            element(
              "button",
              {
                type: "button",
                command: "close",
                commandfor: "create-dialog",
                "data-l10n-id": "midori-bookmarks-cancel",
              },
              []
            ),
            element(
              "button",
              {
                type: "submit",
                class: "primary",
                "data-l10n-id": "midori-bookmarks-create",
              },
              []
            ),
          ]),
        ]),
      ]
    ),
    element("dialog", { id: "move-dialog", "aria-labelledby": "move-title" }, [
      element(
        "h1",
        { id: "move-title", "data-l10n-id": "midori-bookmarks-move" },
        []
      ),
      element("div", { id: "move-roots" }, []),
      element("div", { id: "move-path" }, []),
      element("div", { id: "move-folders" }, []),
      element("div", { class: "pagination" }, [
        element(
          "button",
          { id: "move-previous", "data-l10n-id": "midori-bookmarks-previous" },
          []
        ),
        element(
          "button",
          { id: "move-next", "data-l10n-id": "midori-bookmarks-next" },
          []
        ),
      ]),
      element("p", { id: "move-error", role: "alert", hidden: "" }, []),
      element("div", { class: "dialog-actions" }, [
        element(
          "button",
          {
            command: "close",
            commandfor: "move-dialog",
            "data-l10n-id": "midori-bookmarks-cancel",
          },
          []
        ),
        element(
          "button",
          {
            id: "move-confirm",
            class: "primary",
            "data-l10n-id": "midori-bookmarks-move-here",
          },
          []
        ),
      ]),
    ]),
    element(
      "dialog",
      {
        id: "confirm-dialog",
        "aria-labelledby": "confirm-title",
        "aria-describedby": "confirm-description",
      },
      [
        element("h1", { id: "confirm-title" }, []),
        element("p", { id: "confirm-description" }, []),
        element("form", { method: "dialog", class: "dialog-actions" }, [
          element(
            "button",
            {
              value: "cancel",
              autofocus: "",
              "data-l10n-id": "midori-bookmarks-cancel",
            },
            []
          ),
          element("button", { id: "confirm-accept", value: "accept" }, []),
        ]),
      ]
    )
  );
}

export function createBookmarkFilters() {
  document.getElementById("filters-panel").append(
    element("form", { id: "filters-form" }, [
      element("div", { class: "filter-field" }, [
        element(
          "label",
          { for: "filter-domain", "data-l10n-id": "midori-bookmarks-domain" },
          []
        ),
        element(
          "input",
          {
            id: "filter-domain",
            maxlength: "253",
            placeholder: "example.com",
            spellcheck: "false",
          },
          []
        ),
        element("label", { class: "scope" }, [
          element(
            "input",
            { id: "filter-subdomains", type: "checkbox", checked: "" },
            []
          ),
          element(
            "span",
            { "data-l10n-id": "midori-bookmarks-subdomains" },
            []
          ),
        ]),
      ]),
      element("div", { class: "filter-field" }, [
        element(
          "label",
          { for: "filter-tags", "data-l10n-id": "midori-bookmarks-tags" },
          []
        ),
        element(
          "input",
          {
            id: "filter-tags",
            maxlength: "2020",
            "aria-describedby": "filter-tags-hint",
          },
          []
        ),
        element(
          "p",
          {
            id: "filter-tags-hint",
            class: "hint",
            "data-l10n-id": "midori-bookmarks-filter-tags-hint",
          },
          []
        ),
      ]),
      element("div", { class: "filter-field" }, [
        element(
          "label",
          { for: "filter-from", "data-l10n-id": "midori-bookmarks-from" },
          []
        ),
        element("input", { id: "filter-from", type: "date" }, []),
      ]),
      element("div", { class: "filter-field" }, [
        element(
          "label",
          { for: "filter-to", "data-l10n-id": "midori-bookmarks-to" },
          []
        ),
        element("input", { id: "filter-to", type: "date" }, []),
      ]),
      element("div", { class: "filter-actions" }, [
        element(
          "button",
          {
            type: "submit",
            "data-l10n-id": "midori-bookmarks-apply-filters",
          },
          []
        ),
        element(
          "button",
          {
            id: "clear-filters",
            type: "button",
            "data-l10n-id": "midori-bookmarks-clear-filters",
          },
          []
        ),
      ]),
    ]),
    element("p", { id: "filter-error", role: "alert", hidden: "" }, [])
  );
}
