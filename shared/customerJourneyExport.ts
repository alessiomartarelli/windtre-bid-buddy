import {
  CJ_DRIVER_LABELS, CJ_DRIVER_ORDER, CJ_ITEM_STATE_LABELS, economicStateDisplayLabel,
  cjJourneyReportRows, buildGettoneJourneys, cjPhoneEligibility, cjPhoneKey, cjT0Month, CJ_PHONE_REASONS,
  CJ_NO_DESTINATION_FILTER_VALUE, classifySaturationQuadrants, CJ_SATURATION_QUADRANT_META,
  type CjGettoneJourney, type CjGettoneGroup, type CjGettoneTotals, type CjSaturationQuadrant, type CjListFilters,
} from "./customerJourney";
import type { CustomerJourney, CustomerJourneyItem, CjDriver } from "./schema";
import { cjPhoneIccidLinks, type CjPhoneIccidLink } from "./customerJourneyPhoneLink";
import type { CjPhoneCommercialSale } from "./customerJourneyPhoneCommercial";
import { cjCanoneLabel, type CjProductFilters } from "./customerJourneyProductFilters";

// === Logica pura di costruzione righe/colonne degli export Customer Journey ===
// Estratta da `client/src/lib/customerJourneyExport.ts` (Task #190) per poter
// testare a unità la formattazione/serializzazione (intestazioni, mapping
// campi, valori driver/stato, filterLabel) senza renderizzare il PDF/Excel.
// Vive in `shared/` con import RELATIVI (`./customerJourney`, `./schema` type)
// così il loader `tsx` la carica nei test senza trascinare jsPDF / xlsx /
// react-dom: lo stesso pattern di `shared/customerJourney.ts`.

// Equivalente testuale dell'icona driver, usato come indicatore visivo negli
// export Excel (le celle XLSX non possono contenere immagini con SheetJS) e
// come col 0 delle righe Excel. Tenuto qui (non in `customerJourneyIcons.ts`,
// che importa lucide-react) per restare caricabile senza runtime React.
export const CJ_DRIVER_EMOJI: Record<CjDriver, string> = {
  mobile: "📱",
  fisso: "📡",
  energia: "⚡",
  assicurazioni: "🛡️",
  telefono: "☎️",
  protetti: "🚨",
};

export interface CjExportDriverSummary {
  driver: string;
  activated: boolean;
  count: number;
}

export type CjListJourney = CustomerJourney & {
  drivers: CjExportDriverSummary[];
  gettone?: CjGettoneJourney;
  pdvOrigini?: string[];
  pdvDestinazioni?: string[];
};

/** Journey attribution, not the list of salespeople from all its contracts. */
export function journeyOperator(j: Pick<CjListJourney, "gettone">): string {
  return j.gettone?.addetto?.trim() || "Non disponibile";
}

export function detailJourneyOperator(j: CustomerJourney, items: CustomerJourneyItem[]): string {
  return journeyOperator({ gettone: buildGettoneJourneys(cjJourneyReportRows(j, items))[0] });
}

export const CJ_EXPORT_KPI_LEGEND = "KPI presenti/mancanti: driver attivati/non attivati nella scheda cliente; non indicano la maturazione del gettone. I negozi sono quelli dei contratti della journey, non necessariamente il negozio di ogni KPI.";

function exportStores(values: (string | null | undefined)[], destination = false): string {
  const names = [...new Set(values.map(value => value?.trim()).filter((value): value is string => !!value))];
  return names.map(value => destination && value === CJ_NO_DESTINATION_FILTER_VALUE
    ? "Senza destinazione" : value).join(" · ") || (destination ? "Senza destinazione" : "Non disponibile");
}

