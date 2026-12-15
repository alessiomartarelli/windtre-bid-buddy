import type { CjDriver, CjItemState, CjEconomicState, CustomerJourney, CustomerJourneyItem } from "./schema";

// === Customer Journey driver classification (Task #158) ===
// Mappa categoria BiSuite → driver CJ. Rispecchia la classificazione canvass
// di `client/src/lib/bisuiteClassification.ts` (CATEGORY_MAP), limitata ai
// driver della customer journey. Tenuta in shared perché serve sia al motore
// di reconcile lato server sia alla UI. 'telefono' NON è una pista canvass:
// è la categoria dispositivi TELEFONIA.
//
// IMPORTANTE: CB / MIA / rivincoli sono esclusi per design (non sono nuove
// attivazioni e non fanno parte dei driver della journey).

export const CJ_DRIVER_LABELS: Record<CjDriver, string> = {
  mobile: "Mobile",
  fisso: "Fisso",
  energia: "Energia",
  assicurazioni: "Assicurazioni",
  telefono: "Smartphone",
  protetti: "Windtre Protetti",
};

export const CJ_DRIVER_ORDER: CjDriver[] = [
  "mobile", "fisso", "energia", "assicurazioni", "telefono", "protetti",
];

// Etichette dello stato OPERATIVO (avanzamento). Include anche i valori
// economici legacy per tollerare righe non ancora migrate / vecchi export.
export const CJ_ITEM_STATE_LABELS: Record<CjItemState | CjEconomicState, string> = {
  inserito: "Inserito",
  in_lavorazione: "In lavorazione",
  attivato: "Attivato",
  ko: "KO",
  pagato: "Pagato",
  annullato: "Annullato",
  stornato: "Stornato",
  riaccreditato: "Riaccreditato",
};

export const CJ_ECONOMIC_STATE_LABELS: Record<CjEconomicState, string> = {
  pagato: "Pagato",
  annullato: "Annullato",
  stornato: "Stornato",
  riaccreditato: "Riaccreditato",
};
export type CjDriverPhase = "periodo" | "altrui" | "precedente";

export interface CjDriverSummary {
  driver: CjDriver;
  activated: boolean;
  count: number;
  // null quando il driver non è attivato; altrimenti la fase (vedi sopra).
  phase?: CjDriverPhase | null;
}

// Riga item-level per la reportistica Customer Journey (Task #187): un record
// per contratto, già arricchito con l'anagrafica della journey. Usato dalla
// pagina "Reportistica" per aggregare per negozio / addetto / ragione sociale.
// L'isolamento per operatore (solo i propri item) è applicato lato server.
export interface CjReportRow {
  itemId?: string;
  bisuiteId?: number | null;
  bisuiteSaleId?: string | null;
  bisuiteArticleId?: number | null;
  iccid?: string | null;
  cjTriggerMobile?: boolean;
  triggerBisuiteId?: number | null;
  codiceContratto?: string | null;
  economicStateManual?: boolean;
  drmsOutcomeState?: CjEconomicState | null;
  gettoneConfirmed?: boolean;
  categoria?: string | null;
  tipologia?: string | null;
  descrizione?: string | null;
  canone?: string | null;
  journeyId: string;
  customerKey: string;
  customerType: string;
  cliente: string;
  pdv: string;
  pdvOrigine?: string | null;
  pdvDestinazioneEffettiva?: string | null;
  pdvDestinazione?: string | null;
  ragioneSociale?: string | null;
  addetto: string;
  state: CjItemState;
  // Stato economico (esito DRMS/manuale) o null. Concorre con `state` a
  // stabilire se il contratto è attivo (`isCjItemActive`).
  economicState?: CjEconomicState | null;
  driver: CjDriver;
  valore: number;
  // Data di attivazione della SIM mobile che ha aperto la journey
  // (`customerJourneys.openedAt`, ISO string) o null. È il "T0" del cliente:
  // serve come coorte per il filtro a intervallo di date dell'analisi gettoni.
  openedAt: string | null;
  // Data evento dell'item (data attivazione, fallback data inserimento), ISO
  // string o null. Serve a stabilire se il contratto rientra nella finestra del
  // gettone (mesi solari T0–T5 inclusi).
  eventDate: string | null;
  // Data di INSERIMENTO dell'item (`dataInserimento`), ISO string o null.
  // Distinta da `eventDate`/`openedAt` (che usano l'attivazione): l'analisi
  // gettoni filtra la coorte per data di inserimento della SIM mobile.
  insertedAt: string | null;
}

// Facet per-journey per i filtri della lista schede cliente (Task #187):
// i valori distinti di negozio (PDV), addetto e stato fra gli item della
// journey. Servono a popolare i menù dei filtri e a filtrare le schede.
export interface CjJourneyFacets {
  pdvs: string[];
  pdvOrigini: string[];
  pdvDestinazioni: string[];
  addetti: string[];
  states: string[];
}

/** Reserved filter value for items whose actual destination PDV is missing. */
export const CJ_NO_DESTINATION_FILTER_VALUE = "__CJ_NO_DESTINATION__";

// === Filtri condivisi fra "Schede clienti" e "Reportistica" (Task #189) ===
// I due tab della pagina Customer Journey condividono gli stessi filtri
// (tipo cliente, negozio/PDV, addetto, stato, ricerca testuale). La logica di
// matching è centralizzata qui per garantire che agisca in modo identico sulle
// due viste e per essere coperta da test unitari.
export interface CjListFilters {
  // "tutti" | "privato" | "azienda"
  typeFilter: string;
  // Multi-selezione PDV (Task #466): vuoto = tutti, selezioni = OR.
  pdvFilter: string[];
  // Filtri PDV distinti: vuoto = tutti, selezioni multiple in OR.
  pdvOrigineFilter?: string[];
  // CJ_NO_DESTINATION_FILTER_VALUE seleziona gli item senza destinazione reale.
  pdvDestinazioneFilter?: string[];
  // Sotto-stringa case-insensitive sulla sola ragione sociale.
  ragioneSocialeFilter?: string;
  // "tutti" | <addetto>
  addettoFilter: string;
  // "tutti" | <stato item>
  stateFilter: string;
  search: string;
}

/** Ricerca testuale case-insensitive, vuota => sempre match. */
export function cjSearchMatches(hay: string, search: string): boolean {
  const q = (search || "").trim().toLowerCase();
  if (!q) return true;
  return (hay || "").toLowerCase().includes(q);
}

/** Search includes the business contact even when the card title is a company name. */
export function cjJourneySearchHay(
  journey: Pick<CustomerJourney,
    "ragioneSociale" | "nominativo" | "nome" | "cognome" | "customerKey" | "telefono" | "codiceCliente">,
  title: string,
): string {
  return [
    title, journey.ragioneSociale, journey.nominativo,
    [journey.nome, journey.cognome].filter(Boolean).join(" "),
    journey.customerKey, journey.telefono, journey.codiceCliente,
  ].filter(Boolean).join(" ");
}

// Forma minima filtrabile: una journey espone array di PDV/addetti/stati fra i
// suoi item, una riga report espone un singolo valore (wrappato in array dal
// chiamante). Così lo stesso predicato copre entrambe le viste.
export interface CjFilterable {
  customerType: string;
  pdvs: string[];
  pdvOrigini?: string[];
  pdvDestinazioni?: string[];
  ragioneSociale?: string | null;
  addetti: string[];
  states: string[];
  searchHay: string;
}

/**
 * true se l'entità (journey o riga report) supera tutti i filtri attivi. Un
 * filtro impostato a "tutti" (o, per il negozio, un array vuoto) è ignorato;
 * più PDV selezionati sono in OR. Negozio/addetto/stato usano
 * `includes` sull'array di facet (una journey può avere più PDV/addetti/stati;
 * una riga report ne ha uno solo).
 */
export function matchesCjFilters(v: CjFilterable, f: CjListFilters): boolean {
  if (f.typeFilter !== "tutti" && v.customerType !== f.typeFilter) return false;
  if (f.pdvFilter.length > 0 && !f.pdvFilter.some((p) => v.pdvs.includes(p))) return false;
  const pdvOrigineFilter = f.pdvOrigineFilter ?? [];
  if (pdvOrigineFilter.length > 0 && !pdvOrigineFilter.some((p) => (v.pdvOrigini ?? []).includes(p))) return false;
  const pdvDestinazioneFilter = f.pdvDestinazioneFilter ?? [];
  if (pdvDestinazioneFilter.length > 0 && !pdvDestinazioneFilter.some((p) => (v.pdvDestinazioni ?? []).includes(p))) return false;
  if (!cjSearchMatches(v.ragioneSociale ?? "", f.ragioneSocialeFilter ?? "")) return false;
  if (f.addettoFilter !== "tutti" && !v.addetti.includes(f.addettoFilter)) return false;
  if (f.stateFilter !== "tutti" && !v.states.includes(f.stateFilter)) return false;
  return cjSearchMatches(v.searchHay, f.search);
}

// === Filtro per driver acquistati (schede clienti) ===
// Per ciascuna pista cross-sell (driver non-mobile) l'utente può chiedere solo
// le schede che l'hanno GIÀ acquistata ("con"), solo quelle che NON l'hanno
// ancora acquistata ("senza") o ignorarla ("any", default). Le condizioni sui
// diversi driver sono in AND: "con fisso + senza energia" = clienti con fisso
// attivo a cui manca l'energia. "Acquistato" = driver con almeno un item attivo
// (stessa semantica di `summarizeDrivers().activated`).
export type CjDriverFilterMode = "any" | "con" | "senza";
export type CjDriverFilter = Partial<Record<CjDriver, CjDriverFilterMode>>;

export const CJ_DRIVER_FILTER_CYCLE: readonly CjDriverFilterMode[] = ["any", "con", "senza"];

/** Prossimo stato nel ciclo any → con → senza → any. */
export function nextCjDriverFilterMode(m: CjDriverFilterMode | undefined): CjDriverFilterMode {
  const i = CJ_DRIVER_FILTER_CYCLE.indexOf(m ?? "any");
  return CJ_DRIVER_FILTER_CYCLE[(i + 1) % CJ_DRIVER_FILTER_CYCLE.length];
}

export function isCjDriverFilterActive(f: CjDriverFilter): boolean {
  return Object.values(f).some((m) => m && m !== "any");
}

/**
 * true se la scheda supera il filtro driver. `activatedDrivers` = driver con
 * almeno un item attivo nella journey.
 */
export function matchesCjDriverFilter(
  activatedDrivers: readonly string[],
  f: CjDriverFilter,
): boolean {
  for (const d of CJ_NON_MOBILE_DRIVERS) {
    const mode = f[d] ?? "any";
    if (mode === "any") continue;
    const has = activatedDrivers.includes(d);
    if (mode === "con" && !has) return false;
    if (mode === "senza" && has) return false;
  }
  return true;
}

// === Aggregazione reportistica (Task #189) ===
// Gruppo di report lungo una dimensione (negozio / addetto / cliente).
export interface CjReportGroup {
  key: string;
  label: string;
  clienti: number;
  contratti: number;
  attivati: number;
}

/**
 * Aggrega le righe item-level della reportistica lungo una dimensione scelta
 * dal chiamante (`keyFn`). `clienti` = journey distinte (Set su journeyId),
 * `contratti` = numero di item, `attivati` = item in uno stato attivo
 * (`isCjItemActive`). Ordina per contratti decrescente, poi attivati
 * decrescente, poi label (it).
 */
export function aggregateReport(
  rows: CjReportRow[],
  keyFn: (r: CjReportRow) => { key: string; label: string },
): CjReportGroup[] {
  const map = new Map<string, {
    label: string; journeys: Set<string>; contratti: number; attivati: number;
  }>();
  for (const r of rows) {
    const { key, label } = keyFn(r);
    let e = map.get(key);
    if (!e) {
      e = { label, journeys: new Set(), contratti: 0, attivati: 0 };
      map.set(key, e);
    }
    e.journeys.add(r.journeyId);
    e.contratti += 1;
    if (isCjItemActive(r)) e.attivati += 1;
  }
  return Array.from(map.entries())
    .map(([key, e]) => ({
      key,
      label: e.label,
      clienti: e.journeys.size,
      contratti: e.contratti,
      attivati: e.attivati,
    }))
    .sort((a, b) => b.contratti - a.contratti || b.attivati - a.attivati || a.label.localeCompare(b.label, "it"));
}

// Esito del reconcile journey ⇐ vendite BiSuite. Oltre ai conteggi di journey
// e contratti elaborati espone gli SCARTI: vendite senza CF/P.IVA che non
// possono essere agganciate a nessun cliente. `skippedNoIdentityWithDriver`
// è il sottoinsieme che conteneva almeno un articolo di una pista tracciata
// (le sole che avrebbero prodotto un contratto in journey): è il numero da
// guardare per capire se stiamo perdendo acquisti reali.
export type CjReconcileResult = {
  journeys: number;
  items: number;
  skippedNoIdentity: number;
  skippedNoIdentityWithDriver: number;
  // Journey/item rimossi perché non più qualificati (es. dopo lo spostamento
  // in avanti della data trigger o cancellazioni lato BiSuite).
  removedJourneys: number;
  removedItems: number;
  // Journey già esistenti la cui data di apertura (T0) è stata ricalcolata:
  // spostata indietro (trovata una SIM valida più vecchia) o in avanti (la
  // SIM precedente non qualifica più, es. annullata o trigger spostato).
  t0MovedBack: number;
  t0MovedForward: number;
};

export const CJ_T0_SHIFT_NOTIFICATION_STATUS = "cj_t0_shift" as const;
export const CJ_GETTONE_TABLE: number[] = [0, 20, 30, 40, 100, 120];
export const CJ_WINDOW_MONTHS = 5;

