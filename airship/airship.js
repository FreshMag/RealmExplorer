"use strict";

// Airship tab: the bastion's order, the plan of the three decks with its build
// mode, and the panel beside it. scene.js adds the 3D view on demand.
//
// Building only ever changes a draft kept in this browser. The official layout
// comes from the "airship_layout" setting, which the DM edits by hand.
window.Airship = (() => {
  const D = window.AirshipData;
  const VIEW = "aeronave";
  const DRAFT_KEY = "realm-explorer-airship-draft";
  const VIEW_KEY = "realm-explorer-airship-view";
  const SVG = "http://www.w3.org/2000/svg";
  const PROP_NAMES = Object.keys(D.PROPS);
  const SHEET_COLUMNS = 8;
  const CAMERAS = { prospettiva: "3D", pianta: "Pianta", fianco: "Fianco", prua: "Prua" };
  const LIGHTS = { alba: "Alba", giorno: "Giorno", tramonto: "Tramonto", notte: "Notte" };
  const CATEGORIES = { basic: "Base", ...Object.fromEntries(D.ORDERS.slice(1).map((order) => [order.key, order.en])) };
  const SHEET_ROWS = Math.ceil(PROP_NAMES.length / SHEET_COLUMNS);

  const byId = (id) => document.getElementById(id);
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const fold = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

  const state = {
    settings: { level: 5, slots: 2, build: true },
    official: [],
    officialText: "",
    draft: null, // null while nothing differs from the official layout
    proposal: null, // layout received through a link
    build: false,
    mode: "schematica",
    camera: "prospettiva",
    deck: "nave",
    side: 1,
    light: "giorno",
    selected: null,
    tool: null, // { type } to place a room, "shape" or "doors" to edit one
    ghost: null,
    undo: [],
    redo: [],
    filter: { query: "", category: "", ready: false },
  };
  let visible = false;
  let configured = false;
  let scene = null;
  let sceneLoad = null;
  let plans = [];

  /* ---------- Small helpers ---------- */

  function element(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  }

  function shape(tag, props = {}, ...children) {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(props)) {
      if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }

  const button = (label, onclick, props = {}) => element("button", { type: "button", text: label, onclick, ...props });

  function icon(prop) {
    const index = PROP_NAMES.indexOf(prop);
    const node = element("span", { class: "airship-icon", "aria-hidden": "true" });
    const x = (index % SHEET_COLUMNS) / (SHEET_COLUMNS - 1);
    const y = Math.floor(index / SHEET_COLUMNS) / (SHEET_ROWS - 1);
    node.style.backgroundPosition = `${x * 100}% ${y * 100}%`;
    node.style.backgroundSize = `${SHEET_COLUMNS * 100}% ${SHEET_ROWS * 100}%`;
    return node;
  }

  function store(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // Private windows may refuse: the draft then lasts until the page closes.
    }
  }
  function recall(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  const rooms = () => state.proposal ?? state.draft ?? state.official;
  const roomById = (id) => rooms().find((room) => room.id === id);
  const deckInfo = (key) => D.DECKS.find((deck) => deck.key === key);
  const sameLayout = (a, b) => D.writeLayout(a) === D.writeLayout(b);
  let nextId = 1;
  const newId = () => `n${nextId++}`;

  /* ---------- Editing ---------- */

  function saveDraft() {
    if (state.draft && sameLayout(state.draft, state.official)) state.draft = null;
    store(DRAFT_KEY, state.draft ? D.writeLayout(state.draft) : null);
  }

  // Every change goes through here, so undo always works.
  function commit(change) {
    const before = state.draft ?? state.official;
    const after = change(before.map((room) => ({ ...room })));
    state.undo.push(before);
    if (state.undo.length > 60) state.undo.shift();
    state.redo = [];
    state.draft = after;
    saveDraft();
    refresh();
  }

  function step(from, to) {
    if (from.length === 0) return;
    to.push(state.draft ?? state.official);
    state.draft = from.pop();
    saveDraft();
    if (!roomById(state.selected)) select(null, false);
    refresh();
  }
  const undo = () => step(state.undo, state.redo);
  const redo = () => step(state.redo, state.undo);

  const updateRoom = (id, change) => commit((list) => list.map((room) => (room.id === id ? { ...room, ...change } : room)));

  function removeRoom(id) {
    const label = D.roomLabel(roomById(id));
    state.selected = null;
    state.tool = null;
    commit((list) => list.filter((room) => room.id !== id));
    say(`Tolta dalla bozza: ${label}. Puoi tornare indietro con Annulla.`);
  }

  function fits(deck, cells, ignore = null) {
    if (cells.length === 0 || cells.length > D.SPACES[2].max) return false;
    const occupied = D.occupancy(rooms().filter((room) => room.id !== ignore), deck);
    return cells.every((cell) => D.isBuildable(deck, cell) && !occupied.has(cell)) && D.isConnected(cells);
  }

  function block(column, row, width, length) {
    if (column < 0 || row < 0 || column + width > D.COLUMNS || row + length > D.ROWS) return [];
    return D.rectangle(column, row, width, length);
  }

  // Best rectangle for a room around a square: the usual size if there is
  // space, otherwise the largest one that still contains that square.
  function findPlace(deck, cell, [w, l]) {
    if (!fits(deck, [cell])) return null;
    const [column, row] = [D.cellColumn(cell), D.cellRow(cell)];
    const sizes = [];
    for (let width = 1; width <= Math.max(w, l); width++) {
      for (let length = 1; length <= Math.max(w, l); length++) {
        if (width * length <= w * l) sizes.push([width, length]);
      }
    }
    const rank = ([a, b]) => a * b * 10 + (a === w && b === l ? 5 : 0) - Math.abs(a - b);
    sizes.sort((a, b) => rank(b) - rank(a));
    for (const [width, length] of sizes) {
      let best = null;
      for (let c = column - width + 1; c <= column; c++) {
        for (let r = row - length + 1; r <= row; r++) {
          const cells = block(c, r, width, length);
          if (!fits(deck, cells)) continue;
          const score = Math.abs(c + width / 2 - column - 0.5) + Math.abs(r + length / 2 - row - 0.5);
          if (!best || score < best.score) best = { score, cells };
        }
      }
      if (best) return best.cells;
    }
    return null;
  }

  function placeRoom(deck, cells, typeId) {
    const type = D.FACILITIES.get(typeId);
    const max = type.level ? D.SPACES[type.space].max : D.SPACES[2].max;
    const room = { id: newId(), deck, type: typeId, cells, name: "", doors: [] };
    state.tool = null;
    state.selected = room.id;
    commit((list) => [...list, room]);
    say(cells.length > max ? `Aggiunta alla bozza: ${type.it}. Supera però i ${max} riquadri previsti.` : `Aggiunta alla bozza: ${type.it}, ${count(cells.length, "riquadro", "riquadri")}.`);
  }

  function select(id, redraw = true) {
    state.selected = id;
    if (typeof state.tool === "string") state.tool = null;
    if (id) openPanel(true);
    if (redraw) refresh({ layout: false });
  }

  function arm(tool) {
    state.tool = tool;
    state.ghost = null;
    if (tool?.type) {
      state.selected = null;
      if (narrow.matches) openPanel(false);
      say(coarse.matches ? "Tocca un riquadro libero per costruire." : "Clicca un riquadro libero, oppure trascina per scegliere la misura.");
    } else if (tool === "shape") {
      say("Tocca o trascina sui riquadri per aggiungerli o toglierli.");
    } else if (tool === "doors") {
      say("Tocca un lato della stanza per aprire o chiudere una porta.");
    } else {
      say("");
    }
    refresh({ layout: false });
  }

  function toggleCells(room, cells, adding) {
    const next = new Set(room.cells);
    cells.forEach((cell) => (adding ? next.add(cell) : next.delete(cell)));
    const sorted = [...next].sort((a, b) => a - b);
    if (sorted.length === room.cells.length) return;
    if (!fits(room.deck, sorted, room.id)) {
      say(sorted.length === 0 ? "Per toglierla del tutto usa Demolisci." : "Così non si può: i riquadri devono restare collegati, liberi e al massimo 36.");
      return;
    }
    updateRoom(room.id, { cells: sorted });
  }

  function toggleDoor(room, inside, outside) {
    const all = rooms();
    const current = D.doorsOf(room, all);
    const same = ([a, b]) => a === inside && b === outside;
    if (!D.usable[room.deck].has(outside)) return say("Lì c'è la fiancata: niente porte sul vuoto.");
    const fixture = D.fixtureCells[room.deck].get(outside);
    if (fixture && !fixture.stairs) return say(`Lì c'è già: ${fixture.name}.`);
    if (current.some(same) && current.length === 1) return say("Serve almeno una porta: aprine prima un'altra.");
    updateRoom(room.id, { doors: current.some(same) ? current.filter((door) => !same(door)) : [...current, [inside, outside]] });
  }

  /* ---------- Plan drawing ---------- */

  const FRAME = { from: -1.7, to: 28.2, left: -1.25, right: 10.25 }; // rows and columns shown

  // Bow to the right on wide screens, upwards on tall ones.
  function makeGeometry(horizontal) {
    const at = horizontal ? (column, row) => [row, column] : (column, row) => [column, D.ROWS - row];
    const box = horizontal
      ? { x: FRAME.from, y: FRAME.left, width: FRAME.to - FRAME.from, height: FRAME.right - FRAME.left }
      : { x: FRAME.left, y: D.ROWS - FRAME.to, width: FRAME.right - FRAME.left, height: FRAME.to - FRAME.from };
    const turn = horizontal ? [180, 90, 0, 270] : [90, 0, 270, 180]; // where the back of a piece points
    const back = horizontal ? (x, y) => [y, x] : (x, y) => [x, D.ROWS - y];
    return { horizontal, at, box, turn, back };
  }

  const pathOf = (geometry, points) =>
    points.map(([column, row], i) => `${i ? "L" : "M"}${geometry.at(column, row).map((v) => v.toFixed(3)).join(" ")}`).join("") + "Z";
  const squares = (geometry, cells) =>
    cells
      .map((cell) => {
        const [c, r] = [D.cellColumn(cell), D.cellRow(cell)];
        return pathOf(geometry, [[c, r], [c + 1, r], [c + 1, r + 1], [c, r + 1]]);
      })
      .join("");

  // The edge between a square and its neighbour, as two [column, row] corners.
  function edge(cell, side) {
    const [c, r] = [D.cellColumn(cell), D.cellRow(cell)];
    return [
      [[c + 1, r], [c + 1, r + 1]],
      [[c, r + 1], [c + 1, r + 1]],
      [[c, r], [c, r + 1]],
      [[c, r], [c + 1, r]],
    ][side];
  }
  const segment = (geometry, [a, b]) => `M${geometry.at(...a).join(" ")}L${geometry.at(...b).join(" ")}`;

  function borders(geometry, cells) {
    const own = new Set(cells);
    let path = "";
    for (const cell of cells) {
      D.SIDES.forEach((side, i) => {
        if (!own.has(D.neighbour(cell, side))) path += segment(geometry, edge(cell, i));
      });
    }
    return path;
  }

  function doorPath(geometry, [inside, outside]) {
    const side = D.SIDES.findIndex((s) => D.neighbour(inside, s) === outside);
    const [a, b] = edge(inside, side);
    const part = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    return segment(geometry, [part(0.2), part(0.8)]);
  }

  function sprite(geometry, item) {
    const SIZE = 3.2 / D.CELL; // each picture of the sheet covers 3.2 metres
    const index = PROP_NAMES.indexOf(item.prop);
    const [x, y] = geometry.at(item.column, item.row);
    const [sx, sy] = [index % SHEET_COLUMNS, Math.floor(index / SHEET_COLUMNS)];
    return shape(
      "g",
      { transform: `translate(${x.toFixed(3)} ${y.toFixed(3)}) rotate(${geometry.turn[item.back]})` },
      shape(
        "svg",
        { x: -SIZE / 2, y: -SIZE / 2, width: SIZE, height: SIZE, viewBox: `${sx} ${sy} 1 1` },
        shape("image", { href: "airship/top.webp", width: SHEET_COLUMNS, height: SHEET_ROWS, preserveAspectRatio: "none" }),
      ),
    );
  }

  function labelOf(geometry, text, cells) {
    const box = D.bounds(cells);
    const centre = cells.reduce((sum, cell) => [sum[0] + D.cellColumn(cell) + 0.5, sum[1] + D.cellRow(cell) + 0.5], [0, 0]);
    const [x, y] = geometry.at(centre[0] / cells.length, centre[1] / cells.length);
    const width = (geometry.horizontal ? box.length : box.width) - 0.25;
    const height = (geometry.horizontal ? box.width : box.length) - 0.2;
    const words = text.split(" ");
    let lines = [text];
    if (words.length > 1 && text.length * 0.23 > width) {
      let best = Infinity;
      for (let i = 1; i < words.length; i++) {
        const pair = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
        const longest = Math.max(...pair.map((line) => line.length));
        if (longest < best) [best, lines] = [longest, pair];
      }
    }
    const longest = Math.max(...lines.map((line) => line.length));
    const size = Math.min(0.46, width / (longest * 0.5), height / (lines.length * 1.15));
    if (size < 0.15) return null;
    const node = shape("text", { class: "plan-label", x, y, "font-size": size.toFixed(3) });
    lines.forEach((line, i) => {
      const part = shape("tspan", { x, dy: i === 0 ? `${0.35 - (lines.length - 1) * 0.56}em` : "1.12em" });
      part.textContent = line;
      node.append(part);
    });
    return node;
  }

  function drawPlan(plan) {
    const { svg, deck, geometry } = plan;
    const over = state.mode === "3d"; // the 3D picture is right behind the plan
    const layout = rooms();
    const editing = state.build;
    svg.replaceChildren();
    svg.setAttribute("viewBox", Object.values(geometry.box).join(" "));
    svg.classList.toggle("is-over", over);
    svg.classList.toggle("is-placing", Boolean(state.tool?.type));
    svg.classList.toggle("is-shaping", state.tool === "shape");

    if (!over) {
      const info = deckInfo(deck);
      const outline = D.hullOutline(info.floor).map(([row, x]) => [D.COLUMNS / 2 - x / D.CELL, row]);
      const planks = shape("pattern", {
        id: `planks-${deck}`, width: 2.6, height: 0.5, patternUnits: "userSpaceOnUse",
        patternTransform: geometry.horizontal ? "" : "rotate(90)",
      });
      planks.append(
        shape("rect", { width: 2.6, height: 0.5, class: "plan-wood" }),
        shape("path", { d: "M0 0H2.6M0 .25H2.6M.7 0V.25M2 .25V.5", class: "plan-seam" }),
      );
      svg.append(
        shape("defs", {}, planks),
        shape("path", { d: pathOf(geometry, outline), class: "plan-hull", fill: `url(#planks-${deck})` }),
      );
    }

    if (editing) {
      const free = [...D.usable[deck]].filter((cell) => D.isBuildable(deck, cell));
      svg.append(shape("path", { d: squares(geometry, free), class: "plan-grid" }));
      const names = shape("g", { class: "plan-axis" });
      for (let c = 0; c < D.COLUMNS; c++) {
        const [x, y] = geometry.at(c + 0.5, geometry.horizontal ? -1.2 : 27.6);
        const text = shape("text", { x, y: y + 0.12 });
        text.textContent = String.fromCharCode(65 + c);
        names.append(text);
      }
      for (let r = 0; r < D.ROWS; r++) {
        const [x, y] = geometry.at(-0.85, r + 0.5);
        const text = shape("text", { x, y: y + 0.12 });
        text.textContent = r + 1;
        names.append(text);
      }
      svg.append(names);
    }

    const spaces = [
      ...D.FIXTURES.filter((f) => f.deck === deck).map((f) => ({
        id: f.id, cells: f.cells, label: f.name, kit: f.kit, category: "ship", doors: [], quiet: f.cells.length < 3, fixed: true,
      })),
      ...layout.filter((room) => room.deck === deck).map((room) => {
        const type = D.FACILITIES.get(room.type);
        return { id: room.id, cells: room.cells, label: D.roomLabel(room), kit: type.kit, category: type.category, doors: D.doorsOf(room, layout) };
      }),
    ];
    const names = shape("g", { class: "plan-names" });
    for (const space of spaces) {
      const group = shape("g", {
        class: `plan-room${space.fixed ? " is-fixed" : ""}${space.id === state.selected ? " is-selected" : ""}`,
        "data-room": space.id, "data-category": space.category, tabindex: 0, role: "button",
        "aria-label": `${space.label}, ${count(space.cells.length, "riquadro", "riquadri")}`,
      });
      const title = shape("title");
      title.textContent = space.label;
      group.append(title, shape("path", { d: squares(geometry, space.cells), class: "plan-floor" }));
      if (!over) for (const item of D.furnish(space.kit, space.cells, space.doors)) group.append(sprite(geometry, item));
      if (!space.quiet) {
        group.append(shape("path", { d: borders(geometry, space.cells), class: "plan-wall" }));
        for (const door of space.doors) group.append(shape("path", { d: doorPath(geometry, door), class: "plan-door" }));
        const label = labelOf(geometry, space.label, space.cells);
        if (label) names.append(label);
      }
      svg.append(group);
    }
    svg.append(names);

    const selected = layout.find((room) => room.id === state.selected && room.deck === deck);
    if (selected && editing) {
      svg.append(shape("path", { d: borders(geometry, selected.cells), class: "plan-outline" }));
      if (!state.tool && D.isRectangle(selected.cells)) {
        const box = D.bounds(selected.cells);
        for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const [x, y] = geometry.at(box.column + cx * box.width, box.row + cy * box.length);
          svg.append(shape("g", { class: "plan-handle", "data-corner": `${cx}${cy}` },
            shape("circle", { cx: x, cy: y, r: 0.62, class: "plan-handle-area" }),
            shape("circle", { cx: x, cy: y, r: 0.2 })));
        }
      }
    }
    plan.ghost = shape("path", { class: "plan-ghost" });
    svg.append(plan.ghost);
    drawGhost(plan);
  }

  function drawGhost(plan) {
    const ghost = state.ghost?.deck === plan.deck ? state.ghost : null;
    plan.ghost.setAttribute("d", ghost ? squares(plan.geometry, ghost.cells) : "");
    plan.ghost.classList.toggle("is-bad", Boolean(ghost && !ghost.ok));
  }
  function showGhost(deck, cells, ok) {
    state.ghost = cells ? { deck, cells, ok } : null;
    plans.forEach(drawGhost);
  }

  /* ---------- Pointer ---------- */

  function gridPoint(plan, event) {
    const matrix = plan.svg.getScreenCTM().inverse();
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return plan.geometry.back(point.x, point.y);
  }
  const cellAt = ([column, row]) => {
    const [c, r] = [Math.floor(column), Math.floor(row)];
    return D.inGrid(c, r) ? D.cellId(c, r) : null;
  };
  function between(a, b) {
    const [c1, c2] = [D.cellColumn(a), D.cellColumn(b)].sort((x, y) => x - y);
    const [r1, r2] = [D.cellRow(a), D.cellRow(b)].sort((x, y) => x - y);
    return D.rectangle(c1, r1, c2 - c1 + 1, r2 - r1 + 1);
  }
  const clampCell = ([column, row]) =>
    D.cellId(Math.min(D.COLUMNS - 1, Math.max(0, Math.floor(column))), Math.min(D.ROWS - 1, Math.max(0, Math.floor(row))));

  function setupPointer(plan) {
    const { svg, deck } = plan;
    let drag = null;

    svg.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      const start = gridPoint(plan, event);
      const cell = cellAt(start);
      const target = event.target.closest("[data-corner], [data-room]");
      const mouse = event.pointerType === "mouse";
      drag = { id: event.pointerId, start, cell, x: event.clientX, y: event.clientY, moved: false, kind: "tap", target };
      const room = roomById(state.selected);

      if (state.build && state.tool?.type) {
        // Fingers scroll the plan, so only a mouse draws rooms by dragging.
        if (mouse && cell !== null) drag.kind = "draw";
      } else if (state.build && state.tool === "shape" && room?.deck === deck) {
        drag.kind = "paint";
        drag.cells = new Set(cell === null ? [] : [cell]);
        drag.adding = cell !== null && !room.cells.includes(cell);
      } else if (state.build && !state.tool && target?.dataset.corner && room) {
        drag.kind = "resize";
        const box = D.bounds(room.cells);
        const [cx, cy] = [...target.dataset.corner].map(Number);
        drag.fixed = D.cellId(cx ? box.column : box.column + box.width - 1, cy ? box.row : box.row + box.length - 1);
        drag.corner = [cx, cy];
      } else if (state.build && !state.tool && target?.dataset.room) {
        const hit = roomById(target.dataset.room);
        if (hit && (mouse || hit.id === state.selected)) {
          drag.kind = "move";
          drag.room = hit;
        }
      }
      if (drag.kind !== "tap") {
        svg.setPointerCapture(event.pointerId);
        event.preventDefault();
      }
    });

    svg.addEventListener("pointermove", (event) => {
      if (!drag) {
        if (state.tool?.type && event.pointerType === "mouse") {
          const cell = cellAt(gridPoint(plan, event));
          const cells = cell === null ? null : findPlace(deck, cell, D.FACILITIES.get(state.tool.type).size);
          showGhost(deck, cells ?? (cell === null ? null : [cell]), Boolean(cells));
        }
        return;
      }
      if (event.pointerId !== drag.id) return;
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5) drag.moved = true;
      if (!drag.moved) return;
      const point = gridPoint(plan, event);

      if (drag.kind === "draw") {
        const cells = between(drag.cell, clampCell(point));
        showGhost(deck, cells, fits(deck, cells));
      } else if (drag.kind === "paint") {
        const cell = cellAt(point);
        if (cell !== null) drag.cells.add(cell);
        showGhost(deck, [...drag.cells], drag.adding);
      } else if (drag.kind === "resize") {
        // A corner sits between squares: round towards the side being pulled.
        const nudge = drag.corner.map((c) => (c ? -0.5 : 0.5));
        const cells = between(drag.fixed, clampCell([point[0] + nudge[0], point[1] + nudge[1]]));
        drag.result = cells;
        showGhost(deck, cells, fits(deck, cells, state.selected));
      } else if (drag.kind === "move") {
        const dc = Math.round(point[0] - drag.start[0]);
        const dr = Math.round(point[1] - drag.start[1]);
        drag.result = shift(drag.room.cells, dc, dr);
        showGhost(deck, drag.result ?? drag.room.cells, Boolean(drag.result) && fits(deck, drag.result, drag.room.id));
      }
    });

    svg.addEventListener("pointerup", (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const done = drag;
      drag = null;
      const ghost = state.ghost;
      showGhost(null, null);
      if (done.kind === "paint") {
        const room = roomById(state.selected);
        const cells = [...done.cells].filter((cell) => room.cells.includes(cell) !== done.adding);
        if (cells.length > 0) toggleCells(room, cells, done.adding);
        return;
      }
      if (!done.moved) return tap(plan, done);
      if (done.kind === "draw") {
        if (ghost?.ok) placeRoom(deck, ghost.cells, state.tool.type);
        else say("Lì non ci sta: serve spazio libero dentro lo scafo.");
      } else if (done.kind === "resize" || done.kind === "move") {
        const room = done.room ?? roomById(state.selected);
        state.selected = room.id;
        if (!ghost?.ok) {
          say(done.kind === "move" ? "Lì non ci sta." : "Così non ci sta.");
          return refresh({ layout: false });
        }
        const cells = done.result.sort((a, b) => a - b);
        if (cells.join() === room.cells.join()) return refresh({ layout: false });
        const [dc, dr] = done.kind === "move" ? [D.cellColumn(cells[0]) - D.cellColumn(room.cells[0]), D.cellRow(cells[0]) - D.cellRow(room.cells[0])] : [0, 0];
        updateRoom(room.id, { cells, doors: done.kind === "move" ? moveDoors(room.doors, dc, dr) : room.doors });
        say(`${D.roomLabel(room)}: ${count(cells.length, "riquadro", "riquadri")}.`);
      }
    });

    const cancel = () => {
      drag = null;
      showGhost(null, null);
    };
    svg.addEventListener("pointercancel", cancel);
    svg.addEventListener("pointerleave", () => !drag && showGhost(null, null));
    svg.addEventListener("keydown", (event) => {
      const id = event.target.dataset?.room;
      if (id && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        select(id);
      }
    });
  }

  function shift(cells, dc, dr) {
    const moved = cells.map((cell) => [D.cellColumn(cell) + dc, D.cellRow(cell) + dr]);
    return moved.every(([c, r]) => D.inGrid(c, r)) ? moved.map(([c, r]) => D.cellId(c, r)) : null;
  }
  const moveDoors = (doors, dc, dr) => doors.map((door) => shift(door, dc, dr)).filter(Boolean);

  function tap(plan, { cell, start, target }) {
    const { deck } = plan;
    if (state.build && state.tool?.type) {
      const cells = cell === null ? null : findPlace(deck, cell, D.FACILITIES.get(state.tool.type).size);
      if (cells) placeRoom(deck, cells, state.tool.type);
      else say("Qui non si può costruire: scegli un riquadro libero.");
      return;
    }
    if (state.build && state.tool === "doors") {
      const room = roomById(state.selected);
      if (!room || room.deck !== deck) return;
      let best = null;
      for (const inside of room.cells) {
        D.SIDES.forEach((side, i) => {
          const outside = D.neighbour(inside, side);
          if (room.cells.includes(outside)) return;
          const [a, b] = edge(inside, i);
          const distance = Math.hypot((a[0] + b[0]) / 2 - start[0], (a[1] + b[1]) / 2 - start[1]);
          if (!best || distance < best.distance) best = { distance, inside, outside };
        });
      }
      if (best && best.distance < 1.1) toggleDoor(room, best.inside, best.outside);
      return;
    }
    select(target?.dataset.room ?? null);
  }

  /* ---------- Stage ---------- */

  const narrow = matchMedia("(max-width: 820px)");
  const coarse = matchMedia("(pointer: coarse)");

  const showsPlan = () => state.mode === "schematica" || state.camera === "pianta";
  const planDecks = () => (state.deck === "nave" ? D.DECK_KEYS : [state.deck]);

  function buildPlans() {
    const holder = byId("airship-plans");
    holder.hidden = !showsPlan();
    plans = [];
    if (holder.hidden) return holder.replaceChildren();
    const stage = byId("airship-stage");
    const horizontal = stage.clientWidth > stage.clientHeight * 1.05;
    const decks = planDecks();
    holder.classList.toggle("is-horizontal", horizontal);
    holder.classList.toggle("is-many", decks.length > 1);
    holder.replaceChildren(
      ...decks.map((deck) => {
        const svg = shape("svg", { class: "plan", role: "group", "aria-label": `Pianta: ${deckInfo(deck).name}` });
        const plan = { svg, deck, geometry: makeGeometry(horizontal) };
        plans.push(plan);
        setupPointer(plan);
        return element("figure", {}, decks.length > 1 && element("figcaption", { text: deckInfo(deck).name }), svg);
      }),
    );
    plans.forEach(drawPlan);
    alignScene();
  }

  // Tells the 3D view where the plan is, so that the two pictures coincide.
  function alignScene() {
    if (!scene || state.mode !== "3d" || state.camera !== "pianta" || plans.length === 0) return;
    const stage = byId("airship-stage").getBoundingClientRect();
    const { svg, geometry } = plans[0];
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    scene.setFrame({ left: matrix.e - stage.left, top: matrix.f - stage.top, scale: matrix.a, horizontal: geometry.horizontal });
  }

  function say(text) {
    const hint = byId("airship-hint");
    hint.textContent = text;
    hint.hidden = text === "";
  }

  async function ensureScene() {
    if (sceneLoad) return sceneLoad;
    const status = byId("airship-loading");
    status.hidden = false;
    sceneLoad = (async () => {
      const { createScene } = await import("./scene.js");
      scene = await createScene(byId("airship-canvas"), {
        onPick: (id) => select(id),
        onDeck: (deck) => setDeck(deck),
      });
      scene.setLayout(rooms(), state.selected);
      if (state.light !== "giorno") scene.setLight(state.light);
      scene.setView({ camera: state.camera, deck: state.deck, side: state.side }, true);
      return scene;
    })();
    try {
      return await sceneLoad;
    } catch (error) {
      sceneLoad = null;
      scene = null;
      byId("airship-canvas").replaceChildren();
      notify(`Vista 3D non disponibile: ${error.message}. Resta la versione schematica.`);
      setMode("schematica", false);
      return null;
    } finally {
      status.hidden = true;
    }
  }

  function syncScene() {
    const wanted = visible && configured && state.mode === "3d";
    byId("airship-canvas").hidden = state.mode !== "3d";
    if (!wanted) {
      scene?.stop();
      return;
    }
    ensureScene().then((ready) => {
      if (!ready || !visible || state.mode !== "3d") return;
      ready.setView({ camera: state.camera, deck: state.deck, side: state.side });
      ready.start();
      alignScene();
    });
  }

  function setMode(mode, remember = true) {
    state.mode = mode;
    if (remember) store(VIEW_KEY, mode);
    if (mode === "3d" && state.build) state.camera = "pianta";
    if (mode === "schematica" && state.build && state.deck === "nave" && narrow.matches) state.deck = "sottocoperta";
    fixDeck();
    refresh({ layout: false });
    syncScene();
  }

  // The plan over the 3D picture shows one deck at a time.
  function fixDeck() {
    if (state.mode === "3d" && state.camera === "pianta" && state.deck === "nave") state.deck = "sottocoperta";
  }

  function setCamera(camera) {
    state.camera = camera;
    fixDeck();
    if (camera !== "pianta" && state.build) setBuild(false);
    refresh({ layout: false });
    syncScene();
  }

  function setDeck(deck) {
    state.deck = deck;
    const room = roomById(state.selected) ?? D.FIXTURES.find((f) => f.id === state.selected);
    if (room && deck !== "nave" && room.deck !== deck) state.selected = null;
    if (deck === "nave" && state.mode === "3d" && state.camera === "pianta") state.camera = "prospettiva";
    if (["fianco", "prua"].includes(state.camera)) state.camera = "prospettiva";
    refresh({ layout: false });
    syncScene();
  }

  function setBuild(build) {
    state.build = build;
    state.tool = null;
    say("");
    if (build) {
      if (state.mode === "3d") state.camera = "pianta";
      if (state.deck === "nave" && (state.mode === "3d" || narrow.matches)) state.deck = "sottocoperta";
      openPanel(true);
    }
    refresh({ layout: false });
    syncScene();
  }

  /* ---------- Bars ---------- */

  function choices(id, options, current, onpick) {
    byId(id).replaceChildren(
      ...Object.entries(options).map(([key, label]) => button(label, () => onpick(key), { "aria-pressed": String(key === current) })),
    );
  }

  function drawBars() {
    // The schematic view always has the same daylight.
    byId("airship-stage").dataset.light = state.mode === "3d" ? state.light : "giorno";
    choices("airship-mode", { "3d": "Modello 3D", schematica: "Schematica" }, state.mode, (mode) => setMode(mode));
    choices("airship-camera", CAMERAS, state.camera, setCamera);
    byId("airship-camera").hidden = state.mode !== "3d" || state.build;
    const decks = Object.fromEntries(D.DECKS.map((deck) => [deck.key, deck.short]));
    const all = state.mode === "schematica" ? { nave: "Tutti" } : state.camera === "pianta" ? {} : { nave: "Nave" };
    choices("airship-decks", { ...all, ...decks }, ["fianco", "prua"].includes(state.camera) && state.mode === "3d" ? null : state.deck, setDeck);
    byId("airship-flip").hidden = state.mode !== "3d" || state.camera !== "fianco";
    byId("airship-light").hidden = state.mode !== "3d";
    byId("airship-light").value = state.light;
    byId("airship-reset").hidden = state.mode !== "3d" || state.camera !== "prospettiva";
    const build = byId("airship-build");
    build.hidden = !state.settings.build || Boolean(state.proposal);
    build.textContent = state.build ? "Fine" : "Costruisci";
    build.setAttribute("aria-pressed", String(state.build));
  }

  /* ---------- Panel ---------- */

  function openPanel(open) {
    byId("airship-main").classList.toggle("is-closed", !open);
    byId("airship-fold").setAttribute("aria-expanded", String(open));
  }

  function badge(category) {
    const order = D.ORDERS.find((o) => o.key === category);
    const node = element("span", { class: "airship-badge", text: category === "ship" ? "Parte della nave" : category === "basic" ? "Base" : order.en });
    node.dataset.category = category;
    return node;
  }

  function facts(pairs) {
    return element("dl", { class: "airship-facts" }, ...pairs.filter(([, value]) => value).map(([term, value]) =>
      element("div", {}, element("dt", { text: term }), element("dd", { text: value }))));
  }

  function typeFacts(type, squaresUsed) {
    const space = squaresUsed ? D.spaceOf(squaresUsed) : D.SPACES[type.space];
    return facts([
      ["Spazio", space && `${space.it} (${space.en})${squaresUsed ? `, ${count(squaresUsed, "riquadro", "riquadri")}` : `, fino a ${space.max} riquadri`}`],
      ["Ordine", type.order && `${CATEGORIES[type.order]}`],
      ["Aiutanti", type.hirelings && String(type.hirelings)],
      ["Dal livello", type.level && String(type.level)],
      ["Requisito", type.needs],
      ["Manuale", type.source],
    ]);
  }

  function roomCard(room) {
    const type = D.FACILITIES.get(room.type);
    const label = D.roomLabel(room);
    const card = element("div", { class: "airship-card" },
      button("‹ Tutte le stanze", () => select(null), { class: "text-button" }),
      element("header", {}, icon(D.KITS[type.kit].icon), element("div", {},
        element("h3", { text: label }),
        element("p", { text: room.name ? `${type.it} · ${type.en}` : type.en }))),
      badge(type.category),
      element("p", { text: type.text }),
      typeFacts(type, room.cells.length),
    );
    if (!state.build) return card;

    const name = element("input", { type: "text", value: room.name, maxlength: 60, placeholder: type.it });
    name.addEventListener("change", () => updateRoom(room.id, { name: D.cleanName(name.value) }));
    const turn = () => {
      const box = D.bounds(room.cells);
      const flip = (cell) => [box.column + D.cellRow(cell) - box.row, box.row + D.cellColumn(cell) - box.column];
      const cells = room.cells.map(flip);
      const ids = cells.every(([c, r]) => D.inGrid(c, r)) ? cells.map(([c, r]) => D.cellId(c, r)).sort((a, b) => a - b) : null;
      if (ids && fits(room.deck, ids, room.id)) updateRoom(room.id, { cells: ids, doors: [] });
      else say("Non c'è spazio per girarla qui.");
    };
    const mode = (tool, text) => button(text, () => arm(state.tool === tool ? null : tool), { class: "airship-tool", "aria-pressed": String(state.tool === tool) });
    card.append(
      element("label", { class: "airship-field" }, element("span", { text: "Nome" }), name),
      element("div", { class: "airship-tools" },
        mode("shape", "Modella"), mode("doors", "Porte"),
        button("Gira", turn, { class: "airship-tool" }),
        button("Demolisci", () => removeRoom(room.id), { class: "airship-tool is-danger" })),
      element("p", { class: "airship-note", text: "Trascina la stanza per spostarla, i pallini agli angoli per ridimensionarla." }),
    );
    return card;
  }

  function fixtureCard(fixture) {
    return element("div", { class: "airship-card" },
      button("‹ Tutte le stanze", () => select(null), { class: "text-button" }),
      element("header", {}, icon(D.KITS[fixture.kit].icon), element("div", {},
        element("h3", { text: fixture.name }), element("p", { text: deckInfo(fixture.deck).name }))),
      badge("ship"), element("p", { text: fixture.text }));
  }

  function summary() {
    const specials = rooms().filter((room) => D.FACILITIES.get(room.type).level).length;
    return facts([
      ["Stanze speciali", `${specials} di ${state.settings.slots}`],
      ["Livello del gruppo", String(state.settings.level)],
    ]);
  }

  function roomList() {
    const parts = [summary()];
    for (const deck of D.DECKS) {
      const here = [
        ...rooms().filter((room) => room.deck === deck.key).map((room) => {
          const type = D.FACILITIES.get(room.type);
          return { id: room.id, label: D.roomLabel(room), kit: type.kit, category: type.category };
        }),
        ...D.FIXTURES.filter((f) => f.deck === deck.key && !f.stairs).map((f) => ({ id: f.id, label: f.name, kit: f.kit, category: "ship" })),
      ];
      const used = rooms().filter((room) => room.deck === deck.key).reduce((sum, room) => sum + room.cells.length, 0);
      const free = [...D.usable[deck.key]].filter((cell) => D.isBuildable(deck.key, cell)).length - used;
      parts.push(
        element("h3", { class: "section-label", text: deck.name }),
        element("ul", { class: "airship-rooms" }, ...here.map((item) => element("li", {},
          element("button", {
            type: "button",
            onclick: () => {
              if (state.deck !== "nave" && state.deck !== deck.key) setDeck(deck.key);
              if (state.deck === "nave" && state.mode === "3d") setDeck(deck.key);
              select(item.id);
            },
          }, icon(D.KITS[item.kit].icon), element("span", { text: item.label }), badge(item.category))))),
        element("p", { class: "airship-note", text: `${count(free, "riquadro libero", "riquadri liberi")}.` }),
      );
    }
    return parts;
  }

  function catalogue() {
    const { filter, settings } = state;
    const list = element("ul", { class: "airship-catalogue" });
    const owned = new Set(rooms().map((room) => room.type));
    const fill = () => {
      const words = fold(filter.query).split(/\s+/).filter(Boolean);
      const types = [...D.FACILITIES.values()].filter((type) =>
        (filter.category === "" || type.category === filter.category) &&
        (!filter.ready || !type.level || (type.level <= settings.level && (type.repeat || !owned.has(type.id)))) &&
        words.every((word) => fold(`${type.it} ${type.en} ${type.text}`).includes(word)));
      list.replaceChildren(...types.map((type) => {
        const armed = state.tool?.type === type.id;
        const item = element("button", {
          type: "button", "aria-pressed": String(armed),
          onclick: () => arm(armed ? null : { type: type.id }),
        },
        icon(D.KITS[type.kit].icon),
        element("span", { class: "airship-type" },
          element("strong", { text: type.it }), element("em", { text: type.en }),
          element("small", { text: type.text }),
          type.needs && element("small", { class: "airship-needs", text: `Serve: ${type.needs}` })),
        element("span", { class: "airship-meta" }, badge(type.category),
          type.level && element("small", { class: type.level > settings.level ? "is-locked" : "", text: `Liv. ${type.level}` }),
          type.level && element("small", { text: D.SPACES[type.space].en })));
        return element("li", {}, item);
      }));
      if (types.length === 0) list.append(element("li", { class: "airship-note", text: "Nessuna stanza trovata." }));
    };

    const query = element("input", { type: "search", placeholder: "Cerca una stanza", value: filter.query, "aria-label": "Cerca una stanza", autocomplete: "off" });
    query.addEventListener("input", () => {
      filter.query = query.value;
      fill();
    });
    const category = element("select", { "aria-label": "Tipo" }, new Option("Tutti i tipi", ""),
      ...Object.entries(CATEGORIES).map(([key, label]) => new Option(label, key)));
    category.value = filter.category;
    category.addEventListener("change", () => {
      filter.category = category.value;
      fill();
    });
    const ready = element("input", { type: "checkbox" });
    ready.checked = filter.ready;
    ready.addEventListener("change", () => {
      filter.ready = ready.checked;
      fill();
    });
    fill();
    return [
      element("div", { class: "airship-filters" }, query, category),
      element("label", { class: "airship-check" }, ready, `Solo quelle adatte al livello ${settings.level}`),
      list,
    ];
  }

  function changeList(list) {
    const cost = list.reduce((sum, change) => sum + change.cost, 0);
    const days = Math.max(0, ...list.map((change) => change.days));
    return [
      element("ul", { class: "airship-changes" }, ...list.map((change) => element("li", {},
        change.text,
        change.cost > 0 && element("small", { text: ` ${change.cost.toLocaleString("it-IT")} mo, ${change.days} giorni` }),
        change.special && element("small", { text: " speciale: si ottiene salendo di livello" })))),
      cost > 0 && element("p", { class: "airship-total", text: `Totale: ${cost.toLocaleString("it-IT")} mo; ${days} giorni, lavorando in contemporanea.` }),
    ];
  }

  function warnings(list) {
    const notes = D.check(list, state.settings);
    if (notes.length === 0) return null;
    return element("div", { class: "airship-warnings" },
      element("h4", { text: "Da chiarire con il DM" }),
      element("ul", {}, ...notes.map((note) => element("li", {}, note.room
        ? button(note.text, () => {
            if (state.deck !== "nave" && state.deck !== note.room.deck) setDeck(note.room.deck);
            select(note.room.id);
          }, { class: "text-button" })
        : note.text))));
  }

  function draftBox() {
    const list = state.draft ? D.changes(state.official, state.draft) : [];
    return element("section", { class: "airship-draft" },
      element("div", { class: "airship-draft-bar" },
        element("h3", { text: "La vostra bozza" }),
        button("↶", undo, { "aria-label": "Annulla", title: "Annulla", disabled: state.undo.length === 0 }),
        button("↷", redo, { "aria-label": "Ripeti", title: "Ripeti", disabled: state.redo.length === 0 })),
      list.length === 0
        ? element("p", { class: "airship-note", text: "Ancora nessuna modifica. La bozza resta su questo dispositivo finché il DM non la approva." })
        : null,
      ...(list.length > 0 ? changeList(list) : []),
      list.length > 0 && warnings(state.draft),
      list.length > 0 && element("div", { class: "airship-tools" },
        button("Invia al DM", sendDraft, { class: "airship-primary" }),
        button("Scarta la bozza", discardDraft, { class: "airship-tool" })),
    );
  }

  function discardDraft() {
    state.undo.push(state.draft ?? state.official);
    state.redo = [];
    state.draft = null;
    state.selected = null;
    saveDraft();
    refresh();
    say("Bozza scartata. Puoi recuperarla con Annulla.");
  }

  function proposalBox() {
    const list = D.changes(state.official, state.proposal);
    const text = D.writeLayout(state.proposal);
    return element("section", { class: "airship-draft" },
      element("h3", { text: "Progetto ricevuto" }),
      element("p", { class: "airship-note", text: "Stai guardando una proposta, non l'aeronave ufficiale." }),
      ...(list.length > 0 ? changeList(list) : [element("p", { text: "È identico all'aeronave attuale." })]),
      warnings(state.proposal),
      element("div", { class: "airship-tools" },
        button("Copia per airship_layout", () => copy(text, "Copiato: incollalo nel foglio config, alla chiave airship_layout."), { class: "airship-primary" }),
        state.settings.build && button("Modifica come bozza", adoptProposal, { class: "airship-tool" }),
        button("Chiudi", closeProposal, { class: "airship-tool" })));
  }

  function closeProposal() {
    state.proposal = null;
    state.selected = null;
    if (location.hash.startsWith(`#${VIEW}/`)) history.replaceState(null, "", `#${VIEW}`);
    refresh();
  }

  function adoptProposal() {
    if (state.draft && !confirm("Hai già una bozza su questo dispositivo: vuoi sostituirla con questo progetto?")) return;
    const adopted = state.proposal;
    state.undo.push(state.draft ?? state.official);
    state.redo = [];
    state.draft = adopted;
    saveDraft();
    closeProposal();
    setBuild(true);
  }

  async function copy(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      say(done);
    } catch {
      window.prompt("Copia questo testo:", text);
    }
  }

  async function sendDraft() {
    const link = `${location.origin}${location.pathname}#${VIEW}/${encodeURIComponent(D.writeLayout(state.draft))}`;
    const changes = D.changes(state.official, state.draft).map((change) => `- ${change.text}`).join("\n");
    const message = `Modifiche proposte per l'aeronave:\n${changes}\n\n${link}`;
    if (coarse.matches && navigator.share) {
      try {
        await navigator.share({ text: message });
        return;
      } catch (error) {
        if (error.name === "AbortError") return;
      }
    }
    copy(message, "Copiato: incollalo in chat al DM.");
  }

  function drawPanel() {
    const body = byId("airship-panel-body");
    const scroll = body.scrollTop;
    const key = `${state.build}/${state.selected}/${Boolean(state.proposal)}`;
    const room = roomById(state.selected);
    const fixture = D.FIXTURES.find((f) => f.id === state.selected);
    const parts = [];
    if (state.proposal) parts.push(proposalBox());
    if (room) parts.push(roomCard(room));
    else if (fixture) parts.push(fixtureCard(fixture));
    else if (state.build) parts.push(...catalogue());
    else parts.push(...roomList());
    if (state.build) parts.push(draftBox());
    else if (state.draft && !state.proposal) {
      parts.unshift(element("p", { class: "airship-banner" }, "Vedi anche le modifiche della tua bozza, non ancora approvate."));
    }
    body.replaceChildren(...parts);
    body.scrollTop = body.dataset.key === key ? scroll : 0;
    body.dataset.key = key;
    byId("airship-fold-title").textContent = room
      ? D.roomLabel(room)
      : fixture?.name ?? (state.tool?.type ? `Costruisci: ${D.FACILITIES.get(state.tool.type).it}` : state.build ? "Catalogo delle stanze" : "Stanze a bordo");
  }

  function refresh({ layout = true } = {}) {
    if (!configured) return;
    drawBars();
    drawPanel();
    if (!visible) return;
    buildPlans();
    if (scene) scene.setLayout(rooms(), state.selected);
    if (layout) alignScene();
  }

  /* ---------- Orders ---------- */

  function showOrder(text) {
    const wanted = text.split(/[,;+]/).map((part) => part.trim()).filter(Boolean);
    const found = wanted.map((part) => D.findOrder(part) ?? { en: part, it: "", text: "" });
    const unknown = found.filter((order) => !order.key).map((order) => order.en);
    if (unknown.length > 0) notify(`bastion_order: ordine "${unknown.join(", ")}" non riconosciuto.`);

    byId("airship-order-name").textContent = found.length > 0 ? found.map((order) => order.en).join(" + ") : "nessuno";
    byId("airship-order-text").textContent = found.length === 1 ? found[0].text : "";
    const able = (key) => {
      if (key === "maintain") return "Tutto il Bastion";
      const names = state.official.filter((room) => D.FACILITIES.get(room.type).order === key).map(D.roomLabel);
      return names.length > 0 ? names.join(", ") : "nessuna stanza a bordo può eseguirlo";
    };
    byId("airship-orders").replaceChildren(
      ...D.ORDERS.map((order) => {
        const current = found.includes(order);
        return element("li", { class: current ? "is-current" : "" },
          element("p", {}, element("strong", { text: order.en }), ` ${order.it}`, current && element("span", { class: "airship-now", text: "In corso" })),
          element("p", { text: order.text }),
          element("p", { class: "airship-note", text: `Chi può eseguirlo: ${able(order.key)}.` }));
      }),
    );
  }

  /* ---------- Entry points ---------- */

  // settings: Map with the rows of the "config" sheet (empty if it failed).
  function configure(settings, defaults) {
    const text = (key, fallback = "") => (settings.get(key) || String(fallback ?? "")).trim();
    const number = (key, fallback) => {
      const value = text(key);
      if (value === "") return fallback;
      const parsed = Number(value);
      if (Number.isInteger(parsed) && parsed >= 0) return parsed;
      notify(`${key}: "${value}" non è un numero intero.`);
      return fallback;
    };
    const choice = (key, options, fallback) => {
      const value = text(key, fallback).toLowerCase();
      if (options.includes(value)) return value;
      notify(`${key}: "${value}" non valido (usa ${options.join(", ")}).`);
      return fallback;
    };

    const level = number("bastion_level", defaults.level);
    state.settings = {
      level,
      slots: number("bastion_slots", D.slotsAtLevel(level)),
      build: !["false", "falso", "0", "no"].includes(text("airship_build").toLowerCase()),
    };
    byId("airship-title").textContent = text("airship_name", defaults.name) || "Aeronave";

    const read = D.readLayout(text("airship_layout", defaults.layout));
    read.problems.forEach((problem) => notify(`airship_layout, ${problem}.`));
    state.official = read.rooms;
    state.officialText = D.writeLayout(read.rooms);

    const saved = recall(DRAFT_KEY);
    if (saved && state.settings.build) {
      const draft = D.readLayout(saved).rooms.map((room) => ({ ...room, id: newId() }));
      state.draft = draft;
      saveDraft(); // forgets the draft once it has become the official layout
    }

    state.light = choice("airship_light", Object.keys(LIGHTS), "giorno");
    const preferred = recall(VIEW_KEY);
    const start = choice("airship_view", ["3d", "schematica"], "3d");
    state.mode = ["3d", "schematica"].includes(preferred) ? preferred : navigator.connection?.saveData ? "schematica" : start;
    showOrder(text("bastion_order"));
    configured = true;
    openShared(shared);
    refresh();
    syncScene();
  }

  let shared = null;
  function openShared(text) {
    if (!text) return;
    const { rooms: list, problems } = D.readLayout(text);
    problems.forEach((problem) => notify(`Progetto, ${problem}.`));
    if (list.length === 0) return;
    state.build = false;
    state.tool = null;
    state.selected = null;
    state.proposal = list.map((room) => ({ ...room, id: newId() }));
  }

  // detail is what follows #aeronave/ (a shared layout), null for other tabs.
  function open(isOpen, detail) {
    visible = isOpen;
    if (!isOpen) {
      scene?.stop();
      return;
    }
    if (detail !== shared) {
      shared = detail;
      if (configured && detail) openShared(detail);
    }
    if (configured) {
      refresh();
      syncScene();
    }
  }

  function setup() {
    const light = byId("airship-light");
    light.append(...Object.entries(LIGHTS).map(([key, label]) => new Option(label, key)));
    light.addEventListener("change", () => {
      state.light = light.value;
      drawBars();
      scene?.setLight(state.light);
    });
    byId("airship-flip").addEventListener("click", () => {
      state.side = -state.side;
      scene?.setView({ side: state.side });
    });
    byId("airship-reset").addEventListener("click", () => scene?.resetCamera());
    byId("airship-build").addEventListener("click", () => setBuild(!state.build));
    byId("airship-fold").addEventListener("click", () => openPanel(byId("airship-main").classList.contains("is-closed")));
    byId("airship-plans").addEventListener("scroll", alignScene, { passive: true });

    const orders = byId("airship-order");
    document.addEventListener("pointerdown", (event) => {
      if (orders.open && !orders.contains(event.target)) orders.open = false;
    });

    let shape = "";
    new ResizeObserver(() => {
      const stage = byId("airship-stage");
      if (!visible || stage.clientWidth === 0) return;
      const next = String(stage.clientWidth > stage.clientHeight * 1.05);
      if (next !== shape) {
        shape = next;
        if (configured) buildPlans();
      }
      scene?.resize();
      alignScene();
    }).observe(byId("airship-stage"));

    document.addEventListener("keydown", (event) => {
      if (!visible) return;
      if (event.key === "Escape") {
        if (orders.open) orders.open = false;
        else if (state.tool) arm(null);
        else if (state.selected) select(null);
        return;
      }
      if (!state.build || event.target.closest("input, select, textarea")) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      const room = roomById(state.selected);
      if (!room) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        removeRoom(room.id);
      }
      const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      if (arrows[event.key] && plans.length > 0) {
        event.preventDefault();
        const [x, y] = arrows[event.key];
        const [dc, dr] = plans[0].geometry.horizontal ? [y, x] : [x, -y];
        const cells = shift(room.cells, dc, dr);
        if (cells && fits(room.deck, cells, room.id)) updateRoom(room.id, { cells, doors: moveDoors(room.doors, dc, dr) });
        else say("Lì non ci sta.");
      }
    });
  }

  setup();
  return { configure, open };
})();