/** Same activated flags as the customer cards, not economic/gettone eligibility. */
export function journeyKpiSummary(drivers: CjExportDriverSummary[]) {
  const map = driverSummaryMap(drivers);
  return {
    presenti: CJ_DRIVER_ORDER.filter(driver => map.get(driver)?.activated).map(driverLabel).join(", ") || "Nessuno",
    mancanti: CJ_DRIVER_ORDER.filter(driver => !map.get(driver)?.activated).map(driverLabel).join(", ") || "Nessuno",
  };
}

export function listStoreKpiHead(): string[] {
  return ["Negozi origine", "Negozi destinazione effettiva", "KPI presenti", "KPI mancanti"];
}

export function listStoreKpiValues(j: CjListJourney): string[] {
  const kpi = journeyKpiSummary(j.drivers);
  return [exportStores(j.pdvOrigini ?? []), exportStores(j.pdvDestinazioni ?? [], true), kpi.presenti, kpi.mancanti];
}

export function detailStoreKpiRows(
  items: (CustomerJourneyItem & { pdvDestinazioneEffettiva?: string | null })[],
  drivers: CjExportDriverSummary[],
): string[][] {
  const kpi = journeyKpiSummary(drivers);
  return [
    ["Negozi origine", exportStores(items.map(item => item.pdvOrigine))],
    ["Negozi destinazione effettiva", exportStores(items.map(item =>
      item.pdvDestinazioneEffettiva?.trim() || CJ_NO_DESTINATION_FILTER_VALUE), true)],
    ["KPI presenti", kpi.presenti],
    ["KPI mancanti", kpi.mancanti],
  ];
}

// Numero di colonne fisse (non-driver) prima delle colonne per-driver nella
// tabella PDF dell'elenco, usato per mappare l'indice colonna ↔ driver nei
// callback di disegno delle icone.
export const LIST_FIXED_COLS = 5;

export interface CjAppliedFilterMetadata {
  label: string;
  value: string;
}

/** Human-readable, active-only metadata shared by the Schede and diagnostics exports. */
export function cjAppliedFilterMetadata(
  filters: CjListFilters & CjProductFilters,
  dateFrom = "",
  dateTo = "",
): CjAppliedFilterMetadata[] {
  const metadata: CjAppliedFilterMetadata[] = [];
  const add = (label: string, value: string | undefined) => {
    const normalized = value?.trim();
    if (normalized) metadata.push({ label, value: normalized });
  };
  const addMany = (label: string, values: string[] | undefined, display?: (value: string) => string) => {
    const selected = (values ?? []).map((value) => display?.(value) ?? value).filter(Boolean);
    if (selected.length) metadata.push({ label, value: selected.join(" · ") });
  };

  if (filters.typeFilter !== "tutti") {
    add("Tipo cliente", filters.typeFilter === "privato" ? "Privati" : "Business");
  }
  addMany("PDV", filters.pdvFilter);
  addMany("PDV origine", filters.pdvOrigineFilter);
  addMany("PDV destinazione effettiva", filters.pdvDestinazioneFilter, (value) =>
    value === CJ_NO_DESTINATION_FILTER_VALUE ? "Senza destinazione" : value);
  add("Ragione sociale", filters.ragioneSocialeFilter);
  if (filters.addettoFilter !== "tutti") add("Addetto", filters.addettoFilter);
  if (filters.stateFilter !== "tutti") add("Stato", filters.stateFilter);
  add("Ricerca", filters.search);
  add("Inserimento SIM dal", dateFrom);
  add("Inserimento SIM al", dateTo);
  addMany("Categoria venduta", filters.categorie);
  addMany("Tipologia venduta", filters.tipologie);
  addMany("Etichetta venduta", filters.etichette);
  addMany("Canone offerta", filters.canoni, cjCanoneLabel);
  return metadata;
}

/** Data localizzata it-IT, "—" se nulla/non valida. */
export function fmtDate(d: string | Date | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("it-IT");
}

/**
 * Titolo della scheda: per le aziende ragione sociale (fallback nominativo →
 * customerKey); per i privati Nome+Cognome (fallback nominativo → customerKey).
 */