// I 5 driver NON-mobile che concorrono al gettone (la mobile è il trigger,
// non conta come pista cross-sell).
export const CJ_NON_MOBILE_DRIVERS: CjDriver[] = [
  "fisso", "energia", "assicurazioni", "telefono", "protetti",
];

// Numero massimo di piste cross-sell saturabili (= journey "piena").
export const CJ_MAX_PISTE = CJ_GETTONE_TABLE.length - 1;

/** Gettone (€) per `n` piste non-mobile attive, con clamp a [0, CJ_MAX_PISTE]. */
export function gettoneForPiste(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const i = Math.max(0, Math.min(CJ_MAX_PISTE, Math.round(n)));
  return CJ_GETTONE_TABLE[i];
}

function clampSaturation(pct: number): number {
  if (!Number.isFinite(pct)) return 100;
  return Math.max(0, Math.min(100, pct));
}

// Numero di prodotti (piste cross-sell) aggiuntivi simulati per cliente, con
// clamp a [0, CJ_MAX_PISTE]. Valore non finito => CJ_MAX_PISTE (saturazione
// completa = comportamento storico dello scenario "+5").
function clampAddProducts(n: number): number {
  if (!Number.isFinite(n)) return CJ_MAX_PISTE;
  return Math.max(0, Math.min(CJ_MAX_PISTE, Math.round(n)));
}

/**
 * Incremento di gettone (€) per una journey con `pisteAttive` piste cross-sell
 * attive e `fatturato` maturato, nello scenario in cui guadagnasse
 * `addProducts` piste in più (cap a CJ_MAX_PISTE). Sempre >= 0. Con
 * `addProducts = CJ_MAX_PISTE` (o più) equivale al potenziale pieno residuo
 * fino alla saturazione completa: è il caso che riproduce il comportamento
 * storico ("+5").
 */
export function gettoneIncremento(
  pisteAttive: number,
  fatturato: number,
  addProducts: number,
): number {
  const add = clampAddProducts(addProducts);
  const piste = Number.isFinite(pisteAttive) ? Math.max(0, pisteAttive) : 0;
  const target = Math.min(CJ_MAX_PISTE, piste + add);
  return Math.max(0, gettoneForPiste(target) - fatturato);
}

// Fra due stringhe tiene il minimo lessicografico ignorando i valori vuoti
// (commutativa => attribuzione indipendente dall'ordine delle righe).
function minNonEmpty(cur: string, val: string): string {
  if (!val) return cur;
  if (!cur) return val;
  return val < cur ? val : cur;
}

