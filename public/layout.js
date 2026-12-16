// Sizes the user can change by dragging: the project list, the side pane, the space above the tabs, the chat and its
// message field, and the size of the chat text. Kept in this browser; a double click on a handle restores the default.
(() => {
  const $ = id => document.getElementById(id), root = document.documentElement, key = "agent-coordinator.layout";
  const grid = document.querySelector(".workspace-grid"), header = document.querySelector(".workspace-header"), stats = document.querySelector(".stats-strip");
  const chat = document.querySelector(".chat"), log = $("message-list"), input = $("message-text");
  const sizes = {}, wide = matchMedia("(min-width: 721px)"), defaultFont = 13;
  try { for (const [name, value] of Object.entries(JSON.parse(localStorage.getItem(key)) || {})) if (Number.isFinite(value)) sizes[name] = value; } catch {}
  const clamp = (value, low, high) => Math.round(Math.max(low, Math.min(Math.max(low, high), value)));
  const above = () => stats.offsetHeight + header.offsetHeight;
  // The columns leave room for all tabs; below 1041px the side pane lies under them.
  const tabs = document.querySelector(".tabs"), beside = matchMedia("(min-width: 1041px)");
  const tabsWidth = () => tabs.lastElementChild.getBoundingClientRect().right - tabs.firstElementChild.getBoundingClientRect().left;
  // Current size and limits of each part. Dragging up raises "lift" (space taken from above the tabs) and "compose".
  const parts = {
    sidebar: {axis: "x", sign: 1, now: () => document.querySelector(".sidebar").offsetWidth, fit: value => clamp(value, 180, Math.min(520, innerWidth - 90 - tabsWidth() - (beside.matches ? 366 : 0)))},
    pane: {axis: "x", sign: -1, now: () => document.querySelector(".message-pane").offsetWidth, fit: value => clamp(value, 240, Math.min(760, grid.offsetWidth - 30 - tabsWidth()))},
    lift: {axis: "y", sign: -1, now: () => sizes.lift || 0, fit: value => { const stop = [0, stats.offsetHeight, above()].find(edge => Math.abs(edge - value) < 14); return clamp(stop ?? value, 0, above()); }},
    compose: {axis: "y", sign: -1, now: () => input.offsetHeight, fit: value => clamp(value, 44, Math.min(600, chat.offsetHeight - 240))},
    font: {fit: value => clamp(value, 11, 28)}
  };
  function cut(node, amount, gap) {
    node.style.marginBottom = amount ? `${gap - amount}px` : "";
    node.style.clipPath = amount ? `inset(-40px -40px ${amount}px)` : "";
    node.style.visibility = amount && amount >= node.offsetHeight ? "hidden" : "";
  }
  function apply() {
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 2;
    for (const name of ["sidebar", "pane", "compose", "font"]) {
      if (sizes[name] === undefined) root.style.removeProperty(`--${name}-size`);
      else root.style.setProperty(`--${name}-size`, `${parts[name].fit(sizes[name])}px`);
    }
    const lift = wide.matches && grid.offsetWidth ? clamp(sizes.lift || 0, 0, above()) : 0, strip = Math.min(lift, stats.offsetHeight);
    cut(stats, strip, 6);
    cut(header, lift - strip, 0);
    $("chat-font").textContent = sizes.font ?? defaultFont;
    // The chat fills the window below its own top edge.
    if (chat.offsetWidth) root.style.setProperty("--chat-height", `${Math.max(420, Math.floor(innerHeight - chat.getBoundingClientRect().top - scrollY - 24))}px`);
    if (atEnd) log.scrollTop = log.scrollHeight;
  }
  function change(name, value) {
    if (value === undefined) delete sizes[name]; else sizes[name] = parts[name].fit(value);
    apply();
  }
  function save() { try { localStorage.setItem(key, JSON.stringify(sizes)); } catch {} }
  function resizeFont(step) { change("font", step ? (sizes.font ?? defaultFont) + step : undefined); save(); }

  for (const handle of document.querySelectorAll("[data-resize]")) {
    const name = handle.dataset.resize, part = parts[name], point = event => part.axis === "x" ? event.clientX : event.clientY;
    let from = null;
    handle.addEventListener("pointerdown", event => {
      if (event.button) return;
      event.preventDefault();
      handle.focus({preventScroll: true});
      handle.setPointerCapture(event.pointerId);
      from = {point: point(event), size: part.now()};
      handle.classList.add("dragging");
    });
    handle.addEventListener("pointermove", event => { if (from && point(event) !== from.point) change(name, from.size + part.sign * (point(event) - from.point)); });
    handle.addEventListener("lostpointercapture", () => { from = null; handle.classList.remove("dragging"); save(); });
    handle.addEventListener("dblclick", () => { change(name); save(); });
    handle.addEventListener("keydown", event => {
      const step = {ArrowRight: part.axis === "x" && 16, ArrowLeft: part.axis === "x" && -16, ArrowDown: part.axis === "y" && 16, ArrowUp: part.axis === "y" && -16}[event.key];
      if (!step && event.key !== "Home") return;
      event.preventDefault();
      change(name, step ? part.now() + part.sign * step : undefined);
      save();
    });
  }
  for (const button of document.querySelectorAll("[data-font]")) button.addEventListener("click", () => resizeFont(Number(button.dataset.font)));
  chat.addEventListener("wheel", event => { if (event.ctrlKey && event.deltaY) { event.preventDefault(); resizeFont(event.deltaY < 0 ? 1 : -1); } }, {passive: false});
  addEventListener("resize", apply);
  // Everything above the chat that can change its height.
  const watch = new ResizeObserver(apply);
  for (const node of [header, stats, $("sync-error"), $("policy-feedback"), $("panel-messages").querySelector(".section-toolbar")]) if (node) watch.observe(node);
  apply();
})();