export function journeyTitle(j: CustomerJourney): string {
  if (j.customerType === "azienda") return j.ragioneSociale || j.nominativo || j.customerKey;
  const full = [j.nome, j.cognome].filter(Boolean).join(" ").trim();
  return full || j.nominativo || j.customerKey;
}

/** Nome file safe (solo word chars, `.` e `-`), fallback "journey". */
export function safeFileName(s: string): string {
  return s.replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "journey";
}

/** Etichetta driver, fallback alla stringa grezza se sconosciuto. */
export function driverLabel(driver: string): string {
  return CJ_DRIVER_LABELS[driver as CjDriver] || driver;
}

/** Descrizione item: descrizione → tipologia → categoria → "—". */
export function itemDescription(it: CustomerJourneyItem): string {
  return it.descrizione || it.tipologia || it.categoria || "—";
}

/** Etichetta stato item, fallback al valore grezzo se sconosciuto. */
export function itemStateLabel(state: string): string {
  return CJ_ITEM_STATE_LABELS[state as keyof typeof CJ_ITEM_STATE_LABELS] || state;
}

/**
 * Cella RATA/CANONE: la rata se presente, altrimenti il canone (solo per i
 * driver diversi da "telefono"), altrimenti "—". Entrambi prefissati con "€".
 */
export function rataCanone(it: CustomerJourneyItem): string {
  if (it.rata) return `€ ${it.rata}`;
  if (it.canone && it.driver !== "telefono") return `€ ${it.canone}`;
  return "—";
}

function driverSummaryMap(drivers: CjExportDriverSummary[]): Map<string, CjExportDriverSummary> {
  return new Map((drivers ?? []).map((d) => [d.driver, d]));
}

export function journeyDriverMap(j: CjListJourney): Map<string, CjExportDriverSummary> {
  return driverSummaryMap(j.drivers ?? []);
}

/** Numero di driver attivati per una scheda dell'elenco. */
export function activeDriverCount(j: CjListJourney): number {
  const m = journeyDriverMap(j);
  return CJ_DRIVER_ORDER.filter((d) => m.get(d)?.activated).length;
}

// === DETTAGLIO scheda — header/sezioni comuni ===

/** Riga meta del dettaglio (CF/P.IVA, telefono, cod. cliente, data apertura). */
export function detailMeta(j: CustomerJourney): string {
  return [
    `${j.customerType === "azienda" ? "P.IVA" : "CF"}: ${j.customerKey}`,
    j.telefono ? `Tel: ${j.telefono}` : "",
    j.codiceCliente ? `Cod. cliente: ${j.codiceCliente}` : "",
    `Aperta il ${fmtDate(j.openedAt)}`,
  ].filter(Boolean).join("  ·  ");
}

export function driverTableHead(): string[] {
  return ["", "Driver", "Stato", "Contratti"];
}

/**
 * Corpo della tabella Driver del dettaglio. `withEmoji` controlla la col 0:
 * emoji per l'Excel, "" per il PDF (dove l'icona è disegnata come immagine).
 */
export function driverTableBody(
  drivers: CjExportDriverSummary[],
  withEmoji: boolean,
): (string | number)[][] {
  const m = driverSummaryMap(drivers);
  return CJ_DRIVER_ORDER.map((driver) => {
    const s = m.get(driver);
    return [
      withEmoji ? CJ_DRIVER_EMOJI[driver] || "" : "",
      driverLabel(driver),
      s?.activated ? "Attivato" : "Attivabile",
      s?.count ?? 0,
    ];
  });
}

export function contractsHead(): string[] {
  return [
    "", "Driver", "Descrizione", "Contratto", "Addetto", "PDV origine",
    "PDV destinazione effettiva", "PDV destinazione manuale",
    "IMEI", "RATA/CANONE", "Inserito", "Attivato", "Stato", "Esito", "Gettone confermato", "ICCID", "Smartphone CJ",
    "Canale commerciale", "Ruolo economico CJ", "Articolo / SIM verificati",
  ];
}