// Estrae la data (YYYY-MM-DD, in UTC) da un timestamp ISO. `openedAt` deriva
// dalla data vendita (mezzanotte UTC), quindi i primi 10 caratteri sono la
// data corretta senza ambiguità di fuso orario. Ritorna null se malformato.
function isoDateOnly(iso: string): string | null {
  const d = iso.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

// Indice mese assoluto (anno*12 + mese, mese 0-based) da un timestamp ISO, in
// UTC. Ritorna null se mancante o malformato. Serve a confrontare il mese di un
// contratto con il mese di T0 (apertura journey).
export function monthOfIso(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const d = isoDateOnly(iso);
  if (d == null) return null;
  const year = Number(d.slice(0, 4));
  const month = Number(d.slice(5, 7)) - 1;
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null;
  return year * 12 + month;
}

// Una pista cross-sell rientra nella finestra del gettone se il suo contratto è
// nel mese solare T0 o nei cinque mesi successivi inclusi. I contratti fuori
// T0–T5 NON contano. In assenza di T0 o di data evento (dato non
// collocabile) non si penalizza: la pista conta comunque.
export function pisteInWindow(eventDate: string | null, t0Month: number | null): boolean {
  if (t0Month == null) return true;
  const m = monthOfIso(eventDate);
  if (m == null) return true;
  return m >= t0Month && m <= t0Month + CJ_WINDOW_MONTHS;
}

// Sintesi per-journey usata dall'analisi gettoni. Una riga per cliente.
export interface CjGettoneBreakdown {
  gettoneBase: number;
  gettoneBaseMaturato: number;
  gettoneBaseEsplicito: number;
  gettoneBasePresunto: number;
  gettoneBaseConfermato: number;
  extraCoppie: number;
  extraStimato: number;
  extraMaturato: number;
  extraEsplicito: number;
  extraPresunto: number;
  extraConfermato: number;
}
export interface CjGettoneJourney extends CjGettoneBreakdown {
  journeyId: string;
  cliente: string;
  customerType: string;
  // Negozio/addetto della SIM che apre la journey (fallback: primo item con
  // attribuzione disponibile). Il negozio usa sempre l'origine della vendita.
  pdv: string;
  addetto: string;
  // Ripartizione per negozio: SIM attive vendute qui, apertura della journey
  // e premi extra delle coppie smartphone vendute qui. I valori base restano
  // assegnati al negozio di apertura.
  pdvAllocations?: CjGettonePdvAllocation[];
  // Ripartizione per addetto (simmetrica a pdvAllocations): il ramo di apertura
  // (gettone base e potenziale) resta sull'addetto della SIM T0, mentre ogni
  // SIM aggiuntiva e coppia extra (+20 €) segue l'addetto che l'ha venduta.
  addettoAllocations?: CjGettoneAddettoAllocation[];
  // Ripartizione congiunta (negozio, addetto) per il sotto-dettaglio addetti
  // per negozio, coerente con entrambe le classifiche.
  pdvAddettoAllocations?: CjGettonePdvAddettoAllocation[];
  // Data attivazione SIM (T0), ISO string o null.
  openedAt: string | null;
  // Data di inserimento SIM (coorte del filtro a intervallo), ISO o null.
  insertedAt: string | null;
  // N. SIM mobile ATTIVE del cliente (volume item-level, >= 1: la cohort
  // include solo clienti con almeno una SIM mobile attiva).
  simAttive: number;
  // Piste NON-mobile distinte attive (0..CJ_MAX_PISTE).
  pisteAttive: number;
  // Fatturato STIMATO (€) = gettoneForPiste(pisteAttive): gettone che il
  // cliente vale con le piste attive oggi (esito economico non ancora
  // necessariamente confermato).
  fatturato: number;
  // Piste NON-mobile distinte con esito economico "pagato" (DRMS/manuale, o
  // presunto per i driver in CJ_PRESUMED_PAID_DRIVERS, es. smartphone) dal
  // DRMS (sottoinsieme di pisteAttive).
  pisteConfermate: number;
  // Fatturato MATURATO (€) = gettoneForPiste(pisteConfermate): quota del
  // gettone già confermata da esito DRMS come pagata.
  fatturatoMaturato: number;
  // Potenziale "pieno": gettone aggiuntivo se la journey arrivasse a
  // saturazione completa (tutte le piste attive). Sempre >= 0.
  potenzialePieno: number;
}

export interface CjGettonePdvAllocation {
  pdv: string;
  simAttive: number;
  openedHere: boolean;
  extraCoppie: number;
  extraStimato: number;
  extraMaturato: number;
  extraEsplicito: number;
  extraPresunto: number;
  extraConfermato: number;
}

export interface CjGettoneAddettoAllocation {
  addetto: string;
  simAttive: number;
  openedHere: boolean;
  extraCoppie: number;
  extraStimato: number;
  extraMaturato: number;
  extraEsplicito: number;
  extraPresunto: number;
  extraConfermato: number;
}

export interface CjGettonePdvAddettoAllocation {
  pdv: string;
  addetto: string;
  simAttive: number;
  openedHere: boolean;
  extraCoppie: number;
  extraStimato: number;
  extraMaturato: number;
  extraEsplicito: number;
  extraPresunto: number;
  extraConfermato: number;
}

export type CjPdvAttribution = "origine" | "destinazione";

export function cjReportPdv(
  row: Pick<CjReportRow, "pdvOrigine" | "pdvDestinazioneEffettiva"> | undefined,
  attribution: CjPdvAttribution = "origine",
): string {
  if (attribution === "destinazione") {
    return (row?.pdvDestinazioneEffettiva ?? "").trim() || CJ_NO_DESTINATION_FILTER_VALUE;
  }
  return (row?.pdvOrigine ?? "").trim();
}

/**
 * Costruisce una `CjGettoneJourney` per ogni journey distinta a partire dalle
 * righe item-level della reportistica. La COHORT include solo i clienti con
 * almeno una SIM mobile in stato attivo (`isCjItemActive`): le journey con
 * mobile non attivo (ko/stornato/annullato) o senza mobile sono escluse.
 * Le piste attive contano i driver NON-mobile distinti con almeno un item in
 * uno stato attivo. L'energia (gas/luce) conta come una sola pista perché la
 * riga report porta già il driver aggregato.
 */
export function buildGettoneJourneys(
  rows: CjReportRow[],
  attribution: CjPdvAttribution = "origine",
): CjGettoneJourney[] {
  const grouped = new Map<string, CjReportRow[]>();
  for (const r of rows) {
    const list = grouped.get(r.journeyId) ?? [];
    list.push(r);
    grouped.set(r.journeyId, list);
  }
  const t0ByJourney = new Map(Array.from(grouped, ([id, list]) =>
    [id, cjT0Month(list.find(r => r.openedAt)?.openedAt ?? null, list)]));
  const phonesByJourney = new Map(Array.from(grouped, ([id, list]) =>
    [id, cjPhoneEligibility(list, t0ByJourney.get(id) ?? null, list.find(r => r.openedAt)?.openedAt, list[0]?.triggerBisuiteId)]));
  const triggerMobileByJourney = new Map<string, CjReportRow | undefined>();
  for (const [id, list] of grouped) {
    triggerMobileByJourney.set(id, selectCjTriggerMobile(list));
  }
  const map = new Map<string, {
    cliente: string; customerType: string;
    mobilePdv: string; mobileAddetto: string;
    anyPdv: string; anyAddetto: string;
    openedAt: string | null;
    // Data di inserimento della coorte: la più vecchia fra le SIM mobile
    // attive (fallback: prima riga mobile attiva incontrata). Serve al filtro
    // a intervallo dell'analisi gettoni, che ragiona per data inserimento.
    insertedAt: string | null;
    simAttive: number;
    // Candidati pista: driver non-mobile attivi con la loro data evento.
    // Il conteggio distinto in-finestra avviene dopo aver fissato T0.
     candidates: { driver: CjDriver; eventDate: string | null; pagato: boolean; explicit: boolean; confirmed: boolean }[];
  }>();
  for (const r of rows) {
    let e = map.get(r.journeyId);
    if (!e) {
      e = {
        cliente: r.cliente, customerType: r.customerType,
        mobilePdv: cjReportPdv(triggerMobileByJourney.get(r.journeyId), attribution),
        mobileAddetto: triggerMobileByJourney.get(r.journeyId)?.addetto?.trim() ?? "",
        anyPdv: "", anyAddetto: "",
        openedAt: r.openedAt ?? null, insertedAt: null, simAttive: 0,
        candidates: [],
      };
      map.set(r.journeyId, e);
    }
    // Fallback deterministico se la SIM trigger o il suo negozio non sono
    // visibili: fra i valori di origine non vuoti teniamo il minimo lessicografico.
    e.anyPdv = minNonEmpty(e.anyPdv, cjReportPdv(r, attribution));
    e.anyAddetto = minNonEmpty(e.anyAddetto, r.addetto);
    if (r.driver === "mobile" && isCjMobileEligible(r) && pisteInWindow(r.eventDate, t0ByJourney.get(r.journeyId) ?? null)) {
      if (isCjItemActive(r)) {
        e.simAttive += 1;
        // Coorte per data inserimento: teniamo la SIM mobile attiva più
        // vecchia (confronto per sola data UTC).
        const ins = r.insertedAt ?? null;
        if (ins != null) {
          const cur = e.insertedAt;
          if (cur == null) e.insertedAt = ins;
          else {
            const a = isoDateOnly(ins), b = isoDateOnly(cur);
            if (a != null && (b == null || a < b)) e.insertedAt = ins;
          }
        }
      }
    }
    if (!e.openedAt && r.openedAt) e.openedAt = r.openedAt;
    if (r.driver !== "mobile" && isCjItemActive(r)) {
      if (r.driver === "telefono" && phonesByJourney.get(r.journeyId)?.get(cjPhoneKey(r))?.kind !== "iniziale") continue;
      e.candidates.push({
        driver: r.driver,
        eventDate: r.eventDate ?? null,
        // smartphone: liquidato presunto (nessun processo automatico).
        pagato: ["pagato", "riaccreditato"].includes(effectiveEconomicState(r) ?? ""),
        explicit: ["pagato", "riaccreditato"].includes(r.economicState ?? r.state),
        confirmed: !!r.gettoneConfirmed,
      });
    }
  }
  return Array.from(map.entries())
    // Cohort: solo clienti con SIM mobile attiva.
    .filter(([, e]) => e.simAttive >= 1)
    .map(([journeyId, e]) => {
      // T0 = mese di apertura journey; fallback alla prima SIM mobile attiva,
      // poi al primo evento in assoluto. Solo i mesi solari T0–T5 inclusi
      // contano come pista cross-sell.
      const t0Month = t0ByJourney.get(journeyId) ?? null;
      const activeDrivers = new Set<CjDriver>();
      const paidDrivers = new Set<CjDriver>();
      const explicitDrivers = new Set<CjDriver>();
      const confirmedDrivers = new Set<CjDriver>();
      for (const c of e.candidates) {
        if (!pisteInWindow(c.eventDate, t0Month)) continue;
        activeDrivers.add(c.driver);
        if (c.pagato) paidDrivers.add(c.driver);
        if (c.explicit) explicitDrivers.add(c.driver);
        if (c.confirmed) confirmedDrivers.add(c.driver);
      }
      const pisteAttive = activeDrivers.size;
      const pisteConfermate = paidDrivers.size;
      const gettoneBase = gettoneForPiste(pisteAttive);
      const gettoneBaseMaturato = gettoneForPiste(pisteConfermate);
      const extra = [...(phonesByJourney.get(journeyId)?.values() ?? [])].filter(p => p.kind === "extra");
      const extraStimato = extra.length * 20;
      const extraMaturato = extra.filter(p => p.paid).length * 20;
      const extraEsplicito = extra.filter(p => p.explicit).length * 20;
      const pdvAllocations = new Map<string, CjGettonePdvAllocation>();
      const ensurePdvAllocation = (pdv: string): CjGettonePdvAllocation => {
        const key = pdv.trim();
        let allocation = pdvAllocations.get(key);
        if (!allocation) {
          allocation = {
            pdv: key, simAttive: 0, openedHere: false,
            extraCoppie: 0, extraStimato: 0, extraMaturato: 0,
            extraEsplicito: 0, extraPresunto: 0, extraConfermato: 0,
          };
          pdvAllocations.set(key, allocation);
        }
        return allocation;
      };
      const addettoAllocations = new Map<string, CjGettoneAddettoAllocation>();
      const ensureAddettoAllocation = (addetto: string): CjGettoneAddettoAllocation => {
        const key = addetto.trim();
        let allocation = addettoAllocations.get(key);
        if (!allocation) {
          allocation = {
            addetto: key, simAttive: 0, openedHere: false,
            extraCoppie: 0, extraStimato: 0, extraMaturato: 0,
            extraEsplicito: 0, extraPresunto: 0, extraConfermato: 0,
          };
          addettoAllocations.set(key, allocation);
        }
        return allocation;
      };
      const pdvAddettoAllocations = new Map<string, CjGettonePdvAddettoAllocation>();
      const ensurePdvAddettoAllocation = (pdv: string, addetto: string): CjGettonePdvAddettoAllocation => {
        const pdvKey = pdv.trim();
        const addettoKey = addetto.trim();
        const compositeKey = `${pdvKey}\0${addettoKey}`;
        let allocation = pdvAddettoAllocations.get(compositeKey);
        if (!allocation) {
          allocation = {
            pdv: pdvKey, addetto: addettoKey, simAttive: 0, openedHere: false,
            extraCoppie: 0, extraStimato: 0, extraMaturato: 0,
            extraEsplicito: 0, extraPresunto: 0, extraConfermato: 0,
          };
          pdvAddettoAllocations.set(compositeKey, allocation);
        }
        return allocation;
      };
      const openingPdv = e.mobilePdv || e.anyPdv;
      const openingAddetto = e.mobileAddetto || e.anyAddetto;
      ensurePdvAllocation(openingPdv).openedHere = true;
      ensureAddettoAllocation(openingAddetto).openedHere = true;
      ensurePdvAddettoAllocation(openingPdv, openingAddetto).openedHere = true;
      const journeyRows = grouped.get(journeyId) ?? [];
      for (const row of journeyRows) {
        const rowPdv = cjReportPdv(row, attribution);
        const rowAddetto = (row.addetto ?? "").trim();
        if (row.driver === "mobile"
            && isCjMobileEligible(row)
            && isCjItemActive(row)
            && pisteInWindow(row.eventDate, t0Month)) {
          ensurePdvAllocation(rowPdv).simAttive += 1;
          ensureAddettoAllocation(rowAddetto).simAttive += 1;
          ensurePdvAddettoAllocation(rowPdv, rowAddetto).simAttive += 1;
        }
        if (row.driver !== "telefono") continue;
        const pair = phonesByJourney.get(journeyId)?.get(cjPhoneKey(row));
        if (pair?.kind !== "extra") continue;
        const pairedMobile = pair.mobile
          ? journeyRows.find(candidate => candidate === pair.mobile)
          : undefined;
        const pairPdv = rowPdv || cjReportPdv(pairedMobile, attribution);
        const pairAddetto = rowAddetto || (pairedMobile?.addetto ?? "").trim();
        for (const allocation of [
          ensurePdvAllocation(pairPdv),
          ensureAddettoAllocation(pairAddetto),
          ensurePdvAddettoAllocation(pairPdv, pairAddetto),
        ]) {
          allocation.extraCoppie += 1;
          allocation.extraStimato += 20;
          if (pair.paid) allocation.extraMaturato += 20;
          if (pair.explicit) allocation.extraEsplicito += 20;
          if (pair.paid && !pair.explicit) allocation.extraPresunto += 20;
          if (pair.confirmed) allocation.extraConfermato += 20;
        }
      }
      const fatturato = gettoneBase + extraStimato;
      const fatturatoMaturato = gettoneBaseMaturato + extraMaturato;
      return {
        journeyId,
        cliente: e.cliente,
        customerType: e.customerType,
        pdv: openingPdv,
        addetto: openingAddetto,
        pdvAllocations: Array.from(pdvAllocations.values()).sort((a, b) => a.pdv.localeCompare(b.pdv, "it")),
        addettoAllocations: Array.from(addettoAllocations.values()).sort((a, b) => a.addetto.localeCompare(b.addetto, "it")),
        pdvAddettoAllocations: Array.from(pdvAddettoAllocations.values()).sort((a, b) =>
          a.pdv.localeCompare(b.pdv, "it") || a.addetto.localeCompare(b.addetto, "it"),
        ),
        openedAt: e.openedAt,
        insertedAt: e.insertedAt,
        simAttive: e.simAttive,
        pisteAttive,
        fatturato,
        pisteConfermate,
        fatturatoMaturato,
        gettoneBase, gettoneBaseMaturato,
        gettoneBaseEsplicito: gettoneForPiste(explicitDrivers.size),
        gettoneBasePresunto: gettoneBaseMaturato - gettoneForPiste(explicitDrivers.size),
        gettoneBaseConfermato: gettoneForPiste(confirmedDrivers.size),
        extraCoppie: extra.length, extraStimato, extraMaturato,
        extraEsplicito, extraPresunto: extraMaturato - extraEsplicito,
        extraConfermato: extra.filter(p => p.confirmed).length * 20,
        potenzialePieno: Math.max(0, gettoneForPiste(CJ_MAX_PISTE) - gettoneBase),
      };
    });
}

export interface CjGettoneAuditContract {
  itemId: string;
  driver: CjDriver;
  contract: string;
  description: string;
  pdv: string;
  addetto: string;
  eventDate: string | null;
  state: string;
  economicState: string | null;
  drmsOutcomeState: string | null;
  economicSource: string;
  gettoneConfirmed: boolean;
  eligible: boolean;
  phoneReason: string | null;
  phoneKind: CjPhoneKind | null;
}

export interface CjGettoneAuditCustomer {
  journeyId: string;
  cliente: string;
  customerType: string;
  pdv: string;
  addetto: string;
  gettone: CjGettoneJourney;
  contracts: CjGettoneAuditContract[];
  contractsByTrack: Partial<Record<CjDriver, number>>;
  tracks: CjDriver[];
  validPhones: number;
  confirmedManualItems: number;
}

/**
 * Audit rows for the gettone detail. The caller passes exactly the filtered
 * and authorized report rows used to build the displayed cohort, so this
 * function cannot widen its perimeter. It adds contract-level evidence
 * without allocating the non-linear base tier to individual products.
 */
export function buildGettoneAuditDetails(
  rows: CjReportRow[],
  selected: CjGettoneJourney[],
  attribution: CjPdvAttribution = "origine",
): CjGettoneAuditCustomer[] {
  const selectedById = new Map(selected.map(j => [j.journeyId, j]));
  const grouped = new Map<string, CjReportRow[]>();
  for (const row of rows) {
    if (!selectedById.has(row.journeyId)) continue;
    const list = grouped.get(row.journeyId) ?? [];
    list.push(row);
    grouped.set(row.journeyId, list);
  }
  const output: CjGettoneAuditCustomer[] = [];
  for (const [journeyId, journeyRows] of grouped) {
    const gettone = selectedById.get(journeyId)!;
    const first = journeyRows[0];
    const t0Month = cjT0Month(first.openedAt, journeyRows);
    const phones = cjPhoneEligibility(
      journeyRows, t0Month, first.openedAt, first.triggerBisuiteId,
    );
    const contractsByTrack: Partial<Record<CjDriver, number>> = {};
    const tracks = new Set<CjDriver>();
    const contracts: CjGettoneAuditContract[] = [];
    let validPhones = 0;
    let confirmedManualItems = 0;
    for (const row of journeyRows) {
      if (row.gettoneConfirmed) confirmedManualItems++;
      const activeInWindow = isCjItemActive(row) && pisteInWindow(row.eventDate, t0Month);
      const phone = row.driver === "telefono" ? phones.get(cjPhoneKey(row)) : undefined;
      const eligible = row.driver === "mobile"
        ? isCjMobileEligible(row) && activeInWindow
        : row.driver === "telefono"
          ? phone?.kind === "iniziale" || phone?.kind === "extra"
          : activeInWindow;
      if (phone?.kind === "extra") validPhones++;
      if (eligible && row.driver !== "mobile" && (row.driver !== "telefono" || phone?.kind === "iniziale")) {
        contractsByTrack[row.driver] = (contractsByTrack[row.driver] ?? 0) + 1;
        tracks.add(row.driver);
      }
      // Include all mobile SIMs in T0–T5, all admitted base contracts and all
      // phones (including rejected ones, whose reason is the point of detail).
      if (row.driver !== "telefono" && row.driver !== "mobile" && !eligible) continue;
      if (row.driver === "mobile" && !eligible && !isCjMobileEligible(row)) continue;
      contracts.push({
        itemId: row.itemId ?? `${row.bisuiteSaleId ?? ""}:${row.bisuiteArticleId ?? ""}`,
        driver: row.driver,
        contract: row.codiceContratto || "—",
        description: row.descrizione || row.tipologia || row.categoria || "—",
        pdv: attribution === "destinazione"
          ? cjReportPdv(row, "destinazione")
          : (row.pdvOrigine ?? row.pdv ?? "").trim(),
        addetto: (row.addetto ?? "").trim(),
        eventDate: row.eventDate ?? null,
        state: row.state,
        economicState: row.economicState
          ?? (["pagato", "annullato", "stornato", "riaccreditato"].includes(row.state) ? row.state : null),
        drmsOutcomeState: row.drmsOutcomeState ?? null,
        economicSource: row.economicStateManual ? "Manuale"
          : row.drmsOutcomeState ? "DRMS"
            : row.economicState || ["pagato", "annullato", "stornato", "riaccreditato"].includes(row.state)
              ? "Esito economico" : row.driver === "telefono" && eligible
              ? "Presunto smartphone" : "Nessun esito",
        gettoneConfirmed: !!row.gettoneConfirmed,
        eligible,
        phoneReason: phone ? CJ_PHONE_REASONS[phone.kind] : null,
        phoneKind: phone?.kind ?? null,
      });
    }
    const pdv = gettone.pdv;
    const addetto = gettone.addetto;
    output.push({
      journeyId,
      cliente: first.cliente || first.customerKey,
      customerType: first.customerType,
      pdv,
      addetto,
      gettone,
      contracts,
      contractsByTrack,
      tracks: CJ_NON_MOBILE_DRIVERS.filter(driver => tracks.has(driver)),
      validPhones,
      confirmedManualItems,
    });
  }
  return output.sort((a, b) => a.cliente.localeCompare(b.cliente, "it"));
}

/**
 * Filtra le journey per data di attivazione SIM (coorte). `from`/`to` sono
 * stringhe `YYYY-MM-DD` (estremi inclusi) o vuote/null per nessun limite.
 * Una journey senza `openedAt` passa solo se NON c'è alcun limite di data
 * (non collocabile in una coorte temporale).
 */
export function filterGettoneByDate(
  journeys: CjGettoneJourney[],
  from?: string | null,
  to?: string | null,
): CjGettoneJourney[] {
  const f = from || null;
  const t = to || null;
  const hasRange = f != null || t != null;
  return journeys.filter((j) => {
    if (!j.openedAt) return !hasRange;
    // Confronto per sola data (UTC) per evitare ambiguità di fuso orario sui
    // bordi: gli estremi `from`/`to` sono YYYY-MM-DD e li confrontiamo come
    // stringhe con la data UTC dell'attivazione.
    const d = isoDateOnly(j.openedAt);
    if (d == null) return false;
    if (f != null && d < f) return false;
    if (t != null && d > t) return false;
    return true;
  });
}

/**
 * Filtra le journey per data di INSERIMENTO della SIM (coorte). Stessa logica
 * a estremi inclusi di `filterGettoneByDate`, ma usa `insertedAt` invece di
 * `openedAt`. È il filtro a intervallo usato dall'analisi gettoni nella UI:
 * il pavimento per data attivazione (config Customer Journey) resta separato
 * e applicato a parte. Una journey senza `insertedAt` passa solo se NON c'è
 * alcun limite di data.
 */
export function filterGettoneByInsertDate(
  journeys: CjGettoneJourney[],
  from?: string | null,
  to?: string | null,
): CjGettoneJourney[] {
  const f = from || null;
  const t = to || null;
  const hasRange = f != null || t != null;
  return journeys.filter((j) => {
    if (!j.insertedAt) return !hasRange;
    const d = isoDateOnly(j.insertedAt);
    if (d == null) return false;
    if (f != null && d < f) return false;
    if (t != null && d > t) return false;
    return true;
  });
}

// Gruppo dell'analisi gettoni lungo una dimensione (negozio / addetto /
// ragione sociale).
export interface CjGettoneGroup extends CjGettoneBreakdown {
  key: string;
  label: string;
  // Un ramo iniziale per cliente qualificato + coppie extra valide, deduplicate.
  ramiSimAperti: number;
  // N. SIM mobile attivate nel periodo (volume item-level).
  simAttivate: number;
  // N. clienti distinti con SIM attiva (journey distinte del gruppo).
  clienti: number;
  // Clienti con almeno una pista cross-sell attiva ("+prodotti").
  conProdotti: number;
  // Fatturato stimato (€) = somma dei gettoni as-is.
  fatturato: number;
  // Fatturato maturato (€) = somma dei gettoni sulle sole piste pagate (DRMS).
  fatturatoMaturato: number;
  // Potenziale non espresso (€) alla saturazione scelta.
  potenziale: number;
  // Potenziale base totale (€) = aperture base del gruppo × gettone massimo (120 €).
  // Vale 0 per un negozio senza aperture base (solo vendite extra / SIM successive).
  potenzialeBaseTotale: number;
  // Percentuale di potenziale base saturato (0..100): gettoneBase / potenzialeBaseTotale * 100.
  // null quando potenzialeBaseTotale === 0 (nessuna apertura base).
  saturazionePotenzialePct: number | null;
}

export interface CjGettoneTotals extends CjGettoneBreakdown {
  // Non è il numero di anagrafiche: comprende anche i rami con premio extra.
  ramiSimAperti: number;
  // N. SIM mobile attivate nel periodo (volume item-level).
  simAttivate: number;
  // N. clienti distinti con SIM attiva.
  clienti: number;
  conProdotti: number;
  // Fatturato stimato (€) sulle piste attive.
  fatturato: number;
  // Fatturato maturato (€) confermato da esito DRMS "pagato".
  fatturatoMaturato: number;
  potenziale: number;
  // Potenziale base totale (€) = clienti × gettone massimo (120 €).
  potenzialeBaseTotale: number;
  // Totale piste cross-sell attive (per eventuale media).
  pisteAttive: number;
}

/**
 * Aggrega le journey dell'analisi lungo una dimensione (`keyFn`). Il
 * `potenziale` non espresso è il gettone incrementale dello scenario simulato,
 * scalato per la percentuale di clienti attesa (`saturationPct`, 0..100). Lo
 * scenario assume che ogni cliente guadagni `addProducts` piste cross-sell in
 * più (cap a CJ_MAX_PISTE); con il default `addProducts = CJ_MAX_PISTE` lo
 * scenario è la saturazione completa e il calcolo coincide col potenziale
 * pieno residuo storico. Ordina per fatturato↓, poi clienti↓, poi label (it).
 */
export function aggregateGettone(
  journeys: CjGettoneJourney[],
  keyFn: (j: CjGettoneJourney) => { key: string; label: string },
  saturationPct: number,
  addProducts: number = CJ_MAX_PISTE,
): CjGettoneGroup[] {
  const s = clampSaturation(saturationPct) / 100;
  const maxBasePerOpening = gettoneForPiste(CJ_MAX_PISTE);
  const map = new Map<string, {
    label: string; simAttivate: number; clienti: number; conProdotti: number;
    fatturato: number; fatturatoMaturato: number; incremento: number; journeys: CjGettoneJourney[];
  }>();
  for (const j of journeys) {
    const { key, label } = keyFn(j);
    let e = map.get(key);
    if (!e) {
      e = { label, simAttivate: 0, clienti: 0, conProdotti: 0, fatturato: 0, fatturatoMaturato: 0, incremento: 0, journeys: [] };
      map.set(key, e);
    }
    e.simAttivate += j.simAttive;
    e.clienti += 1;
    if (j.pisteAttive >= 1) e.conProdotti += 1;
    e.fatturato += j.fatturato;
    e.fatturatoMaturato += j.fatturatoMaturato;
    e.journeys.push(j);
    e.incremento += gettoneIncremento(j.pisteAttive, j.gettoneBase ?? j.fatturato, addProducts);
  }
  return Array.from(map.entries())
    .map(([key, e]) => {
      const breakdown = sumCjGettoneBreakdown(e.journeys);
      const potenzialeBaseTotale = e.clienti * maxBasePerOpening;
      const saturazionePotenzialePct = potenzialeBaseTotale > 0
        ? (breakdown.gettoneBase / potenzialeBaseTotale) * 100
        : null;
      return {
        key,
        label: e.label,
        simAttivate: e.simAttivate,
        clienti: e.clienti,
        ramiSimAperti: e.clienti + e.journeys.reduce((sum, j) => sum + (j.extraCoppie ?? 0), 0),
        conProdotti: e.conProdotti,
        fatturato: e.fatturato,
        fatturatoMaturato: e.fatturatoMaturato,
        ...breakdown,
        potenziale: e.incremento * s,
        potenzialeBaseTotale,
        saturazionePotenzialePct,
      };
    })
    .sort((a, b) => b.fatturato - a.fatturato || b.clienti - a.clienti || a.label.localeCompare(b.label, "it"));
}

export function getCjAllowedPdvKeys(
  filters: CjListFilters,
  attribution: CjPdvAttribution = "origine",
): Set<string> | null {
  if (attribution === "destinazione") {
    const dest = filters.pdvDestinazioneFilter ?? [];
    return dest.length > 0 ? new Set(dest) : null;
  }
  const pdv = filters.pdvFilter ?? [];
  const orig = filters.pdvOrigineFilter ?? [];
  if (pdv.length > 0 && orig.length > 0) {
    const origSet = new Set(orig);
    return new Set(pdv.filter((p) => origSet.has(p)));
  }
  if (pdv.length > 0) return new Set(pdv);
  if (orig.length > 0) return new Set(orig);
  return null;
}

export function getCjAllowedAddettoKeys(filters: CjListFilters): Set<string> | null {
  if (filters.addettoFilter && filters.addettoFilter !== "tutti") {
    return new Set([filters.addettoFilter]);
  }
  return null;
}

/**
 * Filtra le journey dell'Analisi gettoni a livello di cliente/journey senza
 * troncare le piste cross-sell T0–T5 vendute da altri negozi o addetti.
 * I facet di negozio/addetto considerano le righe che attribuiscono una SIM
 * attiva o una coppia extra alla journey (più eventuale fallback di apertura),
 * così il perimetro dei clienti selezionati resta coerente con le classifiche
 * per negozio/addetto, mentre tipo cliente, ragione sociale, stato e ricerca
 * guardano l'intera journey.
 */
export function filterGettoneJourneysByFilters(
  rows: CjReportRow[],
  journeys: CjGettoneJourney[],
  filters: CjListFilters,
): CjGettoneJourney[] {
  const hasFilter =
    filters.typeFilter !== "tutti" ||
    (filters.pdvFilter?.length ?? 0) > 0 ||
    (filters.pdvOrigineFilter?.length ?? 0) > 0 ||
    (filters.pdvDestinazioneFilter?.length ?? 0) > 0 ||
    !!(filters.ragioneSocialeFilter ?? "").trim() ||
    filters.addettoFilter !== "tutti" ||
    filters.stateFilter !== "tutti" ||
    !!filters.search.trim();
  if (!hasFilter) return journeys;

  const journeyIdSet = new Set(journeys.map((j) => j.journeyId));
  const grouped = new Map<string, CjReportRow[]>();
  for (const r of rows) {
    if (!journeyIdSet.has(r.journeyId)) continue;
    const list = grouped.get(r.journeyId) ?? [];
    list.push(r);
    grouped.set(r.journeyId, list);
  }

  return journeys.filter((journey) => {
    const journeyRows = grouped.get(journey.journeyId) ?? [];
    const openedAt = journey.openedAt ?? journeyRows.find((r) => r.openedAt)?.openedAt ?? null;
    const t0Month = cjT0Month(openedAt, journeyRows);
    const phones = cjPhoneEligibility(journeyRows, t0Month, openedAt, journeyRows[0]?.triggerBisuiteId);

    const pdvs = new Set<string>();
    const pdvOrigini = new Set<string>();
    const pdvDestinazioni = new Set<string>();
    const addetti = new Set<string>();
    const states = new Set<CjItemState | CjEconomicState>();
    const searchParts = new Set<string>();
    if (journey.cliente) searchParts.add(journey.cliente);
    let ragioneSociale: string | null = null;

    for (const r of journeyRows) {
      if (!ragioneSociale && r.ragioneSociale) ragioneSociale = r.ragioneSociale;
      if (r.state) states.add(r.state);
      if (r.economicState) states.add(r.economicState);
      for (const part of [r.cliente, r.ragioneSociale, r.customerKey, r.addetto, r.pdvOrigine, r.pdvDestinazioneEffettiva]) {
        if (part) searchParts.add(part);
      }

      const isActiveEligibleMobile =
        r.driver === "mobile" &&
        isCjMobileEligible(r) &&
        isCjItemActive(r) &&
        pisteInWindow(r.eventDate, t0Month);
      const isExtraPhone =
        r.driver === "telefono" &&
        phones.get(cjPhoneKey(r))?.kind === "extra";

      if (isActiveEligibleMobile || isExtraPhone) {
        if (r.pdv) pdvs.add(r.pdv);
        if (r.pdvOrigine) pdvOrigini.add(r.pdvOrigine);
        const dest = (r.pdvDestinazioneEffettiva ?? "").trim();
        pdvDestinazioni.add(dest || CJ_NO_DESTINATION_FILTER_VALUE);
        if (r.addetto) addetti.add(r.addetto);
      }
    }

    // Fallback se la SIM mobile aveva negozio/addetto vuoti e buildGettoneJourneys
    // ha ereditato `anyPdv`/`anyAddetto` da un'altra riga della journey.
    if (pdvs.size === 0 && pdvOrigini.size === 0) {
      for (const r of journeyRows) {
        if (r.pdv) pdvs.add(r.pdv);
        if (r.pdvOrigine) pdvOrigini.add(r.pdvOrigine);
        const dest = (r.pdvDestinazioneEffettiva ?? "").trim();
        pdvDestinazioni.add(dest || CJ_NO_DESTINATION_FILTER_VALUE);
      }
    }
    if (addetti.size === 0 && journey.addetto) {
      addetti.add(journey.addetto);
    }

    return matchesCjFilters({
      customerType: journey.customerType,
      pdvs: Array.from(pdvs),
      pdvOrigini: Array.from(pdvOrigini),
      pdvDestinazioni: Array.from(pdvDestinazioni),
      ragioneSociale,
      addetti: Array.from(addetti),
      states: Array.from(states),
      searchHay: Array.from(searchParts).join(" "),
    }, filters);
  });
}

/**
 * Aggregazione per negozio basata sull'attribuzione selezionata (origine o
 * destinazione effettiva): SIM e clienti seguono gli item venduti, il gettone
 * base resta sul negozio della SIM trigger e ogni extra segue la coppia.
 * Una journey con vendite in più negozi compare nei gruppi interessati,
 * mentre i totali globali restano deduplicati per journey.
 */
export function aggregateGettoneByPdv(
  journeys: CjGettoneJourney[],
  saturationPct: number,
  addProducts: number = CJ_MAX_PISTE,
  allowedPdvs: ReadonlySet<string> | null = null,
): CjGettoneGroup[] {
  const s = clampSaturation(saturationPct) / 100;
  const maxBasePerOpening = gettoneForPiste(CJ_MAX_PISTE);
  const extraBreakdownKeys = [
    "extraCoppie", "extraStimato", "extraMaturato",
    "extraEsplicito", "extraPresunto", "extraConfermato",
  ] as const;
  const map = new Map<string, {
    label: string;
    simAttivate: number;
    activeJourneys: Set<string>;
    openingJourneys: Set<string>;
    productJourneys: Set<string>;
    incremento: number;
    breakdown: CjGettoneBreakdown;
  }>();
  const add = (target: CjGettoneBreakdown, key: keyof CjGettoneBreakdown, value: number) => {
    target[key] += value;
  };
  for (const journey of journeys) {
    const allocations = journey.pdvAllocations?.length
      ? journey.pdvAllocations
      : [{
          pdv: journey.pdv, simAttive: journey.simAttive, openedHere: true,
          extraCoppie: journey.extraCoppie, extraStimato: journey.extraStimato,
          extraMaturato: journey.extraMaturato, extraEsplicito: journey.extraEsplicito,
          extraPresunto: journey.extraPresunto, extraConfermato: journey.extraConfermato,
        }];
    for (const allocation of allocations) {
      if (!allocation.openedHere && allocation.simAttive <= 0 && allocation.extraCoppie <= 0) continue;
      const key = allocation.pdv.trim() || "—";
      if (allowedPdvs && !allowedPdvs.has(key)) continue;
      let group = map.get(key);
      if (!group) {
        group = {
          label: allocation.pdv.trim() === CJ_NO_DESTINATION_FILTER_VALUE
            ? "Senza destinazione"
            : allocation.pdv.trim() || "Senza negozio",
          simAttivate: 0,
          activeJourneys: new Set(),
          openingJourneys: new Set(),
          productJourneys: new Set(),
          incremento: 0,
          breakdown: {
            gettoneBase: 0, gettoneBaseMaturato: 0, gettoneBaseEsplicito: 0,
            gettoneBasePresunto: 0, gettoneBaseConfermato: 0, extraCoppie: 0,
            extraStimato: 0, extraMaturato: 0, extraEsplicito: 0,
            extraPresunto: 0, extraConfermato: 0,
          },
        };
        map.set(key, group);
      }
      if (allocation.simAttive > 0) {
        group.simAttivate += allocation.simAttive;
        group.activeJourneys.add(journey.journeyId);
      }
      if (allocation.openedHere && !group.openingJourneys.has(journey.journeyId)) {
        group.openingJourneys.add(journey.journeyId);
        if (journey.pisteAttive >= 1) group.productJourneys.add(journey.journeyId);
        group.incremento += gettoneIncremento(
          journey.pisteAttive, journey.gettoneBase ?? journey.fatturato, addProducts,
        );
        add(group.breakdown, "gettoneBase", journey.gettoneBase);
        add(group.breakdown, "gettoneBaseMaturato", journey.gettoneBaseMaturato);
        add(group.breakdown, "gettoneBaseEsplicito", journey.gettoneBaseEsplicito);
        add(group.breakdown, "gettoneBasePresunto", journey.gettoneBasePresunto);
        add(group.breakdown, "gettoneBaseConfermato", journey.gettoneBaseConfermato);
      }
      for (const field of extraBreakdownKeys) {
        add(group.breakdown, field, allocation[field]);
      }
    }
  }
  return Array.from(map.entries())
    .map(([key, group]) => {
      const breakdown = group.breakdown;
      const potenzialeBaseTotale = group.openingJourneys.size * maxBasePerOpening;
      const saturazionePotenzialePct = potenzialeBaseTotale > 0
        ? (breakdown.gettoneBase / potenzialeBaseTotale) * 100
        : null;
      return {
        key,
        label: group.label,
        simAttivate: group.simAttivate,
        clienti: group.activeJourneys.size,
        ramiSimAperti: group.openingJourneys.size + breakdown.extraCoppie,
        conProdotti: group.productJourneys.size,
        fatturato: breakdown.gettoneBase + breakdown.extraStimato,
        fatturatoMaturato: breakdown.gettoneBaseMaturato + breakdown.extraMaturato,
        ...breakdown,
        potenziale: group.incremento * s,
        potenzialeBaseTotale,
        saturazionePotenzialePct,
      };
    })
    .sort((a, b) => b.fatturato - a.fatturato || b.clienti - a.clienti || a.label.localeCompare(b.label, "it"));
}

/**
 * Aggregazione per addetto simmetrica a `aggregateGettoneByPdv`: il ramo di
 * apertura (gettone base, potenziale e saturazione base) resta sull'addetto
 * della SIM T0, mentre ogni SIM attiva aggiuntiva e ogni coppia extra (+20 €)
 * viene accreditata all'addetto che l'ha venduta. I totali globali restano
 * deduplicati per journey.
 */
export function aggregateGettoneByAddetto(
  journeys: CjGettoneJourney[],
  saturationPct: number,
  addProducts: number = CJ_MAX_PISTE,
  allowedAddetti: ReadonlySet<string> | null = null,
): CjGettoneGroup[] {
  const s = clampSaturation(saturationPct) / 100;
  const maxBasePerOpening = gettoneForPiste(CJ_MAX_PISTE);
  const extraBreakdownKeys = [
    "extraCoppie", "extraStimato", "extraMaturato",
    "extraEsplicito", "extraPresunto", "extraConfermato",
  ] as const;
  const map = new Map<string, {
    label: string;
    simAttivate: number;
    activeJourneys: Set<string>;
    openingJourneys: Set<string>;
    productJourneys: Set<string>;
    incremento: number;
    breakdown: CjGettoneBreakdown;
  }>();
  const add = (target: CjGettoneBreakdown, key: keyof CjGettoneBreakdown, value: number) => {
    target[key] += value;
  };
  for (const journey of journeys) {
    const allocations = journey.addettoAllocations?.length
      ? journey.addettoAllocations
      : [{
          addetto: journey.addetto, simAttive: journey.simAttive, openedHere: true,
          extraCoppie: journey.extraCoppie, extraStimato: journey.extraStimato,
          extraMaturato: journey.extraMaturato, extraEsplicito: journey.extraEsplicito,
          extraPresunto: journey.extraPresunto, extraConfermato: journey.extraConfermato,
        }];
    for (const allocation of allocations) {
      if (!allocation.openedHere && allocation.simAttive <= 0 && allocation.extraCoppie <= 0) continue;
      const key = allocation.addetto.trim() || "—";
      if (allowedAddetti && !allowedAddetti.has(key)) continue;
      let group = map.get(key);
      if (!group) {
        group = {
          label: allocation.addetto.trim() || "Senza addetto",
          simAttivate: 0,
          activeJourneys: new Set(),
          openingJourneys: new Set(),
          productJourneys: new Set(),
          incremento: 0,
          breakdown: {
            gettoneBase: 0, gettoneBaseMaturato: 0, gettoneBaseEsplicito: 0,
            gettoneBasePresunto: 0, gettoneBaseConfermato: 0, extraCoppie: 0,
            extraStimato: 0, extraMaturato: 0, extraEsplicito: 0,
            extraPresunto: 0, extraConfermato: 0,
          },
        };
        map.set(key, group);
      }
      if (allocation.simAttive > 0) {
        group.simAttivate += allocation.simAttive;
        group.activeJourneys.add(journey.journeyId);
      }
      if (allocation.openedHere && !group.openingJourneys.has(journey.journeyId)) {
        group.openingJourneys.add(journey.journeyId);
        if (journey.pisteAttive >= 1) group.productJourneys.add(journey.journeyId);
        group.incremento += gettoneIncremento(
          journey.pisteAttive, journey.gettoneBase ?? journey.fatturato, addProducts,
        );
        add(group.breakdown, "gettoneBase", journey.gettoneBase);
        add(group.breakdown, "gettoneBaseMaturato", journey.gettoneBaseMaturato);
        add(group.breakdown, "gettoneBaseEsplicito", journey.gettoneBaseEsplicito);
        add(group.breakdown, "gettoneBasePresunto", journey.gettoneBasePresunto);
        add(group.breakdown, "gettoneBaseConfermato", journey.gettoneBaseConfermato);
      }
      for (const field of extraBreakdownKeys) {
        add(group.breakdown, field, allocation[field]);
      }
    }
  }
  return Array.from(map.entries())
    .map(([key, group]) => {
      const breakdown = group.breakdown;
      const potenzialeBaseTotale = group.openingJourneys.size * maxBasePerOpening;
      const saturazionePotenzialePct = potenzialeBaseTotale > 0
        ? (breakdown.gettoneBase / potenzialeBaseTotale) * 100
        : null;
      return {
        key,
        label: group.label,
        simAttivate: group.simAttivate,
        clienti: group.activeJourneys.size,
        ramiSimAperti: group.openingJourneys.size + breakdown.extraCoppie,
        conProdotti: group.productJourneys.size,
        fatturato: breakdown.gettoneBase + breakdown.extraStimato,
        fatturatoMaturato: breakdown.gettoneBaseMaturato + breakdown.extraMaturato,
        ...breakdown,
        potenziale: group.incremento * s,
        potenzialeBaseTotale,
        saturazionePotenzialePct,
      };
    })
    .sort((a, b) => b.fatturato - a.fatturato || b.clienti - a.clienti || a.label.localeCompare(b.label, "it"));
}

/**
 * Classifica degli addetti che contribuiscono a ciascun negozio, coerente con
 * `aggregateGettoneByPdv` e `aggregateGettoneByAddetto`: per ogni coppia
 * (negozio, addetto) aggrega apertura base + SIM attive + eventuali coppie
 * extra vendute da quell'addetto in quel negozio, così i totali degli addetti
 * riconciliano esattamente con la riga del negozio.
 */
export function aggregateGettoneAddettiByPdv(
  journeys: CjGettoneJourney[],
  saturationPct: number,
  addProducts: number = CJ_MAX_PISTE,
  opts?: { allowedPdvs?: ReadonlySet<string> | null; allowedAddetti?: ReadonlySet<string> | null },
): Map<string, CjGettoneGroup[]> {
  const s = clampSaturation(saturationPct) / 100;
  const maxBasePerOpening = gettoneForPiste(CJ_MAX_PISTE);
  const allowedPdvs = opts?.allowedPdvs ?? null;
  const allowedAddetti = opts?.allowedAddetti ?? null;
  const extraBreakdownKeys = [
    "extraCoppie", "extraStimato", "extraMaturato",
    "extraEsplicito", "extraPresunto", "extraConfermato",
  ] as const;
  type Bucket = {
    label: string;
    simAttivate: number;
    activeJourneys: Set<string>;
    openingJourneys: Set<string>;
    productJourneys: Set<string>;
    incremento: number;
    breakdown: CjGettoneBreakdown;
  };
  const byPdv = new Map<string, Map<string, Bucket>>();
  const add = (target: CjGettoneBreakdown, key: keyof CjGettoneBreakdown, value: number) => {
    target[key] += value;
  };

  for (const journey of journeys) {
    const allocations: CjGettonePdvAddettoAllocation[] = journey.pdvAddettoAllocations?.length
      ? journey.pdvAddettoAllocations
      : journey.pdvAllocations?.length
        ? journey.pdvAllocations.map((a) => ({ ...a, addetto: journey.addetto }))
        : [{
            pdv: journey.pdv, addetto: journey.addetto, simAttive: journey.simAttive, openedHere: true,
            extraCoppie: journey.extraCoppie, extraStimato: journey.extraStimato,
            extraMaturato: journey.extraMaturato, extraEsplicito: journey.extraEsplicito,
            extraPresunto: journey.extraPresunto, extraConfermato: journey.extraConfermato,
          }];
    for (const allocation of allocations) {
      if (!allocation.openedHere && allocation.simAttive <= 0 && allocation.extraCoppie <= 0) continue;
      const pdvKey = allocation.pdv.trim() || "—";
      if (allowedPdvs && !allowedPdvs.has(pdvKey)) continue;
      const addettoKey = allocation.addetto.trim() || "—";
      if (allowedAddetti && !allowedAddetti.has(addettoKey)) continue;
      const addettoLabel = allocation.addetto.trim() || "Senza addetto";
      let addettoMap = byPdv.get(pdvKey);
      if (!addettoMap) {
        addettoMap = new Map();
        byPdv.set(pdvKey, addettoMap);
      }
      let bucket = addettoMap.get(addettoKey);
      if (!bucket) {
        bucket = {
          label: addettoLabel,
          simAttivate: 0,
          activeJourneys: new Set(),
          openingJourneys: new Set(),
          productJourneys: new Set(),
          incremento: 0,
          breakdown: {
            gettoneBase: 0, gettoneBaseMaturato: 0, gettoneBaseEsplicito: 0,
            gettoneBasePresunto: 0, gettoneBaseConfermato: 0, extraCoppie: 0,
            extraStimato: 0, extraMaturato: 0, extraEsplicito: 0,
            extraPresunto: 0, extraConfermato: 0,
          },
        };
        addettoMap.set(addettoKey, bucket);
      }
      if (allocation.simAttive > 0) {
        bucket.simAttivate += allocation.simAttive;
        bucket.activeJourneys.add(journey.journeyId);
      }
      if (allocation.openedHere && !bucket.openingJourneys.has(journey.journeyId)) {
        bucket.openingJourneys.add(journey.journeyId);
        if (journey.pisteAttive >= 1) bucket.productJourneys.add(journey.journeyId);
        bucket.incremento += gettoneIncremento(
          journey.pisteAttive, journey.gettoneBase ?? journey.fatturato, addProducts,
        );
        add(bucket.breakdown, "gettoneBase", journey.gettoneBase);
        add(bucket.breakdown, "gettoneBaseMaturato", journey.gettoneBaseMaturato);
        add(bucket.breakdown, "gettoneBaseEsplicito", journey.gettoneBaseEsplicito);
        add(bucket.breakdown, "gettoneBasePresunto", journey.gettoneBasePresunto);
        add(bucket.breakdown, "gettoneBaseConfermato", journey.gettoneBaseConfermato);
      }
      for (const field of extraBreakdownKeys) {
        add(bucket.breakdown, field, allocation[field]);
      }
    }
  }

  const out = new Map<string, CjGettoneGroup[]>();
  for (const [pdvKey, addettoMap] of Array.from(byPdv.entries())) {
    const list: CjGettoneGroup[] = Array.from(addettoMap.entries()).map(([key, bucket]) => {
      const breakdown = bucket.breakdown;
      const potenzialeBaseTotale = bucket.openingJourneys.size * maxBasePerOpening;
      const saturazionePotenzialePct = potenzialeBaseTotale > 0
        ? (breakdown.gettoneBase / potenzialeBaseTotale) * 100
        : null;
      return {
        key,
        label: bucket.label,
        simAttivate: bucket.simAttivate,
        clienti: bucket.activeJourneys.size,
        ramiSimAperti: bucket.openingJourneys.size + breakdown.extraCoppie,
        conProdotti: bucket.productJourneys.size,
        fatturato: breakdown.gettoneBase + breakdown.extraStimato,
        fatturatoMaturato: breakdown.gettoneBaseMaturato + breakdown.extraMaturato,
        ...breakdown,
        potenziale: bucket.incremento * s,
        potenzialeBaseTotale,
        saturazionePotenzialePct,
      };
    });
    out.set(pdvKey, sortGettoneGroups(list, "saturazionePotenzialePct", "desc"));
  }
  return out;
}

/**
 * Totali aggregati dell'analisi gettoni per lo scenario simulato: il
 * `potenziale` è l'incremento di gettone se ogni cliente guadagnasse
 * `addProducts` piste in più (cap a CJ_MAX_PISTE), scalato per la percentuale
 * di clienti `saturationPct`. Default `addProducts = CJ_MAX_PISTE` =
 * saturazione completa (comportamento storico).
 */
export function gettoneTotals(
  journeys: CjGettoneJourney[],
  saturationPct: number,
  addProducts: number = CJ_MAX_PISTE,
): CjGettoneTotals {
  const s = clampSaturation(saturationPct) / 100;
  let simAttivate = 0, clienti = 0, conProdotti = 0, fatturato = 0, fatturatoMaturato = 0, incremento = 0, pisteAttive = 0;
  for (const j of journeys) {
    simAttivate += j.simAttive;
    clienti += 1;
    if (j.pisteAttive >= 1) conProdotti += 1;
    fatturato += j.fatturato;
    fatturatoMaturato += j.fatturatoMaturato;
    incremento += gettoneIncremento(j.pisteAttive, j.gettoneBase ?? j.fatturato, addProducts);
    pisteAttive += j.pisteAttive;
  }
  const breakdown = sumCjGettoneBreakdown(journeys);
  const potenzialeBaseTotale = clienti * gettoneForPiste(CJ_MAX_PISTE);
  return { simAttivate, clienti, ramiSimAperti: clienti + breakdown.extraCoppie,
    conProdotti, fatturato, fatturatoMaturato, potenziale: incremento * s,
    potenzialeBaseTotale, pisteAttive,
    ...breakdown };
}

export type CjGettoneSortKey =
  | "label"
  | "simAttivate"
  | "clienti"
  | "conProdotti"
  | "fatturato"
  | "fatturatoMaturato"
  | "potenziale"
  | "saturazionePotenzialePct";

export type CjGettoneSortDir = "asc" | "desc";

/**
 * Ordina i gruppi dell'analisi gettoni per una colonna scelta (crescente o
 * decrescente) con tie-break deterministici (fatturato↓, clienti↓, label it).
 * Per `saturazionePotenzialePct`, i gruppi senza aperture base (`null`) restano
 * sempre in fondo indipendentemente dalla direzione.
 */
export function sortGettoneGroups(
  groups: readonly CjGettoneGroup[],
  key: CjGettoneSortKey,
  dir: CjGettoneSortDir,
): CjGettoneGroup[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...groups].sort((a, b) => {
    let cmp = 0;
    if (key === "label") {
      cmp = a.label.localeCompare(b.label, "it", { sensitivity: "base" }) * sign;
    } else if (key === "saturazionePotenzialePct") {
      const av = a.saturazionePotenzialePct;
      const bv = b.saturazionePotenzialePct;
      if (av == null && bv == null) cmp = 0;
      else if (av == null) return 1;
      else if (bv == null) return -1;
      else cmp = (av - bv) * sign;
    } else {
      cmp = (a[key] - b[key]) * sign;
    }
    if (cmp !== 0) return cmp;
    return b.fatturato - a.fatturato || b.clienti - a.clienti || a.label.localeCompare(b.label, "it");
  });
}

