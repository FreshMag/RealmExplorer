"use strict";

// Airship tab: the bastion's order, the plan of the three decks with its build
// mode, and the panel beside it. scene.js adds the 3D view on demand.
//
// Building only ever changes a draft kept in this browser. The official layout
// comes from the "airship_layout" setting, which the DM edits by hand.
window.Airship = (() => {
  const D = window.AirshipData;
  const VIEW = "aeronave";
  const DRAFT_KEY = "realm-explorer-airship-draft-2"; // 2: the smaller hull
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
    tool: null, // { type, space } to place a room, "shape" or "doors" to edit one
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

  // Rooms keep the space they were built with: 1-4 squares if Cramped, 5-16 if
  // Roomy, 17-36 if Vast. Only roomCard() can move them to another one.
  const spaceIndexOf = (room) => D.spaceIndex(room.cells.length);
  const limits = (space) => `una stanza ${D.SPACES[space].en} va da ${D.SPACES[space].min} a ${D.SPACES[space].max} riquadri`;

  const free = (deck, ignore = null) => D.freeCells(rooms(), deck, ignore);
  function fits(cells, space, available) {
    return D.fitsSpace(space, cells.length) && cells.every((cell) => available.has(cell)) && D.isConnected(cells);
  }
  // Why some squares cannot be a room of that space.
  function refusal(deck, cells, space) {
    if (cells.length > 0 && !D.fitsSpace(space, cells.length)) return `Sono ${count(cells.length, "riquadro", "riquadri")}: ${limits(space)}.`;
    return deck === "ponte" ? "Sul ponte si costruisce solo dentro il cassero." : "Lì non ci sta: serve spazio libero dentro lo scafo.";
  }

  function placeRoom(deck, cells, typeId) {
    const type = D.FACILITIES.get(typeId);
    const room = { id: newId(), deck, type: typeId, cells, name: "", doors: [] };
    state.tool = null;
    state.selected = room.id;
    commit((list) => [...list, room]);
    say(`Aggiunta alla bozza: ${type.it}, ${D.spaceOf(cells.length).en} da ${count(cells.length, "riquadro", "riquadri")}.`);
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
      const { en } = D.SPACES[tool.space];
      say(coarse.matches ? `Tocca dove costruirla: ${en}, ${D.spaceRange(tool.space)}.` : `${en}, ${D.spaceRange(tool.space)}: clicca un punto libero, oppure trascina per scegliere la misura.`);
    } else if (tool === "shape") {
      const room = roomById(state.selected);
      say(`Tocca o trascina sui riquadri per aggiungerli o toglierli: ${D.spaceRange(spaceIndexOf(room))}, ora ${room.cells.length}.`);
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
    const space = spaceIndexOf(room);
    if (!D.fitsSpace(space, sorted.length)) {
      return say(sorted.length === 0 ? "Per toglierla del tutto usa Demolisci." : `Così sarebbero ${sorted.length}: ${limits(space)}.`);
    }
    if (!fits(sorted, space, free(room.deck, room.id))) return say("Così non si può: i riquadri devono essere liberi e restare collegati.");
    updateRoom(room.id, { cells: sorted });
    say(`${D.roomLabel(room)}: ${sorted.length} riquadri su ${D.SPACES[space].max}.`);
  }

  // Moves a room to another space, growing or shrinking it where it stands.
  function setSpace(room, space) {
    const own = new Set(room.cells);
    const available = free(room.deck, room.id);
    const door = D.doorsOf(room, rooms())[0]?.[0] ?? room.cells[0];
    const cells = space > spaceIndexOf(room) ? D.fitRoom(available, room.cells, space) : D.fitRoom(own, [door], space);
    if (!cells) return say(`Qui non c'è posto: ${limits(space)}. Spostala o libera dello spazio.`);
    updateRoom(room.id, { cells });
    say(`${D.roomLabel(room)} ora è ${D.SPACES[space].en}: ${count(cells.length, "riquadro", "riquadri")}.`);
  }

  function toggleDoor(room, inside, outside) {
    const all = rooms();
    const current = D.doorsOf(room, all);
    const same = ([a, b]) => a === inside && b === outside;
    if (!D.usable[room.deck].has(outside)) return say("Lì c'è la fiancata: niente porte sul vuoto.");
    if (D.isBulkhead(room.deck, inside, outside)) return say("Dal cassero si esce solo dal suo ingresso, al centro.");
    if (!D.isWalkable(room.deck, outside)) return say(`Lì c'è già: ${D.fixtureCells[room.deck].get(outside).name}.`);
    if (current.some(same) && current.length === 1) return say("Serve almeno una porta: aprine prima un'altra.");
    updateRoom(room.id, { doors: current.some(same) ? current.filter((door) => !same(door)) : [...current, [inside, outside]] });
  }

  /* ---------- Plan drawing ---------- */

  const FRAME = { from: -1.7, to: D.ROWS + 2, left: -1.25, right: D.COLUMNS + 1.25 }; // rows and columns shown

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
  const guns = D.CANNONS.map(([column, row, back]) => ({ prop: "cannon", column: column + 0.5, row: row + 0.5, back }));

  // A room (or any set of squares) as it looks on board: where it touches the
  // sides of the ship it follows their curve.
  const floorOf = (geometry, deck, cells) => D.region(deck, cells).pieces.map(({ shape: points }) => pathOf(geometry, points)).join("");
  const wallsOf = (geometry, deck, cells) => D.region(deck, cells).walls.map(({ line }) => segment(geometry, line)).join("");
  const rimOf = (geometry, deck, cells) =>
    wallsOf(geometry, deck, cells) + D.region(deck, cells).hull.map((curve) => pathOf(geometry, curve).slice(0, -1)).join("");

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
      { transform: `translate(${x.toFixed(3)} ${y.toFixed(3)}) rotate(${geometry.turn[item.back] - (item.turn ?? 0)})` },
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

  // The castle seen from above without its roof: outer walls and entrance.
  function castleShapes(geometry, over) {
    if (over) return [];
    const end = D.CASTLE_ROWS;
    const half = (row) => deckInfo("ponte").halfWidth(row) / D.CELL;
    const middle = D.COLUMNS / 2;
    const steps = Array.from({ length: 13 }, (_, i) => -0.5 + ((end + 0.5) * i) / 12);
    const outline = [
      ...steps.map((row) => [middle - half(row), row]).reverse(),
      ...steps.map((row) => [middle + half(row), row]),
    ];
    const wall = [[middle - 0.45, end], ...outline, [middle + 0.45, end]]; // open at the entrance
    return [
      shape("path", { d: pathOf(geometry, outline), class: "plan-castle" }),
      shape("path", { d: pathOf(geometry, wall).slice(0, -1), class: "plan-bulkhead" }),
    ];
  }

  // Handles only make sense for rectangles, whole or trimmed by what is around.
  function isTrimmed(room) {
    const box = D.bounds(room.cells);
    return D.trim(free(room.deck, room.id), D.rectangle(box.column, box.row, box.width, box.length), room.cells[0]).length === room.cells.length;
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

    if (deck === "ponte") svg.append(...castleShapes(geometry, over));
    if (!over) svg.append(shape("g", { class: "plan-clutter" }, ...[...D.clutter(deck, layout), ...(deck === "ponte" ? guns : [])].map((item) => sprite(geometry, item))));
    if (editing) {
      // Everything that is not marked by the grid belongs to the ship.
      if (deck === "ponte") {
        const { halfWidth, end } = deckInfo(deck);
        const rows = Array.from({ length: 29 }, (_, i) => D.CASTLE_ROWS + ((end - 0.05 - D.CASTLE_ROWS) * i) / 28);
        const edge = (side) => rows.map((row) => [D.COLUMNS / 2 + (side * (halfWidth(row) - 0.15)) / D.CELL, row]);
        svg.append(shape("path", { d: pathOf(geometry, [...edge(-1), ...edge(1).reverse()]), class: "plan-closed" }));
      }
      const plots = [...D.buildable[deck]];
      svg.append(
        shape("path", { d: floorOf(geometry, deck, plots), class: "plan-grid" }),
        shape("path", { d: plots.map((cell) => rimOf(geometry, deck, [cell])).join(""), class: "plan-grid-lines" }),
      );
      const names = shape("g", { class: "plan-axis" });
      for (let c = 0; c < D.COLUMNS; c++) {
        const [x, y] = geometry.at(c + 0.5, geometry.horizontal ? -1.2 : D.ROWS + 1.4);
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
      ...D.FIXTURES.filter((f) => f.deck === deck && !f.above).map((f) => ({
        id: f.id, cells: f.cells, label: f.name, kit: f.kit, category: "ship", doors: f.doors ?? [], quiet: f.walk || f.cells.length < 3, bare: f.walk, fixed: true,
      })),
      ...layout.filter((room) => room.deck === deck).map((room) => {
        const type = D.FACILITIES.get(room.type);
        return { id: room.id, cells: room.cells, label: D.roomLabel(room), kit: type.kit, category: type.category, doors: D.doorsOf(room, layout) };
      }),
    ];
    const names = shape("g", { class: "plan-names" });
    for (const space of spaces) {
      const group = shape("g", {
        class: `plan-room${space.fixed ? " is-fixed" : ""}${space.bare ? " is-bare" : ""}${space.id === state.selected ? " is-selected" : ""}`,
        "data-room": space.id, "data-category": space.category, tabindex: 0, role: "button",
        "aria-label": `${space.label}, ${count(space.cells.length, "riquadro", "riquadri")}`,
      });
      const title = shape("title");
      title.textContent = space.label;
      group.append(title, shape("path", { d: floorOf(geometry, deck, space.cells), class: "plan-floor" }));
      if (!over && space.kit) for (const item of D.furnish(deck, space.kit, space.cells, space.doors)) group.append(sprite(geometry, item));
      if (!space.quiet) {
        group.append(shape("path", { d: wallsOf(geometry, deck, space.cells), class: "plan-wall" }));
        for (const door of space.doors) group.append(shape("path", { d: doorPath(geometry, door), class: "plan-door" }));
        const label = labelOf(geometry, space.label, space.cells);
        if (label) names.append(label);
      }
      svg.append(group);
    }
    if (deck === "ponte" && !layout.some((room) => room.deck === deck)) {
      names.append(labelOf(geometry, "Cassero", [...D.buildable[deck]]));
    }
    svg.append(names);

    const selected = layout.find((room) => room.id === state.selected && room.deck === deck);
    if (selected && editing) {
      svg.append(shape("path", { d: rimOf(geometry, deck, selected.cells), class: "plan-outline" }));
      const box = D.bounds(selected.cells);
      if (!state.tool && isTrimmed(selected)) {
        for (const [cx, cy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const [x, y] = geometry.at(box.column + cx * box.width, box.row + cy * box.length);
          svg.append(shape("g", { class: "plan-handle", "data-corner": `${cx}${cy}` },
            shape("circle", { cx: x, cy: y, r: 0.62, class: "plan-handle-area" }),
            shape("circle", { cx: x, cy: y, r: 0.2 })));
        }
      }
    }
    plan.ghost = shape("g", { class: "plan-ghost" }, shape("path"), shape("path", { class: "plan-ghost-rim" }));
    svg.append(plan.ghost);
    drawGhost(plan);
  }

  function drawGhost(plan) {
    const ghost = state.ghost?.deck === plan.deck ? state.ghost : null;
    const [fill, rim] = plan.ghost.children;
    fill.setAttribute("d", ghost ? floorOf(plan.geometry, plan.deck, ghost.cells) : "");
    rim.setAttribute("d", ghost ? rimOf(plan.geometry, plan.deck, ghost.cells) : "");
    plan.ghost.classList.toggle("is-bad", Boolean(ghost && !ghost.ok));
  }
  function showGhost(deck, cells, ok, from = null) {
    state.ghost = cells ? { deck, cells, ok, from } : null;
    plans.forEach(drawGhost);
  }

  /* ---------- Pointer ---------- */

  function gridPoint(plan, event) {
    const matrix = plan.svg.getScreenCTM().inverse();
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return plan.geometry.back(point.x, point.y);
  }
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
      const cell = D.ownerAt(deck, ...start);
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
          const cell = D.ownerAt(deck, ...gridPoint(plan, event));
          if (cell !== null && state.ghost?.deck === deck && state.ghost.from === cell) return;
          const cells = cell === null ? null : D.fitRoom(free(deck), [cell], state.tool.space);
          showGhost(deck, cells ?? (cell === null ? null : [cell]), Boolean(cells), cell);
        }
        return;
      }
      if (event.pointerId !== drag.id) return;
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 5) drag.moved = true;
      if (!drag.moved) return;
      const point = gridPoint(plan, event);

      if (drag.kind === "draw") {
        // Starting from the curved edge counts as starting from the square there.
        let box = between(clampCell(drag.start), clampCell(point));
        if (!box.includes(drag.cell)) box = between(drag.cell, clampCell(point));
        const cells = D.trim(free(deck), box, drag.cell);
        drag.result = cells;
        preview(deck, cells, box, state.tool.space, free(deck));
      } else if (drag.kind === "paint") {
        const cell = D.ownerAt(deck, ...point);
        if (cell !== null) drag.cells.add(cell);
        showGhost(deck, [...drag.cells], drag.adding);
      } else if (drag.kind === "resize") {
        // A corner sits between squares: round towards the side being pulled.
        const nudge = drag.corner.map((c) => (c ? -0.5 : 0.5));
        const box = between(drag.fixed, clampCell([point[0] + nudge[0], point[1] + nudge[1]]));
        const available = free(deck, state.selected);
        const cells = D.trim(available, box, drag.fixed);
        drag.result = cells;
        preview(deck, cells, box, spaceIndexOf(roomById(state.selected)), available);
      } else if (drag.kind === "move") {
        const dc = Math.round(point[0] - drag.start[0]);
        const dr = Math.round(point[1] - drag.start[1]);
        drag.shift = [dc, dr];
        drag.result = moved(drag.room, dc, dr);
        showGhost(deck, drag.result ?? shift(drag.room.cells, dc, dr) ?? drag.room.cells, Boolean(drag.result));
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
        else say(refusal(deck, done.result ?? [], state.tool.space));
      } else if (done.kind === "resize" || done.kind === "move") {
        const room = done.room ?? roomById(state.selected);
        state.selected = room.id;
        if (!ghost?.ok) {
          say(done.kind === "move" ? noRoom(room) : refusal(deck, done.result ?? [], spaceIndexOf(room)));
          return refresh({ layout: false });
        }
        const cells = done.result.sort((a, b) => a - b);
        if (cells.join() === room.cells.join()) return refresh({ layout: false });
        updateRoom(room.id, { cells, doors: done.kind === "move" ? moveDoors(room.doors, ...done.shift) : room.doors });
        say(`${D.roomLabel(room)}: ${count(cells.length, "riquadro", "riquadri")} su ${D.SPACES[spaceIndexOf(room)].max}.`);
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
  // Where a room ends up when it is moved: the same shape if there is space,
  // otherwise its rectangle trimmed by the hull and the other rooms.
  function moved(room, dc, dr) {
    const available = free(room.deck, room.id);
    const space = spaceIndexOf(room);
    const cells = shift(room.cells, dc, dr);
    if (cells && fits(cells, space, available)) return cells;
    const box = D.bounds(room.cells);
    const [c1, r1] = [Math.max(0, box.column + dc), Math.max(0, box.row + dr)];
    const [c2, r2] = [Math.min(D.COLUMNS, box.column + dc + box.width), Math.min(D.ROWS, box.row + dr + box.length)];
    if (c1 >= c2 || r1 >= r2) return null;
    const trimmed = D.trim(available, D.rectangle(c1, r1, c2 - c1, r2 - r1));
    return fits(trimmed, space, available) ? trimmed : null;
  }
  const noRoom = (room) => `Lì non ci sta: ${limits(spaceIndexOf(room))}.`;

  // While dragging: what the room would be, with its size against the limits.
  function preview(deck, cells, box, space, available) {
    const ok = fits(cells, space, available);
    showGhost(deck, cells.length > 0 ? cells : box, ok);
    const { en, min, max } = D.SPACES[space];
    say(cells.length > 0 ? `${count(cells.length, "riquadro", "riquadri")} (${en}: ${min}-${max})` : refusal(deck, cells, space));
  }

  const moveDoors = (doors, dc, dr) => doors.map((door) => shift(door, dc, dr)).filter(Boolean);

  function tap(plan, { cell, start, target }) {
    const { deck } = plan;
    if (state.build && state.tool?.type) {
      const { type, space } = state.tool;
      const available = free(deck);
      const cells = cell === null ? null : D.fitRoom(available, [cell], space);
      if (cells) placeRoom(deck, cells, type);
      else if (available.has(cell)) say(`Qui non c'è abbastanza posto: ${limits(space)}.`);
      else say(refusal(deck, [], space));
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
    const space = D.spaceOf(squaresUsed);
    return facts([
      ["Spazio", `${space.it} (${space.en}), ${squaresUsed} riquadri su ${space.max}`],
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
      const inside = cells.every(([c, r]) => D.inGrid(c, r));
      const turned = inside && moved({ ...room, cells: cells.map(([c, r]) => D.cellId(c, r)).sort((a, b) => a - b) }, 0, 0);
      if (turned) updateRoom(room.id, { cells: turned, doors: [] });
      else say(`Non c'è posto per girarla qui: ${limits(spaceIndexOf(room))}.`);
    };
    // By the rules a room can be enlarged, never reduced: that is only for new ones.
    const current = spaceIndexOf(room);
    const old = D.pairUp(state.official, rooms()).pairs.get(room);
    const least = old ? spaceIndexOf(old) : 0;
    const spaces = type.spaces.length < 2 ? null : element("div", { class: "airship-field" },
      element("span", { text: "Cambia spazio" }),
      element("div", { class: "airship-spaces", role: "group", "aria-label": "Spazio" }, ...type.spaces.map((space) =>
        element("button", {
          type: "button", "aria-pressed": String(space === current), disabled: space < least,
          title: space < least ? "Le regole non prevedono di rimpicciolire una stanza già costruita." : null,
          onclick: () => space !== current && setSpace(room, space),
        }, D.SPACES[space].en, element("small", { text: D.spaceRange(space) })))));
    const mode = (tool, text) => button(text, () => arm(state.tool === tool ? null : tool), { class: "airship-tool", "aria-pressed": String(state.tool === tool) });
    card.append(
      ...(spaces ? [spaces] : []),
      element("label", { class: "airship-field" }, element("span", { text: "Nome" }), name),
      element("div", { class: "airship-tools" },
        mode("shape", "Modella"), mode("doors", "Porte"),
        button("Gira", turn, { class: "airship-tool" }),
        button("Demolisci", () => removeRoom(room.id), { class: "airship-tool is-danger" })),
      element("p", { class: "airship-note", text: `Trascina la stanza per spostarla e i pallini agli angoli per ridimensionarla, sempre tra ${D.SPACES[current].min} e ${D.SPACES[current].max} riquadri. Vicino allo scafo si adatta da sola; con Modella scegli tu i riquadri.` }),
    );
    return card;
  }

  function fixtureCard(fixture) {
    return element("div", { class: "airship-card" },
      button("‹ Tutte le stanze", () => select(null), { class: "text-button" }),
      element("header", {}, fixture.kit && icon(D.KITS[fixture.kit].icon), element("div", {},
        element("h3", { text: fixture.name }), element("p", { text: deckInfo(fixture.deck).name }))),
      badge("ship"), element("p", { text: fixture.text }));
  }

  function summary() {
    const specials = rooms().filter((room) => D.FACILITIES.get(room.type).level).length;
    const used = rooms().reduce((sum, room) => sum + room.cells.length, 0);
    const total = D.DECK_KEYS.reduce((sum, key) => sum + D.buildable[key].size, 0);
    return facts([
      ["Riquadri usati", `${used} di ${total}`],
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
        ...D.FIXTURES.filter((f) => f.deck === deck.key && !f.stairs && !f.walk).map((f) => ({ id: f.id, label: f.name, kit: f.kit, category: "ship" })),
      ];
      const used = rooms().filter((room) => room.deck === deck.key).reduce((sum, room) => sum + room.cells.length, 0);
      const left = D.buildable[deck.key].size - used;
      parts.push(
        element("h3", { class: "section-label", text: deck.name }),
        element("ul", { class: "airship-rooms" }, ...here.map((item) => element("li", {},
          element("button", {
            type: "button",
            onclick: () => {
              // The helm stands on the roof: only the whole ship shows it.
              const above = D.FIXTURES.some((f) => f.id === item.id && f.above);
              if (above && state.mode === "3d") setDeck("nave");
              else if (state.deck !== "nave" && state.deck !== deck.key) setDeck(deck.key);
              if (state.deck === "nave" && state.mode === "3d" && !above) setDeck(deck.key);
              select(item.id);
            },
          }, icon(D.KITS[item.kit].icon), element("span", { text: item.label }), badge(item.category))))),
        element("p", { class: "airship-note", text: `${count(left, "riquadro libero", "riquadri liberi")}${deck.key === "ponte" ? " nel cassero" : ""}.` }),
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
        const about = [
          icon(D.KITS[type.kit].icon),
          element("span", { class: "airship-type" },
            element("strong", { text: type.it }), element("em", { text: type.en }),
            element("small", { text: type.text }),
            type.needs && element("small", { class: "airship-needs", text: `Serve: ${type.needs}` })),
          element("span", { class: "airship-meta" }, badge(type.category),
            type.level && element("small", { class: type.level > settings.level ? "is-locked" : "", text: `Liv. ${type.level}` }),
            type.level && element("small", { text: D.SPACES[type.space].en, title: D.spaceRange(type.space) })),
        ];
        // Special rooms come in one space only; the basic ones let you choose.
        if (type.level) {
          return element("li", {}, element("button", {
            type: "button", class: "airship-entry", "aria-pressed": String(armed),
            onclick: () => arm(armed ? null : { type: type.id, space: type.space }),
          }, ...about));
        }
        return element("li", {}, element("div", { class: `airship-entry${armed ? " is-armed" : ""}` }, ...about),
          element("div", { class: "airship-spaces", role: "group", "aria-label": `${type.it}: spazio` }, ...D.SPACES.map((space, index) => {
            const chosen = armed && state.tool.space === index;
            return element("button", {
              type: "button", "aria-pressed": String(chosen), title: `${space.cost.toLocaleString("it-IT")} mo, ${space.days} giorni`,
              onclick: () => arm(chosen ? null : { type: type.id, space: index }),
            }, space.en, element("small", { text: D.spaceRange(index) }));
          })));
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
      : fixture?.name ?? (state.tool?.type ? `Costruisci: ${D.FACILITIES.get(state.tool.type).it}, ${D.SPACES[state.tool.space].en}` : state.build ? "Catalogo delle stanze" : "Stanze a bordo");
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
        if (cells && fits(cells, spaceIndexOf(room), free(room.deck, room.id))) updateRoom(room.id, { cells, doors: moveDoors(room.doors, dc, dr) });
        else say("Da quella parte non c'è posto per la stanza così com'è.");
      }
    });
  }

  setup();
  return { configure, open };
})();