/** Provenienza descrittiva: non concede né modifica l'ammissibilità al gettone. */
function phoneProvenance(link: CjPhoneIccidLink): string[] {
  const channel = link.commercial.channel === "mobile_ga" ? "MOBILE/GA"
    : link.commercial.channel === "cb" ? "CB"
    : link.commercial.channel === "ambigua" ? "Non verificabile: MOBILE/GA e CB rilevati — canale ambiguo"
    : "Non verificabile";
  const role = link.cjRole === "iniziale" ? "Smartphone iniziale — concorre alle piste base"
    : link.cjRole === "extra" ? "Coppia extra — gettone aggiuntivo di 20 €, separato dal base"
    : "Escluso dal gettone CJ";
  const references: string[] = [];
  if (link.status === "abbinata" || link.status === "corrispondenza") {
    for (const mobile of link.mobiles) {
      references.push([
        link.status === "abbinata" ? "SIM abbinata" : "SIM con ICCID corrispondente — non abbinamento CJ valido",
        mobile.iccid?.trim().replace(/[\s-]/g, ""),
        mobile.descrizione || mobile.tipologia || "Mobile",
        mobile.codiceContratto ? `Contratto ${mobile.codiceContratto}` : "",
        mobile.bisuiteArticleId != null ? `Articolo BiSuite ${mobile.bisuiteArticleId}` : "",
      ].filter(Boolean).join(" · "));
    }
  } else {
    references.push(link.status === "ambigua" ? "SIM non verificabile: abbinamento ambiguo" : "SIM non verificabile");
  }
  const { cbArticle, cbArticleStatus } = link.commercial;
  if (cbArticleStatus === "identificato" && cbArticle) {
    references.push([
      "Riferimento CB verificato per ICCID", cbArticle.category, cbArticle.description,
      cbArticle.articleId != null ? `Articolo ${cbArticle.articleId}` : "",
      `ICCID CB: ${cbArticle.iccid}`,
    ].filter(Boolean).join(" · "));
  } else if (link.commercial.channel === "cb" || cbArticleStatus === "ambiguo") {
    references.push(cbArticleStatus === "ambiguo"
      ? "Articolo CB non verificabile: più riferimenti con lo stesso ICCID"
      : "Articolo CB non verificabile");
  }
  return [
    channel + (link.commercial.channelCategories.length ? ` (${link.commercial.channelCategories.join(", ")})` : ""),
    role,
    references.join("\n"),
  ];
}

/** Corpo della tabella Contratti: origine, destinazione sorgente e campo manuale restano separati. */
export function contractsBody(
  items: CustomerJourneyItem[],
  withEmoji: boolean,
  journey?: CustomerJourney,
  commercialSales: CjPhoneCommercialSale[] = [],
): (string | number)[][] {
  const rows = journey ? cjJourneyReportRows(journey, items) : items.map(it => ({
    ...it, eventDate: (it.dataAttivazione ?? it.dataInserimento) ? new Date((it.dataAttivazione ?? it.dataInserimento)!).toISOString() : null,
  }));
  const phones = cjPhoneEligibility(rows, cjT0Month(journey?.openedAt ? new Date(journey.openedAt).toISOString() : null, rows));
  const links = journey ? cjPhoneIccidLinks(
    cjJourneyReportRows(journey, items), journey.openedAt ? new Date(journey.openedAt).toISOString() : null,
    journey.triggerBisuiteId, commercialSales,
  ) : new Map<string, CjPhoneIccidLink>();
  return items.map((it) => [
    withEmoji ? CJ_DRIVER_EMOJI[it.driver as CjDriver] || "" : "",
    driverLabel(it.driver),
    itemDescription(it),
    it.codiceContratto || "—",
    it.addetto || "—",
    it.pdvOrigine?.trim() || "—",
    (it as CustomerJourneyItem & { pdvDestinazioneEffettiva?: string | null }).pdvDestinazioneEffettiva?.trim() || "Senza destinazione",
    it.pdvDestinazione?.trim() || "—",
    it.imei || "—",
    rataCanone(it),
    fmtDate(it.dataInserimento),
    fmtDate(it.dataAttivazione),
    itemStateLabel(it.state),
    economicStateDisplayLabel(it),
    it.gettoneConfirmed ? "Sì" : "No",
    it.iccid || "—",
    it.driver === "telefono" ? CJ_PHONE_REASONS[phones.get(cjPhoneKey(it))?.kind ?? "sim_non_abbinata"] : "—",
    ...(it.driver === "telefono" && links.get(cjPhoneKey(it))
      ? phoneProvenance(links.get(cjPhoneKey(it))!)
      : it.driver === "telefono" ? ["Non verificabile", "Non verificabile: contesto CJ mancante", "SIM non verificabile"] : ["—", "—", "—"]),
  ]);
}