export type CjSaturationQuadrant =
  | "top_performer"
  | "alta_efficienza"
  | "grande_opportunita"
  | "da_sviluppare";

export const CJ_SATURATION_QUADRANT_META: Record<CjSaturationQuadrant, {
  label: string;
  description: string;
}> = {
  top_performer: {
    label: "Top performer",
    description: "Alto potenziale e saturazione sopra la media",
  },
  alta_efficienza: {
    label: "Alta efficienza",
    description: "Volume più contenuto ma alta saturazione del potenziale",
  },
  grande_opportunita: {
    label: "Grande opportunità",
    description: "Alto potenziale ancora da saturare",
  },
  da_sviluppare: {
    label: "Da sviluppare",
    description: "Potenziale e saturazione sotto la media di coorte",
  },
};

export interface CjSaturationQuadrantPoint {
  group: CjGettoneGroup;
  potenzialeBaseTotale: number;
  saturazionePct: number;
  quadrant: CjSaturationQuadrant;
}

export interface CjSaturationQuadrantAnalysis {
  points: CjSaturationQuadrantPoint[];
  excludedWithoutBase: CjGettoneGroup[];
  avgPotenzialeBase: number;
  avgSaturazionePct: number;
  weightedSaturazionePct: number | null;
  counts: Record<CjSaturationQuadrant, number>;
}

