"use strict";

// Airship data shared by the 2D plan, the 3D scene and tools/airship/build.mjs:
// hull shape, decks, facility catalogue, layout format and building rules.
// Nothing here touches the page.
window.AirshipData = (() => {
  /* ---------- Hull ---------- */

  const CELL = 1.5; // metres per square (5 feet)
  const COLUMNS = 9; // A (port) to I (starboard)
  const ROWS = 26; // 1 (stern) to 26 (bow)
  const DECK_HEIGHT = 3;

  // Half width of the hull in metres at a given row, stern to bow.
  const DECKS = [
    {
      key: "ponte",
      name: "Ponte principale",
      short: "Ponte",
      floor: 0,
      outline: [[-0.5, 5], [2, 6.4], [4, 7.05], [18, 7.05], [20.5, 6.2], [23.5, 4], [25.5, 1.9], [27, 0.12]],
    },
    {
      key: "sottocoperta",
      name: "Sottocoperta",
      short: "Sottocoperta",
      floor: -DECK_HEIGHT,
      outline: [[-0.2, 4.5], [2, 6.1], [4, 6.95], [18, 6.95], [20, 6.1], [23, 3.9], [25, 1.7], [26.2, 0.12]],
    },
    {
      key: "stiva",
      name: "Stiva",
      short: "Stiva",
      floor: -2 * DECK_HEIGHT,
      outline: [[0.4, 2.4], [2, 3.9], [4, 5.45], [17, 5.45], [20, 4.2], [22.5, 2.2], [24.5, 0.12]],
    },
  ];
  const DECK_KEYS = DECKS.map((deck) => deck.key);

  // Monotone cubic interpolation: smooth, and never wider than the points say.
  function makeCurve(points) {
    const n = points.length;
    const slopes = [];
    for (let i = 0; i < n - 1; i++) {
      slopes.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
    }
    const tangents = points.map((_, i) => {
      if (i === 0) return slopes[0];
      if (i === n - 1) return slopes[n - 2];
      const [a, b] = [slopes[i - 1], slopes[i]];
      return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
    });
    return (x) => {
      if (x < points[0][0] || x > points[n - 1][0]) return 0;
      let i = 0;
      while (i < n - 2 && x > points[i + 1][0]) i++;
      const h = points[i + 1][0] - points[i][0];
      const t = (x - points[i][0]) / h;
      return (
        points[i][1] * (1 + 2 * t) * (1 - t) ** 2 +
        tangents[i] * h * t * (1 - t) ** 2 +
        points[i + 1][1] * t * t * (3 - 2 * t) +
        tangents[i + 1] * h * t * t * (t - 1)
      );
    };
  }

  for (const deck of DECKS) {
    deck.halfWidth = makeCurve(deck.outline);
    deck.start = deck.outline[0][0];
    deck.end = deck.outline[deck.outline.length - 1][0];
  }

  // Cross-sections of the hull, top to bottom: height and a function that
  // turns u (0 stern, 1 bow) into [row, half width in metres].
  const HULL_LEVELS = (() => {
    const lerp = (a, b, t) => a + (b - a) * t;
    const side = (deck) => (u) => {
      const row = lerp(deck.start, deck.end, u);
      return [row, Math.max(0.06, deck.halfWidth(row))];
    };
    const mix = (a, b, t) => (u) => a(u).map((value, i) => lerp(value, b(u)[i], t));
    const shape = (base, width, stern = 0, bow = 0) => (u) => {
      const [row, half] = base(u);
      return [row + lerp(stern, bow, u), Math.max(0.05, half * width)];
    };
    const [main, lower, hold] = DECKS.map(side);
    return [
      [1.1, shape(main, 1.02, -0.25, 0.5)],
      [0.5, shape(main, 1.012, -0.12, 0.25)],
      [0, main],
      [-1.5, shape(mix(main, lower, 0.5), 1.012)],
      [-3, lower],
      [-4.5, shape(mix(lower, hold, 0.42), 1.01)],
      [-6, hold],
      [-6.9, shape(hold, 0.72, 0.5, -0.6)],
      [-7.6, shape(hold, 0.3, 1, -1.4)],
      [-7.85, shape(hold, 0.06, 1.2, -1.8)],
    ];
  })();

  // Closed outline of the hull at a height, as [row, metres from the centre].
  function hullOutline(height, inset = 0, steps = 34) {
    let index = 0;
    while (index < HULL_LEVELS.length - 2 && height < HULL_LEVELS[index + 1][0]) index++;
    const [[top, a], [bottom, b]] = [HULL_LEVELS[index], HULL_LEVELS[index + 1]];
    const t = Math.min(1, Math.max(0, (top - height) / (top - bottom)));
    const side = Array.from({ length: steps + 1 }, (_, i) => {
      const u = i / steps;
      const [p, q] = [a(u), b(u)];
      const row = p[0] + (q[0] - p[0]) * t + inset * (0.8 - 2.8 * u);
      return [row, Math.max(0.02, p[1] + (q[1] - p[1]) * t - inset)];
    });
    return [...side, ...side.map(([row, half]) => [row, -half]).reverse()];
  }

  /* ---------- Squares ---------- */

  const cellId = (column, row) => row * COLUMNS + column;
  const cellColumn = (cell) => cell % COLUMNS;
  const cellRow = (cell) => Math.floor(cell / COLUMNS);
  const cellName = (cell) => String.fromCharCode(65 + cellColumn(cell)) + (cellRow(cell) + 1);
  const inGrid = (column, row) => column >= 0 && column < COLUMNS && row >= 0 && row < ROWS;

  function readCell(text) {
    const match = /^([a-i])(\d{1,2})$/i.exec(text.trim());
    if (!match) return null;
    const row = Number(match[2]) - 1;
    return row >= 0 && row < ROWS ? cellId(match[1].toUpperCase().charCodeAt(0) - 65, row) : null;
  }

  function rectangle(column, row, width, length) {
    const cells = [];
    for (let r = row; r < row + length; r++) {
      for (let c = column; c < column + width; c++) cells.push(cellId(c, r));
    }
    return cells;
  }

  function bounds(cells) {
    const columns = cells.map(cellColumn);
    const rows = cells.map(cellRow);
    const column = Math.min(...columns);
    const row = Math.min(...rows);
    return { column, row, width: Math.max(...columns) - column + 1, length: Math.max(...rows) - row + 1 };
  }

  const isRectangle = (cells) => {
    const box = bounds(cells);
    return box.width * box.length === cells.length;
  };

  const SIDES = [[1, 0], [0, 1], [-1, 0], [0, -1]]; // [column, row] steps

  function neighbour(cell, [dc, dr]) {
    const column = cellColumn(cell) + dc;
    const row = cellRow(cell) + dr;
    return inGrid(column, row) ? cellId(column, row) : null;
  }

  function isConnected(cells) {
    const all = new Set(cells);
    const seen = new Set([cells[0]]);
    const queue = [cells[0]];
    while (queue.length > 0) {
      const cell = queue.pop();
      for (const side of SIDES) {
        const next = neighbour(cell, side);
        if (next !== null && all.has(next) && !seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return seen.size === all.size;
  }

  // Parts of the ship itself: they cannot be moved or built over.
  const FIXTURES = [
    { id: "timone", deck: "ponte", name: "Timone", cells: rectangle(3, 1, 3, 2), kit: "timone", open: true,
      text: "Da qui si governa l'aeronave. È il posto di chi sta alla navigazione." },
    { id: "botola", deck: "ponte", name: "Botola", cells: rectangle(4, 12, 1, 2), kit: "botola", stairs: true,
      text: "Scende in sottocoperta." },
    { id: "motori", deck: "sottocoperta", name: "Sala motori", cells: rectangle(2, 0, 5, 3), kit: "motori",
      text: "Il cuore elementale che tiene in aria la nave, e le trasmissioni delle eliche." },
    { id: "scale", deck: "sottocoperta", name: "Scale", cells: rectangle(4, 12, 1, 2), kit: "scale", stairs: true,
      text: "Salgono al ponte principale e scendono nella stiva." },
    { id: "fax", deck: "sottocoperta", name: "Fax del Caveau", cells: rectangle(8, 12, 1, 1), kit: "fax", open: true,
      text: "Riceve messaggi e oggetti a bordo, e manda messaggi agli indirizzi della Rubrica." },
    { id: "scala-stiva", deck: "stiva", name: "Scale", cells: rectangle(4, 12, 1, 2), kit: "scale", stairs: true,
      text: "Salgono in sottocoperta." },
  ];

  const usable = Object.fromEntries(
    DECKS.map((deck) => {
      const cells = new Set();
      for (let row = 0; row < ROWS; row++) {
        const half = Math.min(deck.halfWidth(row), deck.halfWidth(row + 1));
        for (let column = 0; column < COLUMNS; column++) {
          const edge = Math.max(Math.abs(column - COLUMNS / 2), Math.abs(column + 1 - COLUMNS / 2)) * CELL;
          if (half >= edge) cells.add(cellId(column, row));
        }
      }
      return [deck.key, cells];
    }),
  );
  const fixtureCells = Object.fromEntries(
    DECK_KEYS.map((key) => [
      key,
      new Map(FIXTURES.filter((f) => f.deck === key).flatMap((f) => f.cells.map((cell) => [cell, f]))),
    ]),
  );
  const isBuildable = (deck, cell) => usable[deck].has(cell) && !fixtureCells[deck].has(cell);

  /* ---------- Orders ---------- */

  const ORDERS = [
    { key: "maintain", en: "Maintain", it: "Mantenimento",
      text: "Vale per tutto il Bastion: gli aiutanti pensano alla manutenzione e nessuna sala riceve altri ordini. Il DM tira sulla tabella degli eventi." },
    { key: "craft", en: "Craft", it: "Fabbricazione",
      text: "Gli aiutanti fabbricano un oggetto che la sala è in grado di produrre." },
    { key: "empower", en: "Empower", it: "Potenziamento",
      text: "La sala concede un beneficio temporaneo a voi o a qualcun altro." },
    { key: "harvest", en: "Harvest", it: "Raccolta",
      text: "Gli aiutanti raccolgono ciò che la sala produce." },
    { key: "recruit", en: "Recruit", it: "Reclutamento",
      text: "Gli aiutanti portano a bordo nuove creature, per esempio i difensori del Bastion." },
    { key: "research", en: "Research", it: "Ricerca",
      text: "Gli aiutanti raccolgono informazioni." },
    { key: "trade", en: "Trade", it: "Commercio",
      text: "Gli aiutanti comprano o vendono i beni e i servizi della sala." },
  ];

  function findOrder(text) {
    const wanted = text.trim().toLowerCase();
    return ORDERS.find((order) => [order.key, order.it.toLowerCase()].includes(wanted));
  }

  /* ---------- Catalogue ---------- */

  const SPACES = [
    { key: "cramped", en: "Cramped", it: "Angusta", max: 4, cost: 500, days: 20 },
    { key: "roomy", en: "Roomy", it: "Spaziosa", max: 16, cost: 1000, days: 45 },
    { key: "vast", en: "Vast", it: "Enorme", max: 36, cost: 3000, days: 125 },
  ];
  const ENLARGE = [{ cost: 500, days: 25 }, { cost: 2000, days: 80 }];
  const spaceIndex = (squares) => SPACES.findIndex((space) => squares <= space.max);
  const spaceOf = (squares) => SPACES[spaceIndex(squares)] ?? SPACES[2];

  const FACILITIES = new Map();
  const basic = (id, en, it, kit, text, extra) =>
    FACILITIES.set(id, { id, en, it, kit, text, category: "basic", size: [3, 3], ...extra });
  const special = (id, en, it, level, space, hirelings, order, kit, text, extra) =>
    FACILITIES.set(id, {
      id, en, it, level, space, hirelings, category: order, order, kit, text,
      size: [[2, 2], [4, 4], [4, 9]][space], ...extra,
    });

  basic("bedroom", "Bedroom", "Camera da letto", "letti", "Cuccette e bauli per dormire a bordo.", { size: [3, 4] });
  basic("dining-room", "Dining Room", "Sala da pranzo", "pranzo", "Tavoli e panche per tutto l'equipaggio.", { size: [4, 4] });
  basic("kitchen", "Kitchen", "Cucina", "cucina", "Fornelli, dispensa e piani di lavoro.");
  basic("parlor", "Parlor", "Salotto", "salotto", "Un posto comodo per ricevere ospiti o parlare con calma.");
  basic("courtyard", "Courtyard", "Cortile", "cortile", "Uno spazio aperto con panche e piante, ideale sul ponte.", { open: true, size: [4, 4] });
  basic("storage", "Storage", "Ripostiglio", "deposito", "Casse e scaffali per l'attrezzatura comune.", { size: [2, 2] });

  const ARCANE = "usare un focus arcano o uno strumento come focus da incantatore";
  const HOLY = "usare un simbolo sacro o un focus druidico come focus da incantatore";
  const TOOLS = "usare gli strumenti da artigiano come focus da incantatore";
  const FAERUN = "Heroes of Faerûn";
  const EBERRON = "Eberron: Forge of the Artificer";
  const RAVENLOFT = "Ravenloft: The Horrors Within";

  // Level 5
  special("arcane-study", "Arcane Study", "Studio arcano", 5, 1, 1, "craft", "studio",
    "Scrivanie e librerie per la ricerca arcana. Dopo un riposo lungo dà un Charm per lanciare Identificare; produce focus arcani, libri e, dal livello 9, oggetti magici arcani.", { needs: ARCANE });
  special("armory", "Armory", "Armeria", 5, 1, 1, "trade", "armeria",
    "Rastrelliere, manichini e casse di munizioni. Una volta rifornita, i difensori combattono meglio quando il Bastion viene attaccato.");
  special("barrack", "Barrack", "Caserma", 5, 1, 1, "recruit", "letti",
    "Alloggia fino a dodici difensori del Bastion; ogni ordine ne recluta fino a quattro.", { repeat: true, enlarge: true });
  special("garden", "Garden", "Giardino", 5, 1, 1, "harvest", "giardino",
    "Decorativo, alimentare, di erbe o di veleni: a ogni raccolto dà ciò che vi cresce.", { repeat: true, enlarge: true, open: true });
  special("library", "Library", "Biblioteca", 5, 1, 1, "research", "libri",
    "Una settimana di ricerche su un argomento a scelta frutta fino a tre informazioni vere.");
  special("sanctuary", "Sanctuary", "Santuario", 5, 1, 1, "craft", "santuario",
    "Un luogo di culto. Dopo un riposo lungo dà un Charm per lanciare Parola guaritrice; produce un focus sacro.", { needs: HOLY });
  special("smithy", "Smithy", "Fucina", 5, 1, 2, "craft", "fucina",
    "Forgia e incudine per armi, armature e, dal livello 9, armamenti magici.");
  special("storehouse", "Storehouse", "Magazzino", 5, 1, 1, "trade", "magazzino",
    "Gli aiutanti comprano merci fino a 500 mo o rivendono quelle in deposito guadagnandoci.");
  special("workshop", "Workshop", "Laboratorio artigiano", 5, 1, 3, "craft", "officina",
    "Sei tipi di strumenti da artigiano per costruire attrezzatura e, dal livello 9, oggetti magici.", { enlarge: true });
  special("harper-hideout", "Harper Hideout", "Rifugio degli Arpisti", 5, 1, 1, "empower", "salotto",
    "Un rifugio segreto protetto da Allarme, dove addestrarsi con altri agenti.", { needs: "far parte degli Arpisti", source: FAERUN });
  special("red-wizard-necropolis", "Red Wizard Necropolis", "Necropoli dei Maghi Rossi", 5, 1, 1, "recruit", "cripta",
    "Cripte che ospitano fino a otto difensori non morti.", { needs: "far parte dei Maghi Rossi e usare un focus da incantatore", source: FAERUN });
  special("zhentarim-travel-station", "Zhentarim Travel Station", "Stazione di posta Zhentarim", 5, 2, 2, "research", "stalla",
    "Scorte e stalle per viaggiare più in fretta, e ricognizioni sul percorso.", { needs: "far parte degli Zhentarim", source: FAERUN });
  special("amethyst-dragon-den", "Amethyst Dragon Den", "Tana del drago d'ametista", 5, 2, 1, "empower", "cristalli",
    "Una vasca e un'ampia camera per un drago d'ametista in visita; insegna a resistere ai danni psichici.", { needs: "far parte dei Cavalieri del Drago Viola", source: FAERUN });
  special("dragonmark-outpost", "Dragonmark Outpost", "Avamposto del marchio del drago", 5, 1, 1, "empower", "studio",
    "L'ufficio di una casata del marchio del drago, a cui chiedere favori.", { needs: "fama 10+ con una casata del marchio del drago", source: EBERRON });
  special("rookery", "Rookery", "Corvaia", 5, 0, 1, "craft", "corvi",
    "Corvi messaggeri che consegnano brevi lettere e procurano talismani delle Nebbie.", { source: RAVENLOFT, open: true });
  special("seance-parlor", "Séance Parlor", "Salotto delle sedute spiritiche", 5, 0, 1, "research", "occulto",
    "Un tavolo dove interrogare gli spiriti e farsi predire il futuro.", { source: RAVENLOFT });

  // Level 9
  special("gaming-hall", "Gaming Hall", "Sala da gioco", 9, 2, 4, "trade", "gioco",
    "Dadi, carte e freccette: per una settimana diventa una bisca e incassa una parte delle vincite.");
  special("greenhouse", "Greenhouse", "Serra", 9, 1, 1, "harvest", "giardino",
    "Piante rare in clima controllato: frutti che danno Ristorare inferiore, erbe curative o veleni.");
  special("laboratory", "Laboratory", "Laboratorio alchemico", 9, 1, 1, "craft", "alchimia",
    "Alambicchi e scorte per preparare miscele alchemiche e veleni.");
  special("sacristy", "Sacristy", "Sacrestia", 9, 1, 1, "craft", "santuario",
    "Acqua santa, reliquie magiche e il recupero di uno slot incantesimo dopo un riposo breve.", { needs: HOLY });
  special("scriptorium", "Scriptorium", "Scriptorium", 9, 1, 1, "craft", "studio",
    "Copie di libri, pergamene magiche e documenti in serie.");
  special("stable", "Stable", "Stalla", 9, 1, 1, "trade", "stalla",
    "Posto per tre animali grandi. Compra e vende cavalcature.", { repeat: true, enlarge: true });
  special("teleportation-circle", "Teleportation Circle", "Cerchio di teletrasporto", 9, 1, 1, "recruit", "cerchio",
    "Un cerchio permanente sul pavimento; può richiamare un incantatore amico disposto ad aiutare.");
  special("theater", "Theater", "Teatro", 9, 2, 4, "empower", "teatro",
    "Palco e platea: chi partecipa a uno spettacolo può ottenere un dado di ispirazione.");
  special("training-area", "Training Area", "Palestra", 9, 2, 4, "empower", "palestra",
    "Istruttori, bersagli e pesi: una settimana di allenamento dà un vantaggio in combattimento.", { repeat: true, open: true });
  special("trophy-room", "Trophy Room", "Sala dei trofei", 9, 1, 1, "research", "trofei",
    "Cimeli da studiare: danno informazioni o, con fortuna, un piccolo oggetto magico.");
  special("infirmary", "Infirmary", "Infermeria", 9, 1, 2, "craft", "infermeria",
    "Cure per malati e feriti; produce antitossine e pozioni di guarigione.", { needs: "competenza in Medicina", enlarge: true, source: RAVENLOFT });
  special("emerald-enclave-grove", "Emerald Enclave Grove", "Bosco dell'Enclave di Smeraldo", 9, 2, 2, "recruit", "giardino",
    "Un rifugio di alberi e acqua corrente per le creature della natura.", { needs: "far parte dell'Enclave di Smeraldo", source: FAERUN, open: true });
  special("lords-alliance-noble-residence", "Lords' Alliance Noble Residence", "Residenza nobiliare dell'Alleanza dei Lord", 9, 2, 1, "recruit", "salotto",
    "Un appartamento di lusso, con maggiordomo, per ospitare nobili influenti.", { needs: "far parte dell'Alleanza dei Lord", source: FAERUN });
  special("order-of-the-gauntlet-tournament-field", "Order of the Gauntlet Tournament Field", "Campo da torneo dell'Ordine del Guanto", 9, 2, 1, "empower", "palestra",
    "Un'area recintata per duelli e tornei, con posto per il pubblico.", { needs: "far parte dell'Ordine del Guanto", source: FAERUN, open: true });
  special("kundarak-vault", "Kundarak Vault", "Camera blindata Kundarak", 9, 0, 1, "trade", "tesoro",
    "Un deposito extradimensionale raggiungibile da ogni banca della casata.", { needs: "fama 15+ con la casata Kundarak", source: EBERRON });
  special("navigators-helm", "Navigator's Helm", "Timone del navigatore", 9, 0, 1, "empower", "timone",
    "Fa viaggiare un Bastion costruito su un mezzo acquatico, otto ore al giorno.", { source: EBERRON });
  special("orien-helm", "Orien Helm", "Timone Orien", 9, 0, 1, "empower", "timone",
    "Fa viaggiare un Bastion costruito su un vagone della ferrovia folgorante.", { needs: "fama 15+ con la casata Orien", source: EBERRON });
  special("ancient-altar", "Ancient Altar", "Altare antico", 9, 0, 1, "empower", "occulto",
    "Offerte a forze misteriose, che in cambio purificano le sale infestate.", { source: RAVENLOFT });
  special("cabinet-of-curiosities", "Cabinet of Curiosities", "Gabinetto delle curiosità", 9, 0, 1, "trade", "trofei",
    "Una stanzetta dove conservare, catalogare e scambiare oggetti insoliti.", { source: RAVENLOFT });

  // Level 13
  special("archive", "Archive", "Archivio", 13, 1, 1, "research", "libri",
    "Volumi e mappe preziose: una settimana di ricerche vale una Conoscenza delle leggende.", { enlarge: true });
  special("meditation-chamber", "Meditation Chamber", "Camera di meditazione", 13, 0, 1, "empower", "meditazione",
    "Quiete per corpo e mente: al prossimo evento del Bastion si tira due volte e si sceglie.");
  special("menagerie", "Menagerie", "Serraglio", 13, 2, 2, "recruit", "stalla",
    "Recinti per un massimo di quattro creature grandi, che difendono il Bastion.");
  special("observatory", "Observatory", "Osservatorio", 13, 1, 1, "empower", "osservatorio",
    "Un telescopio puntato sul cielo e sul Piano Astrale: permette di contattare altri piani.", { needs: "usare un focus da incantatore", open: true });
  special("pub", "Pub", "Taverna", 13, 1, 1, "research", "taverna",
    "Una bevanda magica alla spina e una rete di spie nei dintorni.", { enlarge: true });
  special("reliquary", "Reliquary", "Reliquiario", 13, 0, 1, "harvest", "tesoro",
    "Custodisce oggetti sacri; dà un Charm per Ristorare superiore e un talismano al posto dei componenti costosi.", { needs: HOLY });
  special("artificers-forge", "Artificer's Forge", "Forgia dell'artefice", 13, 1, 2, "craft", "fucina",
    "Due aiutanti esperti che costruiscono oggetti magici.", { needs: TOOLS, source: EBERRON });
  special("inquisitives-agency", "Inquisitive's Agency", "Agenzia investigativa", 13, 1, 1, "research", "studio",
    "L'ufficio di un'agenzia di investigatori che raccoglie informazioni per voi.", { source: EBERRON });
  special("lyrandar-helm", "Lyrandar Helm", "Timone Lyrandar", 13, 0, 1, "empower", "timone",
    "Fa viaggiare un Bastion costruito su un'aeronave elementale, otto ore al giorno.", { needs: "fama 25+ con la casata Lyrandar", source: EBERRON });
  special("manifest-zone", "Manifest Zone", "Zona manifesta", 13, 2, 1, "empower", "cristalli",
    "Uno spazio pervaso dall'energia di un altro piano, che dona un Charm.", { needs: "usare un focus da incantatore", source: EBERRON });
  special("museum", "Museum", "Museo", 13, 1, 1, "research", "trofei",
    "Tesori catalogati ed esposti, da studiare per svelare la storia antica.", { enlarge: true, source: EBERRON });
  special("cult-of-the-dragon-archive", "Cult of the Dragon Archive", "Archivio del Culto del Drago", 13, 1, 1, "research", "libri",
    "Raccolte sterminate su argomenti precisi, draghi compresi.", { needs: "far parte del Culto del Drago", enlarge: true, source: FAERUN });
  special("lightning-generator", "Lightning Generator", "Generatore di fulmini", 13, 1, 1, "empower", "motori",
    "Trasforma l'elettricità dell'atmosfera in energia, e persino in vita.", { source: RAVENLOFT });
  special("spirit-vault", "Spirit Vault", "Prigione degli spiriti", 13, 1, 1, "research", "occulto",
    "Reliquie maledette ed entità imprigionate a cui fare domande.", { source: RAVENLOFT });

  // Level 17
  special("demiplane", "Demiplane", "Semipiano", 17, 2, 1, "empower", "cristalli",
    "Una porta verso una stanza di pietra fuori dallo spazio, dove creare oggetti dal nulla.", { needs: ARCANE });
  special("guildhall", "Guildhall", "Sede della gilda", 17, 2, 1, "recruit", "pranzo",
    "La sala riunioni di una gilda di cinquanta membri di cui siete a capo.", { needs: "maestria in un'abilità" });
  special("sanctum", "Sanctum", "Sancta sanctorum", 17, 1, 4, "empower", "santuario",
    "Un luogo di guarigione: dà un Charm per lanciare Guarigione e punti ferita temporanei.", { needs: HOLY });
  special("war-room", "War Room", "Sala di guerra", 17, 2, 2, "recruit", "guerra",
    "Mappe e luogotenenti veterani: recluta ufficiali e soldati.", { needs: "Stile di combattimento o Difesa senza armatura" });
  special("construct-forge", "Construct Forge", "Forgia dei costrutti", 17, 2, 2, "recruit", "fucina",
    "Costruisce costrutti che servono e difendono il Bastion.", { needs: TOOLS, source: EBERRON });
  special("liminal-space", "Liminal Space", "Spazio liminale", 17, 2, 1, "recruit", "cristalli",
    "L'ingresso a un semipiano vuoto e sconfinato, abitato da entità con cui patteggiare.", { source: RAVENLOFT });

  /* ---------- Furniture ---------- */

  // Pieces of props.glb. size: squares taken [along the wall, away from it];
  // depth: metres from back to front; reach: also blocks the square in front.
  const PROPS = {
    bunk: { depth: 1.94, reach: true }, bed_white: { depth: 1.94, reach: true }, chest: { depth: 0.6 },
    table_round: { size: [2, 2] }, table_long: { size: [2, 2] }, bench: { depth: 0.36 }, divan: { depth: 0.76 },
    desk: { depth: 0.95 }, stove: { depth: 0.75 }, counter: { depth: 0.66 }, shelf: { depth: 0.42 },
    crate: { depth: 0.95 }, crates: { depth: 0.95 }, barrel: { depth: 0.75 }, sacks: { depth: 0.6 },
    bookcase: { depth: 0.44 }, altar: { size: [2, 1], depth: 0.95 }, pew: { depth: 0.46 }, brazier: { depth: 0.6 },
    circle: { size: [2, 2] }, crystal: { depth: 0.9 }, seance: { size: [1, 2] }, cushion: { depth: 0.7 },
    forge: { depth: 1.0 }, anvil: { depth: 0.6 }, workbench: { depth: 0.7 }, alchemy: { depth: 0.65 },
    cauldron: { depth: 0.9 }, weapon_rack: { depth: 0.42 }, armor_stand: { depth: 0.55 }, dummy: { depth: 0.65 },
    weights: { depth: 0.55 }, planter: { depth: 0.7 }, tree: { depth: 0.9 }, hay: { depth: 0.75 },
    trough: { depth: 0.55 }, fence: { depth: 0.12 }, perch: { depth: 0.6 }, stage: { size: [2, 1], depth: 1.3 },
    display: { depth: 0.6 }, trophy: { depth: 0.35 }, safe: { depth: 0.85 }, bar: { depth: 0.68 },
    war_table: { size: [2, 1] }, telescope: { size: [1, 1] }, helm: { size: [1, 1] }, engine: { size: [2, 1] },
    fax: { depth: 0.65 }, hatch: { size: [1, 2] }, stairs: { size: [1, 2] }, cannon: { size: [1, 1] },
  };

  // icon: piece shown in the catalogue. focus: against the wall opposite the
  // door, with rows of seats facing it. centre: [piece, squares per piece].
  // wall: repeated around the walls, null leaves a gap.
  const KITS = {
    letti: { icon: "bunk", wall: ["bunk", "bunk", "bunk", "bunk", "bunk", "chest", "chest", null] },
    pranzo: { icon: "table_long", centre: ["table_long", 8], wall: ["barrel", null, "shelf", null] },
    cucina: { icon: "stove", centre: ["table_round", 14], wall: ["stove", "counter", "counter", "shelf", "barrel", "sacks", "counter", null] },
    salotto: { icon: "divan", centre: ["table_round", 14], wall: ["divan", "tree", "bookcase", "divan", null] },
    cortile: { icon: "tree", centre: ["table_round", 16], wall: ["bench", "tree", "bench", "planter", null] },
    deposito: { icon: "shelf", wall: ["crates", "shelf", "barrel", "shelf", "crate"] },
    magazzino: { icon: "crates", centre: ["crates", 12], wall: ["crates", "barrel", "shelf", "sacks", "crate", "barrel", null] },
    studio: { icon: "desk", wall: ["bookcase", "desk", "bookcase", "desk", "chest", null] },
    armeria: { icon: "weapon_rack", centre: ["crate", 14], wall: ["weapon_rack", "armor_stand", "weapon_rack", "armor_stand", "chest"] },
    giardino: { icon: "planter", centre: ["planter", 5], wall: ["planter", "tree", "planter", null] },
    libri: { icon: "bookcase", centre: ["table_round", 14], wall: ["bookcase", "bookcase", "desk", "bookcase"] },
    santuario: { icon: "altar", focus: "altar", seats: "pew", wall: ["brazier", null, null] },
    fucina: { icon: "forge", centre: ["anvil", 10], wall: ["forge", "workbench", "weapon_rack", "barrel", null] },
    officina: { icon: "workbench", centre: ["workbench", 14], wall: ["workbench", "shelf", "crate", "workbench", null] },
    cripta: { icon: "brazier", focus: "altar", wall: ["chest", "brazier", "chest", null] },
    stalla: { icon: "hay", centre: ["hay", 14], wall: ["trough", "fence", "trough", "hay", null] },
    cristalli: { icon: "crystal", centre: ["circle", 36], wall: ["crystal", null, "crystal", "brazier", null] },
    corvi: { icon: "perch", wall: ["perch", "shelf", "perch"] },
    occulto: { icon: "seance", centre: ["seance", 16], wall: ["brazier", "bookcase", "display", null] },
    gioco: { icon: "table_round", centre: ["table_round", 9], wall: ["bar", "barrel", null, "bench", null] },
    alchimia: { icon: "alchemy", centre: ["cauldron", 14], wall: ["alchemy", "shelf", "alchemy", "barrel", null] },
    cerchio: { icon: "circle", centre: ["circle", 36], wall: ["brazier", null, "bookcase", null] },
    teatro: { icon: "stage", focus: "stage", seats: "bench", wall: ["brazier", null, null, null] },
    palestra: { icon: "weights", centre: ["weights", 12], wall: ["dummy", null, "weapon_rack", "weights", null] },
    trofei: { icon: "trophy", centre: ["display", 12], wall: ["trophy", "display", "trophy", null] },
    infermeria: { icon: "bed_white", wall: ["bed_white", "bed_white", "shelf", "bed_white", null] },
    tesoro: { icon: "safe", wall: ["safe", "chest", "chest"] },
    timone: { icon: "helm", centre: ["helm", 40], wall: ["chest", null, null] },
    motori: { icon: "engine", centre: ["engine", 24], wall: ["barrel", null, "workbench", null] },
    meditazione: { icon: "cushion", centre: ["cushion", 6], wall: ["brazier", null, null] },
    osservatorio: { icon: "telescope", centre: ["telescope", 40], wall: ["bookcase", "desk", null, null] },
    taverna: { icon: "bar", centre: ["table_round", 14], wall: ["bar", "bar", "barrel", "barrel", null, "bench"] },
    guerra: { icon: "war_table", centre: ["war_table", 18], wall: ["bookcase", null, "weapon_rack", "armor_stand", null] },
    fax: { icon: "fax", wall: ["fax"] },
    botola: { icon: "hatch", centre: ["hatch", 9] },
    scale: { icon: "stairs", centre: ["stairs", 9] },
  };

  // Places the furniture of a room, always in the same way for the same shape.
  // Returns { prop, column, row, back }: position in squares, and the side of
  // SIDES the back of the piece looks at.
  function furnish(kitName, cells, doors = []) {
    const kit = KITS[kitName];
    const own = new Set(cells);
    const free = new Set(cells);
    const placed = [];
    if (cells.length > 1) doors.forEach(([inside]) => free.delete(inside));
    const box = bounds(cells);
    const middle = [
      cells.reduce((sum, cell) => sum + cellColumn(cell) + 0.5, 0) / cells.length,
      cells.reduce((sum, cell) => sum + cellRow(cell) + 0.5, 0) / cells.length,
    ];
    const wallsOf = (cell) => [0, 1, 2, 3].filter((side) => !own.has(neighbour(cell, SIDES[side])));
    const wallLength = [0, 1, 2, 3].map((side) => cells.filter((cell) => wallsOf(cell).includes(side)).length);

    const againstWall = (prop, column, row, side) => {
      const gap = 0.5 - ((PROPS[prop].depth ?? 1) / 2 + 0.12) / CELL;
      placed.push({ prop, column: column + SIDES[side][0] * gap, row: row + SIDES[side][1] * gap, back: side });
    };

    if (kit.focus) {
      const door = doors[0]?.[0] ?? cells[0];
      const options = [];
      for (const side of [0, 1, 2, 3]) {
        const along = side % 2 === 0 ? [0, 1] : [1, 0];
        for (const cell of cells) {
          const next = neighbour(cell, along);
          if (![cell, next].every((c) => free.has(c) && wallsOf(c).includes(side))) continue;
          const column = cellColumn(cell) + 0.5 + along[0] / 2;
          const row = cellRow(cell) + 0.5 + along[1] / 2;
          const offCentre = Math.abs(along[0] ? column - middle[0] : row - middle[1]);
          const [dc, dr] = [column - cellColumn(door) - 0.5, row - cellRow(door) - 0.5];
          const away = Math.abs(dc * SIDES[side][0] + dr * SIDES[side][1]);
          options.push({ side, cells: [cell, next], column, row, score: away - 1.5 * offCentre });
        }
      }
      const best = options.sort((a, b) => b.score - a.score)[0];
      if (best) {
        best.cells.forEach((cell) => free.delete(cell));
        againstWall(kit.focus, best.column, best.row, best.side);
        if (kit.seats) {
          const [dc, dr] = SIDES[best.side];
          for (const cell of cells) {
            const depth = Math.round((best.cells[0] % COLUMNS - cellColumn(cell)) * dc + (cellRow(best.cells[0]) - cellRow(cell)) * dr);
            if (depth < 2 || !free.has(cell)) continue;
            free.delete(cell);
            // Seats look at the focus, so their back is on the opposite side.
            placed.push({ prop: kit.seats, column: cellColumn(cell) + 0.5, row: cellRow(cell) + 0.5, back: (best.side + 2) % 4 });
          }
        }
      }
    }

    if (kit.centre) {
      const [prop, squares] = kit.centre;
      const [w, l] = PROPS[prop].size ?? [1, 1];
      const shapes = w === l ? [[w, l, 3]] : [[w, l, 3], [l, w, 0]];
      if (box.length > box.width && w > l) shapes.reverse();
      let count = Math.max(1, Math.round(cells.length / squares));
      if (prop === "hatch" || prop === "stairs") shapes.length = 1;
      const total = count;
      while (count-- > 0) {
        // Several pieces share out the longer side of the room.
        const target = [...middle];
        if (total > 1) {
          const t = (count + 0.5) / total;
          if (box.length >= box.width) target[1] = box.row + box.length * t;
          else target[0] = box.column + box.width * t;
        }
        let best = null;
        for (const [width, length, back] of shapes) {
          for (const cell of free) {
            const [column, row] = [cellColumn(cell), cellRow(cell)];
            if (column + width > COLUMNS || row + length > ROWS) continue;
            const area = rectangle(column, row, width, length);
            if (!area.every((c) => free.has(c))) continue;
            const spot = [column + width / 2, row + length / 2];
            const score = Math.hypot(spot[0] - target[0], spot[1] - target[1]);
            if (!best || score < best.score - 0.01) best = { score, area, spot, back };
          }
          if (best) break;
        }
        if (!best) break;
        best.area.forEach((cell) => free.delete(cell));
        placed.push({ prop, column: best.spot[0], row: best.spot[1], back: best.back });
      }
    }

    const wall = kit.wall ?? [];
    let next = 0;
    if (wall.length > 0) {
      // Walk around the room so that neighbouring squares get different pieces.
      const slots = cells
        .filter((cell) => free.has(cell) && wallsOf(cell).length > 0)
        .sort((a, b) => {
          const angle = (cell) => Math.atan2(cellRow(cell) + 0.5 - middle[1], cellColumn(cell) + 0.5 - middle[0]);
          return angle(a) - angle(b);
        });
      for (const cell of slots) {
        if (!free.has(cell)) continue;
        const prop = wall[next++ % wall.length];
        if (!prop) continue;
        const sides = wallsOf(cell).sort((a, b) => wallLength[b] - wallLength[a]);
        // Beds stick out: line them all up along the same pair of walls.
        if (PROPS[prop].reach) {
          const across = box.width >= 3 || box.width >= box.length ? 0 : 1;
          sides.sort((a, b) => ((a + across) % 2) - ((b + across) % 2));
        }
        const side = sides.find((s) => {
          if (!PROPS[prop].reach) return true;
          const front = neighbour(cell, SIDES[(s + 2) % 4]);
          return cells.length <= 2 || free.has(front);
        });
        if (side === undefined) continue;
        free.delete(cell);
        if (PROPS[prop].reach) free.delete(neighbour(cell, SIDES[(side + 2) % 4]));
        againstWall(prop, cellColumn(cell) + 0.5, cellRow(cell) + 0.5, side);
      }
    }
    return placed;
  }

  /* ---------- Layout text ---------- */

  // One room per entry, entries separated by ";" (or a new line):
  //   deck | type | squares | name | doors
  // Squares are A1:D4 ranges joined by "+"; doors are pairs of squares such as
  // D6-E6. Name and doors are optional.
  function writeCells(cells) {
    const left = new Set(cells);
    const ranges = [];
    while (left.size > 0) {
      const first = Math.min(...left);
      const [column, row] = [cellColumn(first), cellRow(first)];
      let width = 1;
      while (column + width < COLUMNS && left.has(cellId(column + width, row))) width++;
      let length = 1;
      while (rectangle(column, row + length, width, 1).every((cell) => row + length < ROWS && left.has(cell))) length++;
      rectangle(column, row, width, length).forEach((cell) => left.delete(cell));
      const last = cellId(column + width - 1, row + length - 1);
      ranges.push(last === first ? cellName(first) : `${cellName(first)}:${cellName(last)}`);
    }
    return ranges.join("+");
  }

  function readCells(text) {
    const cells = new Set();
    for (const range of text.split("+")) {
      const ends = range.split(":").map(readCell);
      if (ends.length > 2 || ends.includes(null)) return null;
      const [a, b = a] = ends;
      const [c1, c2] = [cellColumn(a), cellColumn(b)].sort((x, y) => x - y);
      const [r1, r2] = [cellRow(a), cellRow(b)].sort((x, y) => x - y);
      rectangle(c1, r1, c2 - c1 + 1, r2 - r1 + 1).forEach((cell) => cells.add(cell));
    }
    return [...cells].sort((a, b) => a - b);
  }

  const cleanName = (name) => name.replace(/[|;\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const doorName = ([inside, outside]) => `${cellName(inside)}-${cellName(outside)}`;

  function writeLayout(rooms) {
    return rooms
      .map((room) => {
        const fields = [room.deck, room.type, writeCells(room.cells), cleanName(room.name ?? "")];
        if (room.doors?.length) fields.push(room.doors.map(doorName).join(" "));
        while (fields[fields.length - 1] === "") fields.pop();
        return fields.join(" | ");
      })
      .join("; ");
  }

  // Never throws: entries that make no sense are skipped and reported.
  function readLayout(text) {
    const rooms = [];
    const problems = [];
    const taken = Object.fromEntries(DECK_KEYS.map((key) => [key, new Set()]));

    for (const entry of text.split(/[;\n]/).map((part) => part.trim()).filter(Boolean)) {
      const [deckText = "", typeText = "", cellText = "", name = "", doorText = ""] = entry.split("|").map((f) => f.trim());
      const deck = deckText.toLowerCase();
      const type = typeText.toLowerCase().replace(/[\s_]+/g, "-");
      const fail = (reason) => problems.push(`"${entry}": ${reason}`);

      if (!DECK_KEYS.includes(deck)) {
        fail(`ponte sconosciuto (usa ${DECK_KEYS.join(", ")})`);
        continue;
      }
      if (!FACILITIES.has(type)) {
        fail(`stanza "${typeText}" sconosciuta`);
        continue;
      }
      const cells = readCells(cellText);
      if (!cells || cells.length === 0) {
        fail("riquadri non validi");
        continue;
      }
      if (!cells.every((cell) => isBuildable(deck, cell))) {
        fail("esce dallo scafo o copre una parte fissa della nave");
        continue;
      }
      if (cells.some((cell) => taken[deck].has(cell))) {
        fail("si sovrappone a un'altra stanza");
        continue;
      }
      if (!isConnected(cells)) {
        fail("i riquadri non sono tutti collegati");
        continue;
      }
      if (cells.length > SPACES[2].max) {
        fail(`supera i ${SPACES[2].max} riquadri`);
        continue;
      }
      cells.forEach((cell) => taken[deck].add(cell));

      const doors = doorText
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((pair) => pair.split("-").map(readCell))
        .filter(([inside, outside]) => isDoorway(cells, inside, outside));
      rooms.push({ id: `r${rooms.length + 1}`, deck, type, cells, name: cleanName(name), doors });
    }
    return { rooms, problems };
  }

  function isDoorway(cells, inside, outside) {
    if (inside == null || outside == null || !cells.includes(inside) || cells.includes(outside)) return false;
    return SIDES.some((side) => neighbour(inside, side) === outside);
  }

  /* ---------- Doors and reachability ---------- */

  const roomLabel = (room) => room.name || FACILITIES.get(room.type).it;

  function occupancy(rooms, deck) {
    const map = new Map();
    for (const room of rooms) if (room.deck === deck) room.cells.forEach((cell) => map.set(cell, room));
    return map;
  }

  // Doors chosen by hand while they still lead somewhere, otherwise one is put
  // on the longest side that faces a walkway (or, failing that, another room).
  function doorsOf(room, rooms) {
    const occupied = occupancy(rooms, room.deck);
    const own = new Set(room.cells);
    const isOpen = (cell) => cell !== null && !own.has(cell) && usable[room.deck].has(cell) &&
      !(fixtureCells[room.deck].has(cell) && !fixtureCells[room.deck].get(cell).stairs);

    const chosen = (room.doors ?? []).filter(([a, b]) => isDoorway(room.cells, a, b) && isOpen(b));
    if (chosen.length > 0) return chosen;

    const middle = bounds(room.cells);
    const centre = [middle.column + (middle.width - 1) / 2, middle.row + (middle.length - 1) / 2];
    let best = null;
    SIDES.forEach((side, index) => {
      const edges = room.cells
        .map((cell) => [cell, neighbour(cell, side)])
        .filter(([, outside]) => isOpen(outside));
      const free = edges.filter(([, outside]) => !occupied.has(outside));
      for (const [inside, outside] of edges) {
        const offCentre = index % 2 === 0
          ? Math.abs(cellRow(inside) - centre[1])
          : Math.abs(cellColumn(inside) - centre[0]);
        const score = (occupied.has(outside) ? 0 : 1000 + free.length * 10) - offCentre;
        if (!best || score > best.score) best = { score, door: [inside, outside] };
      }
    });
    return best ? [best.door] : [];
  }

  function unreachable(rooms) {
    const lost = [];
    for (const deck of DECK_KEYS) {
      const occupied = occupancy(rooms, deck);
      const here = rooms.filter((room) => room.deck === deck);
      const links = new Map(here.map((room) => [room, doorsOf(room, rooms)]));
      const passages = new Set([...links.values()].flat().flatMap(([a, b]) => [`${a}-${b}`, `${b}-${a}`]));
      const stairs = FIXTURES.filter((f) => f.deck === deck && f.stairs).flatMap((f) => f.cells);
      const seen = new Set(stairs);
      const queue = [...stairs];
      while (queue.length > 0) {
        const cell = queue.pop();
        for (const side of SIDES) {
          const next = neighbour(cell, side);
          if (next === null || seen.has(next) || !usable[deck].has(next)) continue;
          if (occupied.get(cell) !== occupied.get(next) && !passages.has(`${cell}-${next}`)) continue;
          seen.add(next);
          queue.push(next);
        }
      }
      lost.push(...here.filter((room) => !seen.has(room.cells[0])));
    }
    return lost;
  }

  /* ---------- Rules ---------- */

  const slotsAtLevel = (level) => (level >= 17 ? 6 : level >= 13 ? 5 : level >= 9 ? 4 : level >= 5 ? 2 : 0);

  // Advice, not barriers: the DM has the last word on what gets built.
  function check(rooms, { level, slots }) {
    const notes = [];
    const specials = rooms.filter((room) => FACILITIES.get(room.type).level);
    if (specials.length > slots) {
      notes.push({ text: `Le stanze speciali sono ${specials.length}, ma al livello ${level} ne avete ${slots}.` });
    }
    const seen = new Set();
    for (const room of rooms) {
      const type = FACILITIES.get(room.type);
      const label = roomLabel(room);
      const size = spaceIndex(room.cells.length);
      if (type.level > level) notes.push({ room, text: `${label}: serve il livello ${type.level}.` });
      if (type.level && size > type.space && !(type.enlarge && size === 2)) {
        notes.push({ room, text: `${label}: ${room.cells.length} riquadri, ma al massimo ne occupa ${SPACES[type.space].max}.` });
      }
      if (type.level && !type.repeat && seen.has(room.type)) {
        notes.push({ room, text: `${type.it}: a bordo può essercene una sola.` });
      }
      seen.add(room.type);
    }
    for (const room of unreachable(rooms)) {
      notes.push({ room, text: `${roomLabel(room)}: non si raggiunge dalle scale.` });
    }
    return notes;
  }

  // What the DM has to approve, compared with the official layout.
  function changes(before, after) {
    const list = [];
    const same = (a, b) => a.length === b.length && a.every((cell, i) => cell === b[i]);
    const rest = [...before];
    const take = (test) => {
      const index = rest.findIndex(test);
      return index < 0 ? null : rest.splice(index, 1)[0];
    };
    const exact = new Map();
    const passes = [
      (a, b) => a.type === b.type && a.deck === b.deck && same(a.cells, b.cells),
      (a, b) => a.type === b.type && a.name === b.name,
      (a, b) => a.type === b.type,
      (a, b) => a.deck === b.deck && same(a.cells, b.cells),
    ];
    for (const test of passes) {
      for (const room of after) {
        if (exact.has(room)) continue;
        const old = take((candidate) => test(candidate, room));
        if (old) exact.set(room, old);
      }
    }

    for (const room of after) {
      const type = FACILITIES.get(room.type);
      const old = exact.get(room);
      const label = roomLabel(room);
      const deck = DECKS.find((d) => d.key === room.deck).name.toLowerCase();
      const size = spaceIndex(room.cells.length);
      if (!old) {
        const price = type.level ? {} : SPACES[size];
        list.push({ text: `Nuova: ${label} (${deck}, ${room.cells.length} riquadri)`, cost: price.cost ?? 0, days: price.days ?? 0, special: Boolean(type.level) });
        continue;
      }
      if (old.type !== room.type) {
        list.push({ text: `${roomLabel(old)} diventa ${label}`, cost: 0, days: 0, special: Boolean(type.level) });
      }
      const oldSize = spaceIndex(old.cells.length);
      if (size > oldSize && !(type.level && size <= type.space)) {
        const steps = type.level ? [{ cost: 2000, days: 80 }] : ENLARGE.slice(oldSize, size);
        list.push({
          text: `${label} ampliata: da ${SPACES[oldSize].en} a ${SPACES[size].en}`,
          cost: steps.reduce((sum, step) => sum + step.cost, 0),
          days: steps.reduce((sum, step) => sum + step.days, 0),
        });
      } else if (old.deck !== room.deck || !same(old.cells, room.cells)) {
        list.push({ text: `${label} spostata o ridisegnata`, cost: 0, days: 0 });
      }
      if (old.name !== room.name) list.push({ text: `${roomLabel(old)} ora si chiama ${label}`, cost: 0, days: 0 });
      if (writeDoors(old) !== writeDoors(room)) list.push({ text: `${label}: porte cambiate`, cost: 0, days: 0 });
    }
    for (const room of rest) list.push({ text: `Tolta: ${roomLabel(room)}`, cost: 0, days: 0 });
    return list;
  }

  const writeDoors = (room) => (room.doors ?? []).map(doorName).sort().join(" ");

  return {
    CELL, COLUMNS, ROWS, DECK_HEIGHT, DECKS, DECK_KEYS, FIXTURES, PROPS, KITS, ORDERS, SPACES, FACILITIES, SIDES,
    cellId, cellColumn, cellRow, cellName, inGrid, rectangle, bounds, isRectangle, isConnected, neighbour,
    HULL_LEVELS, hullOutline, isBuildable, usable, fixtureCells, findOrder, spaceOf, spaceIndex,
    readLayout, writeLayout, readCell, isDoorway, doorsOf, occupancy, unreachable, roomLabel,
    slotsAtLevel, check, changes, cleanName, furnish,
  };
})();