export function journeyGettoneRows(journey: CustomerJourney, items: CustomerJourneyItem[]): (string | number)[][] {
  const gettone = buildGettoneJourneys(cjJourneyReportRows(journey, items))[0];
  return gettoneBreakdownRows(gettone);
}
export function gettoneBreakdownRows(g?: CjGettoneJourney): (string | number)[][] {
  return [
    ["Rami SIM aperti", g ? 1 + (g.extraCoppie ?? 0) : 0],
    ["Rami iniziali", g ? 1 : 0],
    ["Rami extra premio", g?.extraCoppie ?? 0],
    ["Gettone base stimato", g?.gettoneBase ?? 0],
    ["Extra coppie SIM–smartphone", g?.extraStimato ?? 0],
    ["Coppie aggiuntive", g?.extraCoppie ?? 0],
    ["Totale stimato", g?.fatturato ?? 0],
    ["Base con esiti espliciti", g?.gettoneBaseEsplicito ?? 0],
    ["Base liquidato presunto", g?.gettoneBasePresunto ?? 0],
    ["Extra con esiti espliciti", g?.extraEsplicito ?? 0],
    ["Extra liquidato presunto", g?.extraPresunto ?? 0],
    ["Base gettone confermato", g?.gettoneBaseConfermato ?? 0],
    ["Extra gettone confermato", g?.extraConfermato ?? 0],
    ["Potenziale residuo base", g?.potenzialePieno ?? 0],
  ];
}

/** Righe di intestazione del foglio Excel del dettaglio. */
export function detailExcelHeaderRows(j: CustomerJourney, items: CustomerJourneyItem[] = []): (string | number)[][] {
  return [
    ["Customer Journey"],
    [journeyTitle(j), "Operatore journey", detailJourneyOperator(j, items)],
    [`${j.customerType === "azienda" ? "P.IVA" : "CF"}`, j.customerKey],
    ["Telefono", j.telefono || "—"],
    ["Cod. cliente", j.codiceCliente || "—"],
    ["Aperta il", fmtDate(j.openedAt)],
    [],
  ];
}

/** Nome file del dettaglio (senza estensione). */
export function detailFileBase(j: CustomerJourney): string {
  return `customer_journey_${safeFileName(journeyTitle(j))}`;
}

// === ELENCO schede ===

/** Sottotitolo dell'elenco PDF (conteggio · filtro · data export). */
export function listSubtitle(
  journeys: CjListJourney[],
  filterLabel: string | undefined,
  exportedAt: Date,
): string {
  return [
    `${journeys.length} journey`,
    filterLabel,
    `Esportato il ${fmtDate(exportedAt)}`,
  ].filter(Boolean).join("  ·  ");
}

/** Intestazione tabella elenco PDF: 5 colonne fisse + 1 vuota per driver. */
export function listPdfHead(): string[] {
  return [
    "Cliente", "Tipo", "CF/P.IVA", "Stato", "Driver",
    ...CJ_DRIVER_ORDER.map(() => ""),
    "Base €", "Extra €", "Totale €",
  ];
}