/**
 * Classifica i gruppi dell'analisi gettoni nei quattro quadranti
 * volume/potenziale vs % saturazione rispetto alle medie della coorte.
 * I gruppi senza aperture base (`potenzialeBaseTotale <= 0`) sono separati in
 * `excludedWithoutBase` per non falsare le medie né collocare punti fittizi.
 */
export function classifySaturationQuadrants(
  groups: readonly CjGettoneGroup[],
): CjSaturationQuadrantAnalysis {
  const eligible: CjGettoneGroup[] = [];
  const excludedWithoutBase: CjGettoneGroup[] = [];
  for (const g of groups) {
    if (g.potenzialeBaseTotale > 0 && g.saturazionePotenzialePct != null) {
      eligible.push(g);
    } else {
      excludedWithoutBase.push(g);
    }
  }
  const counts: Record<CjSaturationQuadrant, number> = {
    top_performer: 0,
    alta_efficienza: 0,
    grande_opportunita: 0,
    da_sviluppare: 0,
  };
  if (eligible.length === 0) {
    return {
      points: [],
      excludedWithoutBase,
      avgPotenzialeBase: 0,
      avgSaturazionePct: 0,
      weightedSaturazionePct: null,
      counts,
    };
  }
  let sumPot = 0;
  let sumSat = 0;
  let sumBase = 0;
  for (const g of eligible) {
    sumPot += g.potenzialeBaseTotale;
    sumSat += g.saturazionePotenzialePct!;
    sumBase += g.gettoneBase;
  }
  const avgPotenzialeBase = sumPot / eligible.length;
  const avgSaturazionePct = sumSat / eligible.length;
  const weightedSaturazionePct = sumPot > 0 ? (sumBase / sumPot) * 100 : null;
  const points: CjSaturationQuadrantPoint[] = eligible.map((group) => {
    const highPot = group.potenzialeBaseTotale >= avgPotenzialeBase;
    const highSat = group.saturazionePotenzialePct! >= avgSaturazionePct;
    const quadrant: CjSaturationQuadrant = highPot && highSat
      ? "top_performer"
      : !highPot && highSat
        ? "alta_efficienza"
        : highPot && !highSat
          ? "grande_opportunita"
          : "da_sviluppare";
    counts[quadrant] += 1;
    return {
      group,
      potenzialeBaseTotale: group.potenzialeBaseTotale,
      saturazionePct: group.saturazionePotenzialePct!,
      quadrant,
    };
  });
  return {
    points,
    excludedWithoutBase,
    avgPotenzialeBase,
    avgSaturazionePct,
    weightedSaturazionePct,
    counts,
  };
}

