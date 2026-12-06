(() => {
  const api = window.bookmarkPreview;
  const inspector = document.getElementById("inspector");
  const parking = document.createElement("div");
  parking.hidden = true;
  document.body.append(parking);
  parking.append(inspector);
  window.bookmarkDesign.arrangeEditor();

  const titlebar = document.querySelector(".titlebar");
  const search = document.querySelector(".search-box");
  titlebar.insertBefore(search, document.querySelector(".proposal-switch"));
  const actions = document.createElement("div");
  actions.className = "index-actions";
  actions.append(
    document.getElementById("filter-toggle"),
    document.getElementById("new-bookmark")
  );
  document.querySelector(".locationbar").append(actions);
  const nav = document.createElement("nav");
  nav.className = "index-navigation";
  nav.setAttribute("aria-label", "Vistas y carpetas");
  document.querySelector("main").prepend(nav);
  const pane = document.getElementById("folder-pane");
  pane.setAttribute("popover", "auto");
  document.body.append(pane);
  const toggle = document.getElementById("toggle-folders");
  toggle.setAttribute("aria-label", "Elegir carpeta");
  toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", () => pane.togglePopover());
  pane.addEventListener("toggle", event =>
    toggle.setAttribute("aria-expanded", String(event.newState === "open"))
  );
  pane.addEventListener("click", event => {
    if (event.target.closest("[data-folder]")) {
      pane.hidePopover();
    }
  });
  const commandbar = document.querySelector(".commandbar");
  window.bookmarkDesign.moveControls(commandbar);
  const detailRow = document.createElement("tr");
  detailRow.className = "inline-editor";
  const cell = document.createElement("td");
  const compact = matchMedia("(max-width: 1000px)");
  function updateSpan() {
    cell.colSpan = compact.matches ? 3 : 4;
  }
  compact.addEventListener("change", updateSpan);
  updateSpan();
  detailRow.append(cell);
  let navigationSignature = "";
  function update() {
    const snapshot = api.snapshot();
    parking.append(inspector);
    detailRow.remove();
    const signature = JSON.stringify(snapshot.folders);
    if (signature !== navigationSignature) {
      nav.replaceChildren(
        ...snapshot.folders.map(([id, name]) => {
          const button = document.createElement("button");
          button.type = "button";
          button.dataset.folder = id;
          button.textContent =
            id === "all"
              ? "Todos"
              : id === "recent"
                ? "Recientes"
                : id === "duplicates"
                  ? "Duplicados"
                  : name;
          return button;
        })
      );
      navigationSignature = signature;
    }
    for (const button of nav.querySelectorAll("button")) {
      if (button.dataset.folder === snapshot.folder) {
        button.setAttribute("aria-current", "page");
      } else {
        button.removeAttribute("aria-current");
      }
    }
    const items = new Map(snapshot.items.map(item => [item.id, item]));
    for (const button of document.querySelectorAll(
      "#bookmark-rows .name-button"
    )) {
      let address = button.querySelector(".entry-url");
      if (!address) {
        address = document.createElement("span");
        address.className = "entry-url";
        button.append(address);
      }
      address.textContent = items
        .get(button.dataset.select)
        .url.replace(/^https?:\/\//, "");
    }
    if (snapshot.selected.length === 1 && snapshot.view === "list") {
      const row = document.querySelector(
        `#bookmark-rows tr[data-id='${CSS.escape(snapshot.inspectorItem)}']`
      );
      if (row) {
        cell.append(inspector);
        row.after(detailRow);
      }
    }
    commandbar.hidden =
      !snapshot.selected.length && snapshot.folder !== "trash";
  }
  document.getElementById("close-inspector").addEventListener("click", () => {
    const id = api.snapshot().inspectorItem;
    if (id) {
      void api.select(id, true);
    }
  });
  document.addEventListener("bookmarks-rendered", update);
  document.addEventListener("bookmarks-rendering", () => {
    parking.append(inspector);
    detailRow.remove();
  });
  update();
})();