/** Corpo tabella elenco PDF: 1 riga per scheda, "Si"/"" per driver. */
export function listPdfBody(journeys: CjListJourney[]): (string | number)[][] {
  const total = CJ_DRIVER_ORDER.length;
  return journeys.map((j) => {
    const m = journeyDriverMap(j);
    const [origine, destinazione] = listStoreKpiValues(j);
    return [
      `${journeyTitle(j)}\nOperatore: ${journeyOperator(j)}\nOrigine: ${origine}\nDestinazione: ${destinazione}`,
      j.customerType === "azienda" ? "Business" : "Privato",
      j.customerKey,
      j.status === "aperta" ? "Aperta" : "Chiusa",
      `${activeDriverCount(j)}/${total}`,
      ...CJ_DRIVER_ORDER.map((d) => (m.get(d)?.activated ? "Si" : "")),
      j.gettone?.gettoneBase ?? 0, j.gettone?.extraStimato ?? 0, j.gettone?.fatturato ?? 0,
    ];
  });
}

/** Righe di intestazione del foglio Excel dell'elenco (titolo/meta + vuota). */
export function listExcelHeaderRows(
  journeys: CjListJourney[],
  filterLabel: string | undefined,
  exportedAt: Date,
): (string | number)[][] {
  const rows: (string | number)[][] = [
    ["Customer Journey — Elenco"],
    [`${journeys.length} journey`],
  ];
  if (filterLabel) rows.push([filterLabel]);
  rows.push([`Esportato il ${fmtDate(exportedAt)}`]);
  rows.push([]);
  return rows;
}

/** Intestazione tabella elenco Excel: include Telefono + emoji per driver. */
export function listExcelHead(): string[] {
  return [
    "Cliente", "Operatore journey", ...listStoreKpiHead().slice(0, 2),
    "Tipo", "CF/P.IVA", "Telefono", "Stato", "Driver attivati",
    ...CJ_DRIVER_ORDER.map((d) => CJ_DRIVER_EMOJI[d] || driverLabel(d)),
    "Gettone base stimato", "Extra SIM–smartphone", "Totale stimato",
    ...listStoreKpiHead().slice(2),
  ];
}

/** Corpo tabella elenco Excel: 1 riga per scheda, "Sì"/"" per driver. */
export function listExcelBody(journeys: CjListJourney[]): (string | number)[][] {
  const total = CJ_DRIVER_ORDER.length;
  return journeys.map((j) => {
    const m = journeyDriverMap(j);
    const storeKpi = listStoreKpiValues(j);
    return [
      journeyTitle(j),
      journeyOperator(j),
      ...storeKpi.slice(0, 2),
      j.customerType === "azienda" ? "Business" : "Privato",
      j.customerKey,
      j.telefono || "—",
      j.status === "aperta" ? "Aperta" : "Chiusa",
      `${activeDriverCount(j)}/${total}`,
      ...CJ_DRIVER_ORDER.map((d) => (m.get(d)?.activated ? "Sì" : "")),
      j.gettone?.gettoneBase ?? 0, j.gettone?.extraStimato ?? 0, j.gettone?.fatturato ?? 0,
      ...storeKpi.slice(2),
    ];
  });
}

// === ANALISI GETTONI — export Excel e PDF con saturazione potenziale e quadrante ===

export const CJ_NO_BASE_OPENINGS_LABEL = "Senza aperture base";

const CJ_QUADRANT_EXPORT_ORDER: CjSaturationQuadrant[] = [
  "top_performer",
  "alta_efficienza",
  "grande_opportunita",
  "da_sviluppare",
];

export interface CjGettoneAnalysisExportData {
  groups: CjGettoneGroup[];
  /** Coorte completa su cui calcolare le medie dei quadranti (default: `groups`). */
  cohortGroups?: CjGettoneGroup[];
  totals?: CjGettoneTotals;
  entityLabel: string;
  scenarioLabel?: string;
  filterLabel?: string;
}