export function sumCjGettoneBreakdown(journeys: CjGettoneJourney[]): CjGettoneBreakdown {
  const result: CjGettoneBreakdown = {
    gettoneBase: 0, gettoneBaseMaturato: 0, gettoneBaseEsplicito: 0, gettoneBasePresunto: 0, gettoneBaseConfermato: 0,
    extraCoppie: 0, extraStimato: 0, extraMaturato: 0, extraEsplicito: 0, extraPresunto: 0, extraConfermato: 0,
  };
  for (const j of journeys) for (const key of Object.keys(result) as (keyof CjGettoneBreakdown)[]) result[key] += j[key] ?? 0;
  return result;
}

export function cjJourneyReportRows(journey: CustomerJourney, items: CustomerJourneyItem[]): CjReportRow[] {
  const iso = (value: string | Date | null) => value ? new Date(value).toISOString() : null;
  return items.map(it => ({
    ...it, itemId: it.id, journeyId: journey.id, customerKey: journey.customerKey,
    customerType: journey.customerType, cliente: journey.nominativo ?? journey.customerKey,
    ragioneSociale: journey.ragioneSociale ?? null,
    triggerBisuiteId: journey.triggerBisuiteId,
    pdv: (it.pdvOrigine ?? "").trim(), addetto: it.addetto ?? "",
    pdvOrigine: (it.pdvOrigine ?? "").trim() || null,
    pdvDestinazioneEffettiva: (it as CustomerJourneyItem & { pdvDestinazioneEffettiva?: string | null }).pdvDestinazioneEffettiva?.trim() || null,
    pdvDestinazione: (it.pdvDestinazione ?? "").trim() || null,
    state: it.state as CjItemState, economicState: it.economicState as CjEconomicState | null,
    drmsOutcomeState: it.drmsOutcomeState as CjEconomicState | null,
    driver: it.driver as CjDriver, valore: Number(it.importo) || 0,
    openedAt: iso(journey.openedAt), insertedAt: iso(it.dataInserimento),
    eventDate: iso(it.dataAttivazione ?? it.dataInserimento),
  }));
}

/**
 * Percentuali clienti CON vs SENZA prodotti aggiuntivi (almeno 1 pista
 * cross-sell attiva oltre la SIM). `clienti` = totale cohort. Con cohort vuota
 * ritorna 0/0. Le due percentuali sommano sempre a 100 (salvo cohort vuota).
 */
export function crossSellPercentuali(
  clienti: number,
  conProdotti: number,
): { conPct: number; senzaPct: number } {
  if (!clienti || clienti <= 0) return { conPct: 0, senzaPct: 0 };
  const con = Math.max(0, Math.min(clienti, conProdotti));
  const conPct = (con / clienti) * 100;
  return { conPct, senzaPct: 100 - conPct };
}

/**
 * Percentuale di saturazione cross-sell di una singola journey (SIM che ha
 * attivato la CJ): quante delle `CJ_MAX_PISTE` piste cross-sell sono attive,
 * 0..100, con clamp.
 */
export function simSaturationPct(pisteAttive: number): number {
  const p = Math.max(0, Math.min(CJ_MAX_PISTE, pisteAttive));
  return (p / CJ_MAX_PISTE) * 100;
}

// Riga di dettaglio dell'analisi gettoni: una per cliente/SIM che ha attivato
// la CJ, con la sua percentuale di saturazione cross-sell.
export interface CjGettoneDetailRow extends CjGettoneBreakdown {
  journeyId: string;
  cliente: string;
  // N. SIM mobile attive del cliente.
  simAttive: number;
  // N. piste cross-sell attive (0..CJ_MAX_PISTE).
  pisteAttive: number;
  // % saturazione cross-sell della singola SIM/cliente (0..100).
  saturazionePct: number;
  // Fatturato stimato (€).
  fatturato: number;
  // Fatturato maturato (€), confermato da DRMS "pagato".
  fatturatoMaturato: number;
}

/**
 * Raggruppa le journey per chiave (`keyFn`, es. PDV o addetto) e ritorna, per
 * ogni chiave, l'elenco di dettaglio dei clienti/SIM con la loro % saturazione
 * cross-sell. Ogni elenco è ordinato per saturazione↓ poi nominativo (it).
 */
export function gettoneDetailByKey(
  journeys: CjGettoneJourney[],
  keyFn: (j: CjGettoneJourney) => string,
): Map<string, CjGettoneDetailRow[]> {
  const map = new Map<string, CjGettoneDetailRow[]>();
  for (const j of journeys) {
    const key = keyFn(j);
    let list = map.get(key);
    if (!list) { list = []; map.set(key, list); }
    list.push({
      journeyId: j.journeyId,
      cliente: j.cliente,
      simAttive: j.simAttive,
      pisteAttive: j.pisteAttive,
      saturazionePct: simSaturationPct(j.pisteAttive),
      fatturato: j.fatturato,
      fatturatoMaturato: j.fatturatoMaturato,
      ...sumCjGettoneBreakdown([j]),
    });
  }
  for (const list of Array.from(map.values())) {
    list.sort((a: CjGettoneDetailRow, b: CjGettoneDetailRow) => b.saturazionePct - a.saturazionePct || a.cliente.localeCompare(b.cliente, "it"));
  }
  return map;
}

/**
 * Dettaglio per negozio coerente con aggregateGettoneByPdv: una stessa journey
 * può comparire in negozi diversi nell'attribuzione selezionata, ma base/piste
 * restano solo sull'apertura e ogni extra appare dove è stata venduta la coppia.
 */
export function gettoneDetailByPdv(journeys: CjGettoneJourney[]): Map<string, CjGettoneDetailRow[]> {
  const map = new Map<string, CjGettoneDetailRow[]>();
  for (const journey of journeys) {
    const allocations = journey.pdvAllocations?.length
      ? journey.pdvAllocations
      : [{
          pdv: journey.pdv, simAttive: journey.simAttive, openedHere: true,
          extraCoppie: journey.extraCoppie, extraStimato: journey.extraStimato,
          extraMaturato: journey.extraMaturato, extraEsplicito: journey.extraEsplicito,
          extraPresunto: journey.extraPresunto, extraConfermato: journey.extraConfermato,
        }];
    for (const allocation of allocations) {
      if (!allocation.openedHere && allocation.simAttive <= 0 && allocation.extraCoppie <= 0) continue;
      const key = allocation.pdv.trim() || "—";
      const list = map.get(key) ?? [];
      const breakdown: CjGettoneBreakdown = {
        gettoneBase: allocation.openedHere ? journey.gettoneBase : 0,
        gettoneBaseMaturato: allocation.openedHere ? journey.gettoneBaseMaturato : 0,
        gettoneBaseEsplicito: allocation.openedHere ? journey.gettoneBaseEsplicito : 0,
        gettoneBasePresunto: allocation.openedHere ? journey.gettoneBasePresunto : 0,
        gettoneBaseConfermato: allocation.openedHere ? journey.gettoneBaseConfermato : 0,
        extraCoppie: allocation.extraCoppie,
        extraStimato: allocation.extraStimato,
        extraMaturato: allocation.extraMaturato,
        extraEsplicito: allocation.extraEsplicito,
        extraPresunto: allocation.extraPresunto,
        extraConfermato: allocation.extraConfermato,
      };
      list.push({
        journeyId: journey.journeyId,
        cliente: journey.cliente,
        simAttive: allocation.simAttive,
        pisteAttive: allocation.openedHere ? journey.pisteAttive : 0,
        saturazionePct: allocation.openedHere ? simSaturationPct(journey.pisteAttive) : 0,
        fatturato: breakdown.gettoneBase + breakdown.extraStimato,
        fatturatoMaturato: breakdown.gettoneBaseMaturato + breakdown.extraMaturato,
        ...breakdown,
      });
      map.set(key, list);
    }
  }
  for (const list of Array.from(map.values())) {
    list.sort((a, b) => b.saturazionePct - a.saturazionePct || a.cliente.localeCompare(b.cliente, "it"));
  }
  return map;
}

/**
 * Dettaglio per addetto coerente con `aggregateGettoneByAddetto`: una stessa
 * journey può comparire sotto addetti diversi se una seconda SIM o una coppia
 * extra (+20 €) è stata venduta da un altro addetto; base/piste restano solo
 * sull'addetto di apertura e ogni extra appare sotto chi ha venduto la coppia.
 */
