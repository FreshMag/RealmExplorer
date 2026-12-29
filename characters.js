"use strict";

// Characters tab: filterable list, plus a details dialog addressed as
// #personaggi/<name>. app.js loads the sheet and drives the routing.
window.Characters = (() => {
  const VIEW = "personaggi";
  const NO_FACTION = "Nessuna";
  const ROLES = { amico: "Amico", neutrale: "Neutrale", nemico: "Nemico" };
  const collator = new Intl.Collator("it", { sensitivity: "base", numeric: true });

  let characters = [];
  let byName = new Map();
  let loaded = false;
  let requested = null;

  const byId = (id) => document.getElementById(id);
  const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  const linkTo = (name) => `#${VIEW}/${encodeURIComponent(name)}`;
  const factionLabel = (faction) => (faction === NO_FACTION ? "Senza fazione" : faction);
  const roleLabel = (role) => ROLES[role] ?? capitalize(role);

  // Lowercase without accents, so "citta" finds "Città".
  function fold(text) {
    return text
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/’/g, "'")
      .toLowerCase();
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* ---------- Data ---------- */

  function toCharacter(record) {
    let details = {};
    let broken = false;
    if (record.properties) {
      try {
        details = JSON.parse(record.properties);
        if (details === null || typeof details !== "object") throw new TypeError();
      } catch {
        details = {};
        broken = true;
      }
    }
    const text = (key) => (typeof details[key] === "string" ? details[key].trim() : "");
    const list = (key) => (Array.isArray(details[key]) ? details[key].map(String) : []);

    const character = {
      name: record.name,
      markdown: record.markdown ?? "",
      subtitle: text("sottotitolo"),
      faction: text("fazione") || NO_FACTION,
      role: text("ruolo"),
      state: text("stato"),
      firstMet: text("primo_incontro"),
      order: Number.isFinite(details.ordine) ? details.ordine : 99,
      aliases: list("alias"),
      ties: list("legami"),
      broken,
    };
    character.haystack = fold(
      [character.name, character.subtitle, character.faction, ...character.aliases, character.markdown].join(" "),
    );
    return character;
  }

  /* ---------- Markdown ---------- */

  // Builds DOM nodes instead of HTML strings: sheet text is never parsed as HTML.
  const INLINE =
    /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*(.+?)\*\*|\*([^*]+)\*|`([^`]+)`/g;

  function inline(text) {
    const nodes = [];
    let last = 0;
    for (const match of text.matchAll(INLINE)) {
      if (match.index > last) nodes.push(text.slice(last, match.index));
      last = match.index + match[0].length;

      const [, target, label, linkText, url, strong, emphasis, code] = match;
      if (target !== undefined) {
        nodes.push(characterLink(target, label ?? target));
      } else if (url !== undefined) {
        const link = element("a", "", linkText);
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        nodes.push(link);
      } else if (code !== undefined) {
        nodes.push(element("code", "", code));
      } else {
        const node = element(strong !== undefined ? "strong" : "em");
        node.append(...inline(strong ?? emphasis));
        nodes.push(node);
      }
    }
    if (last < text.length) nodes.push(text.slice(last));
    return nodes;
  }

  function characterLink(name, label) {
    if (!byName.has(name)) return document.createTextNode(label);
    const link = element("a", "", label);
    link.href = linkTo(name);
    return link;
  }

  function renderMarkdown(markdown) {
    const blocks = [];
    let list = null;
    let paragraph = null;

    for (const line of markdown.split(/\r?\n/)) {
      const heading = /^#{1,6}\s+(.+)$/.exec(line);
      const item = /^\s*[-*]\s+(.+)$/.exec(line);

      if (item) {
        paragraph = null;
        if (!list) blocks.push((list = element("ul")));
        const node = element("li");
        node.append(...inline(item[1]));
        list.append(node);
        continue;
      }
      list = null;

      if (heading) {
        paragraph = null;
        const node = element("h4");
        node.append(...inline(heading[1]));
        blocks.push(node);
      } else if (line.trim() === "") {
        paragraph = null;
      } else if (paragraph) {
        paragraph.append(" ", ...inline(line.trim()));
      } else {
        blocks.push((paragraph = element("p")));
        paragraph.append(...inline(line.trim()));
      }
    }
    return blocks;
  }

  /* ---------- List ---------- */

  function roleBadge(role) {
    const badge = element("span", "role", roleLabel(role));
    badge.dataset.role = role;
    return badge;
  }

  function createRow(character) {
    const item = element("li");
    const link = element("a", "character-row");
    link.href = linkTo(character.name);

    const who = element("span", "character-who");
    who.append(element("span", "character-name", character.name));
    if (character.subtitle) who.append(element("span", "character-subtitle", character.subtitle));

    const where = element("span", "character-where");
    where.append(element("span", "character-faction", factionLabel(character.faction)));
    if (character.firstMet) where.append(element("span", "character-met", character.firstMet));

    const status = element("span", "character-status");
    if (character.role) status.append(roleBadge(character.role));
    // Being alive is the norm: the row only points out the exceptions.
    if (character.state && character.state !== "vivo") {
      status.append(element("span", "character-state", capitalize(character.state)));
    }

    link.append(who, where, status);
    item.append(link);
    return item;
  }

  function fillSelect(select, values, label) {
    for (const value of values) select.append(new Option(label(value), value));
  }

  function distinct(key) {
    return [...new Set(characters.map((character) => character[key]))].filter(Boolean).sort(collator.compare);
  }

  function setupList() {
    const list = byId("characters-list");
    const status = byId("characters-status");
    const form = byId("characters-filters");
    const reset = byId("characters-reset");
    const { query, faction, role, state, order } = form.elements;

    const factions = distinct("faction").filter((name) => name !== NO_FACTION);
    if (characters.some((character) => character.faction === NO_FACTION)) factions.push(NO_FACTION);
    fillSelect(faction, factions, factionLabel);
    const roles = distinct("role");
    fillSelect(role, [...Object.keys(ROLES).filter((r) => roles.includes(r)), ...roles.filter((r) => !ROLES[r])], roleLabel);
    fillSelect(state, distinct("state"), capitalize);

    const rows = new Map(characters.map((character) => [character, createRow(character)]));

    const update = () => {
      const words = fold(query.value).split(/\s+/).filter(Boolean);
      const visible = characters.filter(
        (character) =>
          (faction.value === "" || character.faction === faction.value) &&
          (role.value === "" || character.role === role.value) &&
          (state.value === "" || character.state === state.value) &&
          words.every((word) => character.haystack.includes(word)),
      );
      visible.sort(
        (a, b) => (order.value === "incontro" ? a.order - b.order : 0) || collator.compare(a.name, b.name),
      );
      list.replaceChildren(...visible.map((character) => rows.get(character)));

      const filtered = words.length > 0 || [faction, role, state].some((select) => select.value !== "");
      reset.hidden = !filtered;
      if (visible.length === 0) status.textContent = "Nessun personaggio trovato.";
      else if (filtered) status.textContent = `${visible.length} di ${characters.length} personaggi`;
      else status.textContent = characters.length === 1 ? "1 personaggio" : `${characters.length} personaggi`;
    };

    form.addEventListener("input", update);
    form.addEventListener("submit", (event) => event.preventDefault());
    reset.addEventListener("click", () => {
      query.value = faction.value = role.value = state.value = "";
      update();
      query.focus();
    });
    form.hidden = false;
    update();
  }

  /* ---------- Details ---------- */

  function fact(term, value) {
    const group = element("div");
    const description = element("dd");
    description.append(value);
    group.append(element("dt", "", term), description);
    return group;
  }

  function showDetails(character) {
    const dialog = byId("character-dialog");
    byId("character-title").textContent = character.name;
    byId("character-subtitle").textContent = character.subtitle;

    const facts = [fact("Fazione", factionLabel(character.faction))];
    if (character.role) facts.push(fact("Ruolo", roleBadge(character.role)));
    if (character.state) facts.push(fact("Stato", capitalize(character.state)));
    if (character.firstMet) facts.push(fact("Primo incontro", character.firstMet));
    if (character.aliases.length > 0) facts.push(fact("Anche noto come", character.aliases.join(", ")));
    byId("character-facts").replaceChildren(...facts);

    const text = renderMarkdown(character.markdown);
    if (text.length === 0) text.push(element("p", "character-empty", "Non si sa ancora altro."));
    byId("character-text").replaceChildren(...text);

    const ties = character.ties.filter((name) => byName.has(name));
    byId("character-ties").hidden = ties.length === 0;
    byId("character-ties-list").replaceChildren(
      ...ties.map((name) => {
        const item = element("li");
        item.append(characterLink(name, name));
        return item;
      }),
    );

    if (!dialog.open) dialog.showModal();
    byId("character-body").scrollTop = 0;
  }

  // name is null when the address points to the list or to another tab.
  function open(name) {
    requested = name;
    if (!loaded) return;
    const dialog = byId("character-dialog");
    const character = name === null ? undefined : byName.get(name);
    if (character) {
      showDetails(character);
      return;
    }
    if (dialog.open) dialog.close();
    if (name) {
      notify(`"${name}" non è tra i personaggi conosciuti.`);
      history.replaceState(null, "", `#${VIEW}`);
    }
  }

  function setupDialog() {
    const dialog = byId("character-dialog");
    byId("character-close").addEventListener("click", () => dialog.close());
    // The dialog has no padding, so only a click on the backdrop hits it directly.
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      if (location.hash.startsWith(`#${VIEW}/`)) history.replaceState(null, "", `#${VIEW}`);
      requested = null;
    });
  }

  function load(records) {
    characters = records.filter((record) => record.name).map(toCharacter);
    byName = new Map(characters.map((character) => [character.name, character]));
    loaded = true;

    const broken = characters.filter((character) => character.broken).map((character) => character.name);
    if (broken.length > 0) notify(`Colonna properties non valida per: ${broken.join(", ")}.`);

    if (characters.length === 0) {
      byId("characters-status").textContent = "Non c'è ancora nessun personaggio.";
    } else {
      setupList();
    }
    setupDialog();
    open(requested);
  }

  return { load, open };
})();