export function gettoneQuadrantLabel(quadrant: CjSaturationQuadrant | null | undefined): string {
  return quadrant ? CJ_SATURATION_QUADRANT_META[quadrant].label : CJ_NO_BASE_OPENINGS_LABEL;
}

export function formatGettoneSaturationPct(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  return `${pct.toLocaleString("it-IT", { maximumFractionDigits: 1 })}%`;
}

export function roundGettoneSaturationPct(pct: number | null | undefined): number | string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  return Math.round(pct * 10) / 10;
}

function fmtEuroWhole(v: number): string {
  return `${Math.round(v).toLocaleString("it-IT")} €`;
}

export function gettoneAnalysisFileBase(entityLabel: string): string {
  return `customer_journey_analisi_gettoni_${safeFileName(entityLabel.toLowerCase())}`;
}

export function gettoneAnalysisSubtitle(
  data: CjGettoneAnalysisExportData,
  exportedAt: Date,
): string {
  const cohort = data.cohortGroups ?? data.groups;
  const analysis = classifySaturationQuadrants(cohort);
  const cohortNote = analysis.points.length > 0
    ? `Media coorte: potenziale base ${fmtEuroWhole(analysis.avgPotenzialeBase)} · saturazione ${formatGettoneSaturationPct(analysis.avgSaturazionePct)}`
    : "Nessuna apertura base nella coorte per il calcolo dei quadranti";
  return [
    `${data.groups.length} ${data.groups.length === 1 ? "gruppo" : "gruppi"} (${data.entityLabel})`,
    data.scenarioLabel,
    data.filterLabel,
    cohortNote,
    `Esportato il ${fmtDate(exportedAt)}`,
  ].filter(Boolean).join("  ·  ");
}

export function gettoneAnalysisExcelHeaderRows(
  data: CjGettoneAnalysisExportData,
  exportedAt: Date,
): (string | number)[][] {
  const cohort = data.cohortGroups ?? data.groups;
  const analysis = classifySaturationQuadrants(cohort);
  const rows: (string | number)[][] = [
    ["Customer Journey — Analisi gettoni"],
    [`${data.groups.length} ${data.groups.length === 1 ? "gruppo" : "gruppi"} (${data.entityLabel})`],
  ];
  if (data.scenarioLabel) rows.push([data.scenarioLabel]);
  if (data.filterLabel) rows.push([data.filterLabel]);
  rows.push([
    analysis.points.length > 0
      ? `Media coorte: potenziale base ${fmtEuroWhole(analysis.avgPotenzialeBase)} · saturazione ${formatGettoneSaturationPct(analysis.avgSaturazionePct)}`
      : "Nessuna apertura base nella coorte per il calcolo dei quadranti",
  ]);
  rows.push([`Esportato il ${fmtDate(exportedAt)}`]);
  rows.push([]);
  return rows;
}

export function gettoneAnalysisExcelHead(entityLabel: string): string[] {
  return [
    entityLabel,
    "SIM",
    "Clienti",
    "+prodotti",
    "Base (€)",
    "Extra (€)",
    "Stimato (€)",
    "Incl. presunti (€)",
    "Potenziale (€)",
    "Potenziale base",
    "Saturazione (%)",
    "Profilo quadrante",
  ];
}

export function gettoneAnalysisExcelBody(
  groups: readonly CjGettoneGroup[],
  cohortGroups?: readonly CjGettoneGroup[],
): (string | number)[][] {
  const analysis = classifySaturationQuadrants(cohortGroups ?? groups);
  const quadrantByKey = new Map(analysis.points.map((p) => [p.group.key, p.quadrant]));
  return groups.map((g) => {
    const hasBase = g.potenzialeBaseTotale > 0 && g.saturazionePotenzialePct != null;
    const quadrant = hasBase ? quadrantByKey.get(g.key) : null;
    return [
      g.label,
      g.simAttivate,
      g.clienti,
      g.conProdotti,
      g.gettoneBase,
      g.extraStimato,
      g.fatturato,
      g.fatturatoMaturato,
      Math.round(g.potenziale * 100) / 100,
      g.potenzialeBaseTotale,
      hasBase ? roundGettoneSaturationPct(g.saturazionePotenzialePct) : "—",
      gettoneQuadrantLabel(quadrant),
    ];
  });
}