export function gettoneDetailByAddetto(journeys: CjGettoneJourney[]): Map<string, CjGettoneDetailRow[]> {
  const map = new Map<string, CjGettoneDetailRow[]>();
  for (const journey of journeys) {
    const allocations = journey.addettoAllocations?.length
      ? journey.addettoAllocations
      : [{
          addetto: journey.addetto, simAttive: journey.simAttive, openedHere: true,
          extraCoppie: journey.extraCoppie, extraStimato: journey.extraStimato,
          extraMaturato: journey.extraMaturato, extraEsplicito: journey.extraEsplicito,
          extraPresunto: journey.extraPresunto, extraConfermato: journey.extraConfermato,
        }];
    for (const allocation of allocations) {
      if (!allocation.openedHere && allocation.simAttive <= 0 && allocation.extraCoppie <= 0) continue;
      const key = allocation.addetto.trim() || "—";
      const list = map.get(key) ?? [];
      const breakdown: CjGettoneBreakdown = {
        gettoneBase: allocation.openedHere ? journey.gettoneBase : 0,
        gettoneBaseMaturato: allocation.openedHere ? journey.gettoneBaseMaturato : 0,
        gettoneBaseEsplicito: allocation.openedHere ? journey.gettoneBaseEsplicito : 0,
        gettoneBasePresunto: allocation.openedHere ? journey.gettoneBasePresunto : 0,
        gettoneBaseConfermato: allocation.openedHere ? journey.gettoneBaseConfermato : 0,
        extraCoppie: allocation.extraCoppie,
        extraStimato: allocation.extraStimato,
        extraMaturato: allocation.extraMaturato,
        extraEsplicito: allocation.extraEsplicito,
        extraPresunto: allocation.extraPresunto,
        extraConfermato: allocation.extraConfermato,
      };
      list.push({
        journeyId: journey.journeyId,
        cliente: journey.cliente,
        simAttive: allocation.simAttive,
        pisteAttive: allocation.openedHere ? journey.pisteAttive : 0,
        saturazionePct: allocation.openedHere ? simSaturationPct(journey.pisteAttive) : 0,
        fatturato: breakdown.gettoneBase + breakdown.extraStimato,
        fatturatoMaturato: breakdown.gettoneBaseMaturato + breakdown.extraMaturato,
        ...breakdown,
      });
      map.set(key, list);
    }
  }
  for (const list of Array.from(map.values())) {
    list.sort((a, b) => b.saturazionePct - a.saturazionePct || a.cliente.localeCompare(b.cliente, "it"));
  }
  return map;
}

/**
 * Riepilogo per-driver (attivato sì/no + conteggio item) per un insieme di
 * item di una journey. L'energia distingue gas/luce a livello di item ma per
 * il riepilogo conta come singolo driver. L'ordine segue `CJ_DRIVER_ORDER`.
 */
export function summarizeDrivers(
  items: CjSummaryItem[],
  t0Month: number | null = null,
): CjDriverSummary[] {
  const phones = cjPhoneEligibility(items, t0Month);
  return CJ_DRIVER_ORDER.map((driver) => {
    const driverItems = items.filter((it) => it.driver === driver && cjSummaryItemInScope(it, t0Month)
      && (driver !== "telefono" || phones.get(cjPhoneKey(it))?.kind === "iniziale"));
    const activated = driverItems.some((it) => isCjItemActive(it));
    return { driver, activated, count: driverItems.length };
  });
}

type CjSummaryItem = CjPhoneItem & {
  driver: CjDriver; eventDate?: string | null;
  categoria?: string | null; tipologia?: string | null; descrizione?: string | null;
};
function cjSummaryItemInScope(it: CjSummaryItem, t0Month: number | null): boolean {
  return (it.driver !== "mobile" || isCjMobileEligible(it)) && pisteInWindow(it.eventDate ?? null, t0Month);
}

/**
 * Classifica la fase di attivazione di un driver a partire dai suoi item.
 * Considera solo gli item in stato attivo. Per ciascuno:
 * - se `myAddetti` è valorizzato (operatore) e l'addetto dell'item NON è fra i
 *   miei ⇒ candidato `altrui`;
 * - altrimenti se il contratto è nel periodo della journey (mese >= T0, stessa
 *   regola del gettone `pisteInWindow`, fino a T5 incluso) ⇒ candidato `periodo`;
 * - altrimenti (fuori T0–T5) ⇒ candidato `precedente` (nome storico della fase).
 * Precedenza per il singolo driver (una sola pastiglia): periodo > altrui >
 * precedente — se ho attivato io qualcosa nel periodo vince il verde.
 * `myAddetti == null` (admin/super_admin) ⇒ nessun concetto di "altrui".
 * Ritorna null se nessun item è attivo.
 */
export function classifyDriverPhase(
  items: (CjStatePair & { eventDate: string | null; addetto: string | null })[],
  opts: { t0Month: number | null; myAddetti: string[] | null },
): CjDriverPhase | null {
  const active = items.filter((it) => isCjItemActive(it));
  if (active.length === 0) return null;
  const mine =
    opts.myAddetti == null
      ? null
      : new Set(opts.myAddetti.map((a) => a.toLowerCase().trim()).filter(Boolean));
  let hasPeriodo = false;
  let hasAltrui = false;
  let hasPrecedente = false;
  for (const it of active) {
    const isMine = mine == null ? true : mine.has((it.addetto ?? "").toLowerCase().trim());
    if (!isMine) {
      hasAltrui = true;
      continue;
    }
    if (pisteInWindow(it.eventDate, opts.t0Month)) hasPeriodo = true;
    else hasPrecedente = true;
  }
  if (hasPeriodo) return "periodo";
  if (hasAltrui) return "altrui";
  return "precedente";
}

/**
 * Come `summarizeDrivers` ma arricchisce ogni driver attivato con la `phase`
 * (vedi `classifyDriverPhase`). Usato dalla lista schede clienti per colorare le
 * pastiglie driver per fase di attivazione.
 */
export function summarizeDriversWithPhase(
  items: (CjSummaryItem & { eventDate: string | null; addetto: string | null })[],
  opts: { t0Month: number | null; myAddetti: string[] | null },
): CjDriverSummary[] {
  const phones = cjPhoneEligibility(items, opts.t0Month);
  return CJ_DRIVER_ORDER.map((driver) => {
    const driverItems = items.filter((it) => it.driver === driver && cjSummaryItemInScope(it, opts.t0Month)
      && (driver !== "telefono" || phones.get(cjPhoneKey(it))?.kind === "iniziale"));
    const activated = driverItems.some((it) => isCjItemActive(it));
    const phase = activated ? classifyDriverPhase(driverItems, opts) : null;
    return { driver, activated, count: driverItems.length, phase };
  });
}

export const MOBILE_CATEGORIES = new Set([
  "UNTIED", "TIED CF", "TIED IVA", "ALTRE GA", "ADD-ON GA", "VERY MOBILE",
]);
const FISSO_CATEGORIES = new Set([
  "ADSL/FIBRA/FWA CF", "ADSL/FIBRA/FWA IVA", "FISSO VOCE", "ADD-ON FISSI",
]);
const ENERGIA_CATEGORIES = new Set(["ENERGIA W3", "ACEA ENERGIA"]);
const ASSICURAZIONI_CATEGORIES = new Set([
  "ASSICURAZIONI", "ASSICURAZIONI BUSINESS PRO", "WINDTRE SECURITY PRO GA",
]);
const PROTETTI_CATEGORIES = new Set(["ALLARMI"]);
const TELEFONO_CATEGORIES = new Set(["TELEFONIA"]);

function normCat(categoria: string | null | undefined): string {
  return (categoria || "").toUpperCase().trim();
}

/** Restituisce il driver CJ per una categoria, o null se non è un driver. */
export function driverFromCategory(categoria: string | null | undefined): CjDriver | null {
  const k = normCat(categoria);
  if (MOBILE_CATEGORIES.has(k)) return "mobile";
  if (FISSO_CATEGORIES.has(k)) return "fisso";
  if (ENERGIA_CATEGORIES.has(k)) return "energia";
  if (ASSICURAZIONI_CATEGORIES.has(k)) return "assicurazioni";
  if (PROTETTI_CATEGORIES.has(k)) return "protetti";
  if (TELEFONO_CATEGORIES.has(k)) return "telefono";
  return null;
}

/**
 * true se la categoria è una **nuova attivazione di pista mobile** che fa
 * scattare la customer journey. Esclude per costruzione CB/MIA/rivincoli.
 */
export function isMobileActivationCategory(categoria: string | null | undefined): boolean {
  return MOBILE_CATEGORIES.has(normCat(categoria));
}

// Classificazione esclusivamente CJ, indipendente dalle piste/punteggi Gara.
// DATI/DATA devono indicare un'offerta dati, non i giga inclusi in una voce.
export function isCjMobileEligible(article: {
  driver?: string; categoria?: string | null; tipologia?: string | null; descrizione?: string | null;
}): boolean {
  if (article.driver != null && article.driver !== "mobile") return false;
  if (article.driver !== "mobile" && !isMobileActivationCategory(article.categoria)) return false;
  const tipo = normCat(article.tipologia).replace(/[_-]+/g, " ");
  const desc = normCat(article.descrizione).replace(/[_-]+/g, " ");
  if (/\b(?:TOURIST|TURISTICHE|TURISTICA|TURISTICO)\b/.test(`${tipo} ${desc}`)) return false;
  if (tipo === "ALTRE GA NON TURISTICHE") return false;
  if (/\bSIM\s+(?:PER\s+)?ALLARM[EI]\b|\bALLARM[EI]\s+SIM\b/.test(`${tipo} ${desc}`)) return false;
  if (/\bDATI\b|\bDATA\b/.test(tipo) && !/\bVOCE\b/.test(tipo)) return false;
  if (/\b(?:SIM|RICARICABILE|OFFERTA|PROFESSIONAL|SUPER|CUBE)\s+(?:SOLO\s+)?(?:DATI|DATA)\b|\b(?:DATI|DATA)\s+(?:EASYPAY|IVA|ONLY)\b/.test(desc)) return false;
  return true;
}

export function cjT0Month(openedAt: string | null, items: (CjStatePair & {
  driver: string; eventDate: string | null;
  categoria?: string | null; tipologia?: string | null; descrizione?: string | null;
})[]): number | null {
  const months = (rows: typeof items) => rows.map(it => monthOfIso(it.eventDate)).filter((m): m is number => m != null);
  const mobile = months(items.filter(it => it.driver === "mobile" && isCjMobileEligible(it) && isCjItemActive(it)));
  const all = months(items);
  return monthOfIso(openedAt) ?? (mobile.length ? Math.min(...mobile) : null) ?? (all.length ? Math.min(...all) : null);
}

/** Sotto-tipo energia dalla tipologia: 'gas' | 'luce' | null. */
export function energiaSubtype(tipologia: string | null | undefined): "gas" | "luce" | null {
  const t = (tipologia || "").toUpperCase();
  if (t.includes("GAS")) return "gas";
  if (t.includes("LUCE")) return "luce";
  return null;
}

/**
 * Estrae i campi codificati nelle stringhe free-text `venditaInfoN` del
 * `dettaglio` BiSuite (es. "CODICE CONTRATTO: 168...", "POD/PDR: 005...",
 * "IMEI/SERIALE DISPOSITIVO ASSOCIATO: 0"). I valori vuoti o "0" sono
 * scartati. Il discriminante POD vs PDR (luce vs gas) lo applica il chiamante
 * in base a `energiaSubtype(tipologia)`.
 */
export function parseVenditaInfo(dettaglio: any): {
  codiceContratto?: string;
  podPdr?: string;
  imei?: string;
  iccid?: string;
} {
  const out: { codiceContratto?: string; podPdr?: string; imei?: string; iccid?: string } = {};
  const iccids = new Set<string>();
  if (!dettaglio || typeof dettaglio !== "object") return out;
  const fields = [
    dettaglio.venditaInfo1, dettaglio.venditaInfo2, dettaglio.venditaInfo3,
    dettaglio.venditaInfo4, dettaglio.venditaInfo5,
  ];
  for (const f of fields) {
    if (typeof f !== "string") continue;
    const idx = f.indexOf(":");
    if (idx < 0) continue;
    const label = f.slice(0, idx).toUpperCase().trim();
    const value = f.slice(idx + 1).trim();
    if (!value || value === "0") continue;
    if (label.includes("ICCID")) {
      const iccid = normalizeCjIccid(value);
      if (iccid) iccids.add(iccid);
      else iccids.add("invalid");
    } else if (label.includes("CODICE CONTRATTO")) out.codiceContratto = value;
    else if (label.includes("POD") || label.includes("PDR")) out.podPdr = value;
    else if (label.includes("IMEI")) out.imei = value;
  }
  if (iccids.size === 1 && !iccids.has("invalid")) out.iccid = [...iccids][0];
  return out;
}

/** ICCID sono identificativi testuali: non accettare numeri già arrotondati. */
export function normalizeCjIccid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim().replace(/[\s-]/g, "");
  return /^\d{18,22}$/.test(s) && !/^0+$/.test(s) ? s : null;
}

export type CjPhoneItem = CjStatePair & {
  id?: string; itemId?: string; driver: string;
  categoria?: string | null; tipologia?: string | null; descrizione?: string | null;
  iccid?: string | null; cjTriggerMobile?: boolean;
  bisuiteSaleId?: string | null; bisuiteArticleId?: number | null;
  bisuiteId?: number | null;
  codiceContratto?: string | null; eventDate?: string | null;
  simContract?: string | null;
  gettoneConfirmed?: boolean;
};
export type CjPhoneKind = "iniziale" | "extra" | "non_smartphone" | "iccid_mancante"
  | "sim_non_abbinata" | "abbinamento_ambiguo" | "stato_non_valido" | "fuori_periodo" | "duplicato";
