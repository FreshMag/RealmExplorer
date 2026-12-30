window.REALM_CONFIG = {
  title: "Realm Explorer",

  // Ogni foglio pubblicato come CSV è un elenco di luoghi con le colonne
  // x, y, color e (facoltativa) hidden. x e y sono percentuali (0-100) a
  // partire dall'angolo in alto a sinistra della mappa. color accetta nomi
  // inglesi (red, green) o codici come #ff8800. Se hidden è TRUE (casella di
  // controllo spuntata) il luogo non viene mostrato.
  //
  // Per aggiungere un foglio basta aggiungere una riga qui sotto: con più di
  // un foglio compare un pannello per mostrarli o nasconderli.
  sheets: [
    {
      name: "Luoghi",
      url: "https://docs.google.com/spreadsheets/d/e/2PACX-1vRqt8N4LTggCM7xuBbQPllZBjMw2UxB5_rkF0QJCh5J_sH1AI7S63CmlotCyOSCnIRXOgUB8D2MgItU/pub?output=csv",
    },
  ],

  // Foglio "config": colonne key e value. Chiavi riconosciute:
  //   current_date  data corrente mostrata in cima al sito, nel formato del
  //                 calendario di Harptos ("8 Hammer", "8 Hammer 1492 DR",
  //                 "Midwinter").
  //
  // Scheda Aeronave (tutte facoltative):
  //   bastion_order   ordine in corso: Maintain, Craft, Empower, Harvest,
  //                   Recruit, Research o Trade. Più ordini si separano con
  //                   una virgola.
  //   bastion_level   livello del gruppo, per i limiti delle stanze speciali.
  //   bastion_slots   numero di stanze speciali concesse. Se manca, si ricava
  //                   dal livello (2 dal 5°, 4 dal 9°, 5 dal 13°, 6 dal 17°).
  //   airship_layout  stanze dell'aeronave, nel formato descritto più sotto.
  //   airship_name    nome dell'aeronave, mostrato come titolo.
  //   airship_view    vista iniziale: 3d o schematica.
  //   airship_light   luce iniziale: alba, giorno, tramonto o notte.
  //   airship_build   FALSE nasconde il pulsante Costruisci.
  settingsUrl:
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vRqt8N4LTggCM7xuBbQPllZBjMw2UxB5_rkF0QJCh5J_sH1AI7S63CmlotCyOSCnIRXOgUB8D2MgItU/pub?gid=1572366160&single=true&output=csv",

  // Foglio "registry" della Rubrica: colonne address e name.
  registryUrl:
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vRqt8N4LTggCM7xuBbQPllZBjMw2UxB5_rkF0QJCh5J_sH1AI7S63CmlotCyOSCnIRXOgUB8D2MgItU/pub?gid=215774232&single=true&output=csv",

  // Foglio dei Personaggi: colonne name, markdown e properties. Si riempie
  // importando Personaggi/personaggi.csv del vault, generato da
  // scripts/export_personaggi.py. Il foglio è pubblico: solo cose che i
  // giocatori possono sapere.
  charactersUrl:
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vRqt8N4LTggCM7xuBbQPllZBjMw2UxB5_rkF0QJCh5J_sH1AI7S63CmlotCyOSCnIRXOgUB8D2MgItU/pub?gid=2028950399&single=true&output=csv",

  // Valori della scheda Aeronave finché non ci sono le chiavi del foglio
  // "config" (quelle del foglio hanno la precedenza).
  //
  // layout elenca le stanze separate da ";", ognuna nella forma
  //   ponte | tipo | riquadri | nome | porte
  // ponte è ponte (solo dentro il cassero), sottocoperta o stiva; tipo è il
  // nome inglese (storehouse, dining-room...); i riquadri vanno da A (babordo)
  // a G (dritta) e da 1 (poppa) a 16 (prua), come A4:C7, e più rettangoli si
  // uniscono con "+". Il numero di riquadri deve stare nei limiti dello spazio:
  // Cramped 1-4, Roomy 5-16, Vast 17-36. Nome e porte (C5-D5) sono facoltativi.
  // La scheda lo scrive da sola: basta copiare il testo di un progetto ricevuto
  // dai giocatori.
  airship: {
    name: "",
    level: 5,
    layout: [
      "sottocoperta | kitchen | A4:C7",
      "sottocoperta | dining-room | A8:C11",
      "sottocoperta | bedroom | E9:F10 | Camerata",
      "sottocoperta | sanctuary | D11:F11+B12:F13+C14:E14",
      "stiva | storehouse | B7:F8+C9:E10",
    ].join("; "),
  },

  // Colore usato quando la cella color è vuota o non valida.
  defaultColor: "#c8102e",

  // Separatore decimale delle coordinate copiate dallo strumento. Deve
  // corrispondere alle impostazioni locali del foglio Google: "," per
  // l'Italia, "." per gli Stati Uniti.
  decimalSeparator: ",",
};