export function gettoneAnalysisPdfHead(entityLabel: string): string[] {
  return [
    entityLabel,
    "SIM",
    "Clienti",
    "+prodotti",
    "Base €",
    "Extra €",
    "Stimato €",
    "Incl. presunti €",
    "Potenziale €",
    "Potenziale base",
    "Saturazione (%)",
    "Profilo quadrante",
  ];
}

export function gettoneAnalysisPdfBody(
  groups: readonly CjGettoneGroup[],
  cohortGroups?: readonly CjGettoneGroup[],
): (string | number)[][] {
  const analysis = classifySaturationQuadrants(cohortGroups ?? groups);
  const quadrantByKey = new Map(analysis.points.map((p) => [p.group.key, p.quadrant]));
  return groups.map((g) => {
    const hasBase = g.potenzialeBaseTotale > 0 && g.saturazionePotenzialePct != null;
    const quadrant = hasBase ? quadrantByKey.get(g.key) : null;
    return [
      g.label,
      g.simAttivate,
      g.clienti,
      g.conProdotti,
      g.gettoneBase,
      g.extraStimato,
      g.fatturato,
      g.fatturatoMaturato,
      Math.round(g.potenziale),
      g.potenzialeBaseTotale,
      hasBase ? formatGettoneSaturationPct(g.saturazionePotenzialePct) : "—",
      gettoneQuadrantLabel(quadrant),
    ];
  });
}

export function gettoneAnalysisSummaryRows(
  groups: readonly CjGettoneGroup[],
  totals?: CjGettoneTotals,
  cohortGroups?: readonly CjGettoneGroup[],
): (string | number)[][] {
  const analysis = classifySaturationQuadrants(cohortGroups ?? groups);
  const rows: (string | number)[][] = [];
  if (totals) {
    const weightedPct = totals.potenzialeBaseTotale > 0
      ? (totals.gettoneBase / totals.potenzialeBaseTotale) * 100
      : null;
    rows.push(
      ["SIM valide cumulative", totals.simAttivate],
      ["Clienti unici con SIM attiva", totals.clienti],
      ["Rami SIM aperti", totals.ramiSimAperti],
      ["Clienti +prodotti", totals.conProdotti],
      ["Gettone base stimato (€)", totals.gettoneBase],
      ["Extra coppie SIM–smartphone (€)", totals.extraStimato],
      ["Totale stimato (€)", totals.fatturato],
      ["Incl. presunti (€)", totals.fatturatoMaturato],
      ["Potenziale non espresso (€)", Math.round(totals.potenziale * 100) / 100],
      ["Potenziale base", totals.potenzialeBaseTotale],
      ["Saturazione ponderata (%)", formatGettoneSaturationPct(weightedPct)],
    );
  }
  rows.push(
    ["Media potenziale base coorte", analysis.points.length > 0 ? fmtEuroWhole(analysis.avgPotenzialeBase) : "—"],
    ["Media saturazione coorte (%)", analysis.points.length > 0 ? formatGettoneSaturationPct(analysis.avgSaturazionePct) : "—"],
  );
  for (const q of CJ_QUADRANT_EXPORT_ORDER) {
    rows.push([`Quadrante — ${CJ_SATURATION_QUADRANT_META[q].label}`, analysis.counts[q]]);
  }
  rows.push([`Quadrante — ${CJ_NO_BASE_OPENINGS_LABEL}`, analysis.excludedWithoutBase.length]);
  return rows;
}