export const CJ_PHONE_REASONS: Record<CjPhoneKind, string> = {
  iniziale: "Smartphone abbinato alla SIM iniziale: concorre al gettone base.",
  extra: "Coppia successiva nuova SIM–smartphone: gettone aggiuntivo di 20 €, separato dalle cinque piste.",
  non_smartphone: "Articolo non SMARTPHONE nel contenitore TELEFONIA.",
  iccid_mancante: "ICCID mancante, non valido o conflittuale: collegamento non verificabile.",
  sim_non_abbinata: "Nessuna SIM ammissibile con lo stesso ICCID; extra solo per vendite successive.",
  abbinamento_ambiguo: "Più attivazioni distinte con lo stesso ICCID: abbinamento ambiguo.",
  stato_non_valido: "Smartphone o SIM abbinata KO, annullato o stornato.",
  fuori_periodo: "Smartphone o SIM abbinata fuori dalla finestra T0–T5, oppure senza data verificabile.",
  duplicato: "Associazione SIM–smartphone già conteggiata: nessun premio duplicato.",
};
export interface CjPhoneEligibility {
  kind: CjPhoneKind; mobile?: CjPhoneItem; paid: boolean; explicit: boolean; confirmed: boolean;
}
export function cjPhoneKey(it: CjPhoneItem): string {
  return it.id ?? it.itemId ?? `${it.bisuiteSaleId ?? ""}:${it.bisuiteArticleId ?? ""}`;
}
export function selectCjTriggerMobile<T extends CjPhoneItem>(items: T[]): T | undefined {
  const eligible = items.filter(it => it.driver === "mobile" && isCjMobileEligible(it));
  return eligible.filter(it => it.cjTriggerMobile).sort(cjPhoneSort)[0]
    ?? (items.some(it => it.cjTriggerMobile !== undefined) ? undefined : eligible.filter(isCjItemActive).sort(cjPhoneSort)[0]);
}
function cjPhoneSort(a: CjPhoneItem, b: CjPhoneItem): number {
  return (a.eventDate ?? "9999").localeCompare(b.eventDate ?? "9999")
    || (a.bisuiteId ?? Number.MAX_SAFE_INTEGER) - (b.bisuiteId ?? Number.MAX_SAFE_INTEGER)
    || (a.bisuiteSaleId ?? "").localeCompare(b.bisuiteSaleId ?? "")
    || (a.bisuiteArticleId ?? Number.MAX_SAFE_INTEGER) - (b.bisuiteArticleId ?? Number.MAX_SAFE_INTEGER)
    || cjPhoneKey(a).localeCompare(cjPhoneKey(b));
}
/** Unica eleggibilità per schede, sintesi, report e export. Nessuna scrittura. */
export function cjPhoneEligibility(items: CjPhoneItem[], t0Month: number | null, openedAt?: string | null, triggerBisuiteId?: number | null): Map<string, CjPhoneEligibility> {
  const out = new Map<string, CjPhoneEligibility>();
  const trigger = selectCjTriggerMobile(items);
  const used = new Set<string>();
  const mobiles = items.filter(it => it.driver === "mobile" && isCjMobileEligible(it));
  for (const phone of items.filter(it => it.driver === "telefono").sort(cjPhoneSort)) {
    const result: CjPhoneEligibility = { kind: "sim_non_abbinata", paid: false, explicit: false, confirmed: false };
    const iccid = normalizeCjIccid(phone.iccid);
    if ((phone.categoria ?? "").trim().toUpperCase() !== "TELEFONIA"
        || (phone.tipologia ?? "").trim().toUpperCase() !== "SMARTPHONE") result.kind = "non_smartphone";
    else if (!iccid) result.kind = "iccid_mancante";
    else {
      const initial = !!trigger && !!phone.bisuiteSaleId
        && phone.bisuiteSaleId === trigger.bisuiteSaleId && normalizeCjIccid(trigger.iccid) === iccid;
      const reusesTrigger = !initial && trigger && normalizeCjIccid(trigger.iccid) === iccid;
      const matches = mobiles.filter(m => normalizeCjIccid(m.iccid) === iccid
        && !reusesTrigger
        && (initial ? m.bisuiteSaleId === trigger?.bisuiteSaleId
          : !!phone.bisuiteSaleId && m.bisuiteSaleId === phone.bisuiteSaleId));
      // Duplicati dello stesso contratto sono un evento; attivazioni diverse no.
      const events = new Map<string, CjPhoneItem[]>();
      for (const m of matches) {
        const key = `${m.bisuiteSaleId}:${m.codiceContratto || m.simContract || m.bisuiteArticleId || cjPhoneKey(m)}`;
        events.set(key, [...(events.get(key) ?? []), m]);
      }
      if (events.size > 1) result.kind = "abbinamento_ambiguo";
      else if (events.size === 1) {
        const group = [...events.values()][0];
        const mobile = initial ? trigger! : group.sort(cjPhoneSort)[0];
        result.mobile = mobile;
        const triggerDate = trigger?.eventDate ?? openedAt;
        const triggerCms = trigger?.bisuiteId ?? triggerBisuiteId;
        const afterOpening = triggerDate && mobile.eventDate && (
          Date.parse(mobile.eventDate) > Date.parse(triggerDate)
          || (Date.parse(mobile.eventDate) === Date.parse(triggerDate) && triggerCms != null && mobile.bisuiteId != null && mobile.bisuiteId > triggerCms)
        );
        const later = triggerDate && mobile.eventDate && phone.eventDate
          && (!trigger || phone.bisuiteSaleId !== trigger.bisuiteSaleId)
          && afterOpening && Date.parse(phone.eventDate) >= Date.parse(mobile.eventDate);
        if (!isCjItemActive(phone) || group.some(m => !isCjItemActive(m)) || !isCjItemActive(mobile))
          result.kind = "stato_non_valido";
        else if (t0Month == null || !phone.eventDate || !mobile.eventDate
          || monthOfIso(phone.eventDate) == null || monthOfIso(mobile.eventDate) == null
          || !pisteInWindow(phone.eventDate, t0Month) || !pisteInWindow(mobile.eventDate, t0Month))
          result.kind = "fuori_periodo";
        else if (initial || later) {
          const key = iccid; // the same physical SIM cannot be rewarded again via another receipt
          if (used.has(key)) result.kind = "duplicato";
          else {
            used.add(key);
            result.kind = initial ? "iniziale" : "extra";
            const paid = (it: CjPhoneItem) => ["pagato", "riaccreditato"].includes(effectiveEconomicState(it) ?? "");
            const explicit = (it: CjPhoneItem) => ["pagato", "riaccreditato"].includes(it.economicState ?? it.state);
            result.paid = paid(phone) && (initial || group.every(paid));
            result.explicit = explicit(phone) && (initial || group.every(explicit));
            result.confirmed = !!phone.gettoneConfirmed && (initial || group.every(m => m.gettoneConfirmed));
          }
        }
      }
    }
    out.set(cjPhoneKey(phone), result);
  }
  return out;
}

// Prefissi email "generici" (caselle di reparto/servizio) che NON sono il nome
// dell'azienda: in questi casi non proponiamo alcun suggerimento di ragione
// sociale.
const GENERIC_EMAIL_LOCAL_PARTS = new Set([
  "info", "amministrazione", "amm", "ammin", "contabilita", "segreteria",
  "direzione", "commerciale", "ufficio", "ordini", "acquisti", "vendite",
  "mail", "posta", "pec", "noreply", "no-reply", "supporto", "assistenza",
  "marketing", "hr", "staff", "admin", "contact", "contatti", "azienda",
]);

/**
 * Suggerimento (best-effort) della ragione sociale del cliente business a
 * partire dalla sua email. BiSuite NON fornisce la ragione sociale del cliente
 * in un campo strutturato: l'unico indizio è la parte locale dell'email (es.
 * `BLUESHARKSRL@modaroma.it` ⇒ "BLUESHARKSRL"). Il valore è solo un punto di
 * partenza modificabile dall'operatore: non sappiamo dove vadano gli spazi.
 * Restituisce null se l'email manca, è una casella generica di reparto, o non
 * contiene lettere.
 */
export function suggestRagioneSocialeFromEmail(
  email: string | null | undefined,
): string | null {
  if (!email) return null;
  const at = String(email).indexOf("@");
  if (at <= 0) return null;
  const local = String(email).slice(0, at).trim();
  if (!local) return null;
  // scarta separatori comuni e numeri di coda (es. "info2", "amministrazione.2")
  const base = local.replace(/[._-]?\d+$/, "").replace(/[._-]+/g, " ").trim();
  const key = base.replace(/\s+/g, "").toLowerCase();
  if (!key || GENERIC_EMAIL_LOCAL_PARTS.has(key)) return null;
  if (!/[a-zA-Z]/.test(base)) return null;
  return base.toUpperCase();
}

export const CJ_ECONOMIC_STATE_EMPTY_LABEL = "—";

export const CJ_INACTIVE_OPERATIVE_STATES = new Set<string>(["ko"]);

export const CJ_INACTIVE_ECONOMIC_STATES = new Set<string>(["annullato", "stornato"]);

export interface CjStatePair {
  state: string;
  economicState?: string | null;
}

export function economicStateLabel(state: string | null | undefined): string {
  if (!state) return CJ_ECONOMIC_STATE_EMPTY_LABEL;
  return CJ_ECONOMIC_STATE_LABELS[state as CjEconomicState] || state;
}

// Driver la cui liquidazione NON passa (ancora) da un processo automatico
// (nessuna riga DRMS): in assenza di uno stato economico (DRMS o manuale) li
// consideriamo liquidati "presunti", da verificare a mano. Oggi: smartphone.
export const CJ_PRESUMED_PAID_DRIVERS = new Set<string>(["telefono"]);
export const CJ_PRESUMED_PAID_LABEL = "Liquidato · da verificare";
export const CJ_PRESUMED_PAID_NOTE =
  "Liquidazione smartphone non ancora gestita in automatico: considerato liquidato per default, da verificare a mano. Conta nel fatturato maturato.";

export interface CjEconomicView {
  driver: string;
  economicState?: string | null;
}

/** True se l'item è senza esito economico ma di un driver "presunto liquidato". */
export function isCjEconomicPresumedPaid(it: CjEconomicView): boolean {
  return !it.economicState && CJ_PRESUMED_PAID_DRIVERS.has(it.driver);
}

/**
 * Stato economico EFFETTIVO usato per il maturato: quello reale (DRMS o
 * manuale) se presente, altrimenti "pagato" presunto per i driver senza
 * processo di liquidazione automatico.
 */
export function effectiveEconomicState(it: CjEconomicView): string | null {
  if (it.economicState) return it.economicState;
  return isCjEconomicPresumedPaid(it) ? "pagato" : null;
}

/** Etichetta esito per UI/export: distingue il presunto dal confermato. */
export function economicStateDisplayLabel(it: CjEconomicView): string {
  if (isCjEconomicPresumedPaid(it)) return CJ_PRESUMED_PAID_LABEL;
  return economicStateLabel(it.economicState);
}

/**
 * Un contratto è "attivo" (conta per driver attivati, piste, gettone, report)
 * se lo stato OPERATIVO non è KO e lo stato ECONOMICO non è annullato/stornato.
 * Centralizzato qui per essere riusato da dettaglio journey, lista schede,
 * report, timeline ed export.
 */
export function isCjItemActive(it: CjStatePair): boolean {
  if (CJ_INACTIVE_OPERATIVE_STATES.has(it.state)) return false;
  if (CJ_INACTIVE_ECONOMIC_STATES.has(it.state)) return false;
  if (it.economicState && CJ_INACTIVE_ECONOMIC_STATES.has(it.economicState)) return false;
  return true;
}

export const CJ_T0_SHIFT_MAX_ABS = 10;

export function cjT0ShiftThreshold(journeys: number): number {
  const pct = Math.ceil(Math.max(0, journeys) * CJ_T0_SHIFT_PCT);
  return Math.max(CJ_T0_SHIFT_MIN_ABS, Math.min(CJ_T0_SHIFT_MAX_ABS, pct));
}

/** Ritorna i dati per la notifica se gli spostamenti di T0 superano la soglia, altrimenti null. */
export function evaluateCjT0Shift(
  result: Pick<CjReconcileResult, "journeys" | "t0MovedBack" | "t0MovedForward">,
): CjT0ShiftAlert | null {
  const movedBack = Math.max(0, result.t0MovedBack | 0);
  const movedForward = Math.max(0, result.t0MovedForward | 0);
  const moved = movedBack + movedForward;
  if (moved === 0) return null;
  const threshold = cjT0ShiftThreshold(result.journeys);
  if (moved < threshold) return null;
  return { moved, movedBack, movedForward, journeys: result.journeys, threshold };
}

export type CjT0ShiftAlert = {
  moved: number;
  movedBack: number;
  movedForward: number;
  journeys: number;
  threshold: number;
};

export const CJ_T0_SHIFT_MIN_ABS = 3;

export function formatCjT0ShiftMessage(a: CjT0ShiftAlert): string {
  return (
    `Il ricalcolo automatico ha spostato la data di apertura (T0) di ${a.moved} journey su ${a.journeys} ` +
    `(${a.movedBack} indietro, ${a.movedForward} avanti; soglia ${a.threshold}). ` +
    `Possibile fetch BiSuite incompleto o data di partenza modificata: verifica le vendite importate.`
  );
}

export const CJ_T0_SHIFT_PCT = 0.05;

/**
 * Dato un mese "YYYY-MM" (o una data "YYYY-MM-DD" da cui si estrae il mese),
 * restituisce l'intervallo { from, to } dal primo all'ultimo giorno solare
 * del mese (inclusi anni bisestili). Ritorna null se l'input non è valido.
 */
export function cjMonthDateRange(ymOrDate: string | null | undefined): { from: string; to: string } | null {
  if (!ymOrDate) return null;
  const m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(ymOrDate.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    from: `${m[1]}-${m[2]}-01`,
    to: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, "0")}`,
  };
}

