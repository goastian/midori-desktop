(() => {
  const api = window.bookmarkPreview;
  const root = new URL(".", document.currentScript.src);
  const assets = new Map([
    ["developer.mozilla.org", "mdn.svg"],
    ["github.com", "github.svg"],
    ["www.sqlite.org", "sqlite.ico"],
    ["doc.rust-lang.org", "rust.png"],
  ]);
  function favicon(item) {
    const path = assets.get(new URL(item.url).hostname);
    if (!path) {
      return null;
    }
    const image = document.createElement("img");
    image.src = new URL("assets/" + path, root).href;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.className = "site-favicon";
    return image;
  }
  function decorate() {
    const items = new Map(api.snapshot().items.map(item => [item.id, item]));
    for (const node of document.querySelectorAll("[data-select]")) {
      const item = items.get(node.dataset.select);
      const mark = node.querySelector(".site-mark");
      if (mark && !mark.querySelector("img")) {
        const image = favicon(item);
        if (image) {
          mark.replaceChildren(image);
        }
      }
      const preview = node.querySelector(".tile-preview");
      if (preview && !item.thumbnail) {
        const image = favicon(item);
        if (image) {
          preview.replaceChildren(image);
          preview.classList.add("favicon-preview");
        }
      }
    }
  }
  function moveControls(host) {
    const label = document.createElement("label");
    label.className = "move-control";
    const text = document.createElement("span");
    text.textContent = "Mover a";
    const select = document.createElement("select");
    select.id = "move-folder";
    const accept = document.createElement("button");
    accept.type = "button";
    accept.id = "move-selection";
    accept.textContent = "Mover";
    label.append(text, select);
    host.append(label, accept);
    accept.addEventListener("click", () => void api.moveSelected(select.value));
    function update() {
      const snapshot = api.snapshot();
      const ids = new Set(snapshot.selected);
      const active = snapshot.items.filter(
        item => ids.has(item.id) && !item.deleted
      );
      const previous = select.value;
      const options = snapshot.folders.filter(
        ([id]) => !["all", "recent", "trash", "duplicates"].includes(id)
      );
      const signature = JSON.stringify(options);
      if (select.dataset.signature !== signature) {
        select.replaceChildren(
          ...options.map(([id, name]) => new Option(name, id))
        );
        select.dataset.signature = signature;
        if (previous) {
          select.value = previous;
        }
      }
      select.disabled = !active.length;
      accept.disabled = !active.length;
      label.hidden =
        snapshot.folder === "trash" || snapshot.folder === "duplicates";
      accept.hidden = label.hidden;
    }
    document.addEventListener("bookmarks-rendered", update);
    update();
  }
  function arrangeEditor() {
    const form = document.getElementById("detail-form");
    const media = document.createElement("div");
    media.className = "editor-media";
    media.append(
      form.querySelector(".thumbnail"),
      form.querySelector(".thumbnail-actions")
    );
    const fields = document.createElement("div");
    fields.className = "editor-fields";
    for (const id of ["detail-title", "detail-url", "detail-tags"]) {
      fields.append(
        form.querySelector(`[for='${id}']`),
        document.getElementById(id)
      );
    }
    const notes = document.createElement("div");
    notes.className = "editor-notes";
    notes.append(
      form.querySelector("[for='detail-description']"),
      document.getElementById("detail-description"),
      form.querySelector(".detail-meta")
    );
    form.prepend(media, fields, notes);
  }
  window.bookmarkDesign = { decorate, moveControls, arrangeEditor };
  document.addEventListener("bookmarks-rendered", decorate);
  decorate();
})();
