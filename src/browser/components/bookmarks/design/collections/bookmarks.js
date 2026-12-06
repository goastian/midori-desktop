(() => {
  const api = window.bookmarkPreview;
  window.bookmarkDesign.arrangeEditor();
  const search = document.querySelector(".search-box");
  document
    .querySelector(".titlebar")
    .insertBefore(search, document.querySelector(".proposal-switch"));
  document.getElementById("inspector-heading").textContent = "Editar marcador";
  const commandbar = document.querySelector(".commandbar");
  window.bookmarkDesign.moveControls(commandbar);
  const hint = document.createElement("p");
  hint.className = "collection-hint";
  hint.textContent =
    "Selecciona para editar · Arrastra a una carpeta para mover";
  document.querySelector(".locationbar").append(hint);
  const gallery = document.getElementById("gallery");
  function update() {
    const snapshot = api.snapshot();
    document.body.classList.toggle(
      "has-selection",
      snapshot.selected.length === 1 && snapshot.folder !== "duplicates"
    );
    for (const tile of gallery.querySelectorAll(".tile")) {
      tile.draggable = snapshot.folder !== "trash";
      tile.title = "Seleccionar " + tile.querySelector("strong").textContent;
    }
    for (const target of document.querySelectorAll(
      "#folder-pane [data-folder]"
    )) {
      const id = target.dataset.folder;
      target.classList.toggle(
        "drop-folder",
        !["all", "recent", "trash", "duplicates"].includes(id)
      );
    }
  }
  gallery.addEventListener("dragstart", event => {
    const tile = event.target.closest(".tile");
    if (!tile || !tile.draggable) {
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      "application/x-midori-bookmark",
      tile.dataset.select
    );
  });
  const pane = document.getElementById("folder-pane");
  pane.addEventListener("dragover", event => {
    const target = event.target.closest(".drop-folder");
    if (
      target &&
      event.dataTransfer.types.includes("application/x-midori-bookmark")
    ) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      pane.querySelector(".drop-target")?.classList.remove("drop-target");
      target.classList.add("drop-target");
    }
  });
  pane.addEventListener("dragleave", event =>
    event.target.closest(".drop-target")?.classList.remove("drop-target")
  );
  pane.addEventListener("drop", async event => {
    const target = event.target.closest(".drop-folder");
    const id = event.dataTransfer.getData("application/x-midori-bookmark");
    target?.classList.remove("drop-target");
    if (
      !target ||
      !api.snapshot().items.some(item => item.id === id && !item.deleted)
    ) {
      return;
    }
    event.preventDefault();
    const selected = api.snapshot().selected;
    if (!selected.includes(id)) {
      await api.select(id);
      if (!api.snapshot().selected.includes(id)) {
        return;
      }
    }
    await api.moveSelected(target.dataset.folder);
  });
  document.addEventListener("bookmarks-rendered", update);
  update();
})();
