import {
  classifyIvaArticolo,
  computeIncassoTotals,
  extractMatricolaFiscale,
  isArticoloFiscale,
  toNum,
  type ArticoloRaw,
  type RawSaleData,
} from "./incassoUtils";

export function toCents(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return cents / 100;
}

/**
 * Estrae la data italiana `YYYY-MM-DD` da `dataVendita` (che in `bisuite_sales`
 * è già salvata come wall-time italiano in colonna `timestamp without time zone`,
 * quindi i componenti UTC del Date corrispondono al calendario italiano).
 */
export function saleDateYmd(dataVendita: Date | string | null | undefined): string | null {
  if (!dataVendita) return null;
  if (typeof dataVendita === "string") {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(dataVendita.trim());
    if (m) return m[1];
    const parsed = new Date(dataVendita);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toISOString().slice(0, 10);
  }
  if (Number.isNaN(dataVendita.getTime())) return null;
  return dataVendita.toISOString().slice(0, 10);
}

export interface DwSourceSale {
  id: string;
  organizationId: string;
  bisuiteId: number;
  dataVendita: Date | string | null;
  codicePos: string | null;
  nomeNegozio: string | null;
  ragioneSociale: string | null;
  nomeAddetto: string | null;
  nomeCliente: string | null;
  totale: string | number | null;
  stato: string | null;
  rawData: unknown;
}

export interface ExtractedDwSale {
  id: string;
  organizationId: string;
  bisuiteId: number;
  saleDate: string | null;
  dataVendita: Date | null;
  codicePos: string;
  nomeNegozio: string;
  ragioneSociale: string;
  nomeAddetto: string;
  nomeCliente: string;
  matricolaFiscale: string;
  stato: string;
  isAnnullata: boolean;
  totaleCents: number;
  contantiCents: number;
  posCents: number;
  finanziatoCents: number;
  varCents: number;
  nonScontrinatoCents: number;
  nonScontrinatoPosCents: number;
  bonificiCents: number;
  assegniCents: number;
  buoniCents: number;
  couponCents: number;
  altriPagamentiCents: number;
}

export interface ExtractedDwSaleItem {
  saleId: string;
  organizationId: string;
  bisuiteId: number;
  itemIndex: number;
  saleDate: string | null;
  dataVendita: Date | null;
  codicePos: string;
  nomeNegozio: string;
  ragioneSociale: string;
  nomeAddetto: string;
  nomeCliente: string;
  stato: string;
  isAnnullata: boolean;
  codiceArticolo: string;
  categoria: string;
  tipologia: string;
  descrizione: string;
  tipo: string;
  isFiscale: boolean;
  fiscalCategory: string;
  naturaCode: string | null;
  aliquota: number;
  aliquotaCalcolata: number;
  imponibileCents: number;
  impostaCents: number;
  lordoCents: number;
  finanziatoCents: number;
  varCents: number;
  iccid: string | null;
}

function extractArticleIccid(art: ArticoloRaw | null | undefined): string | null {
  const raw = art?.iccid ?? art?.dettaglio?.iccid ?? art?.dettaglio?.sim ?? null;
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  return trimmed.length > 0 ? trimmed : null;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** Copia solo le chiavi presenti, senza convertire i valori. */
function pick(src: unknown, keys: readonly string[]): Obj | undefined {
  if (!isObj(src)) return undefined;
  const out: Obj = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

const ATTIVITA_KEYS = ["codiceOperatoreWind", "nominativo"] as const;

/**
 * Proiezione di `raw_data` usata dall'elenco Vendite BiSuite: stessa forma del
 * grezzo (così classificazione, incassi, viste PDV ed export restano identici),
 * ma senza i campi che servono solo al dettaglio del singolo scontrino.
 * Se l'elenco inizia a leggere un nuovo campo, va aggiunto qui (e le righe
 * esistenti di `dw_sale_details` vanno rigenerate).
 */
export function buildDwSaleDetail(rawData: unknown): Obj {
  if (!isObj(rawData)) return {};
  const out: Obj = pick(rawData, ["id", "codiceEsterno", "pagamento"]) ?? {};
  if (Array.isArray(rawData.articoli)) {
    out.articoli = rawData.articoli.map((art: unknown) => {
      const src: Obj = isObj(art) ? art : {};
      const a: Obj = pick(src, ["codice", "descrizione"]) ?? {};
      const categoria = pick(src.categoria, ["nome"]);
      const tipologia = pick(src.tipologia, ["nome"]);
      if (categoria) a.categoria = categoria;
      if (tipologia) a.tipologia = tipologia;
      const det = pick(src.dettaglio, [
        "prezzo",
        "importoImponibile",
        "importoScontrino",
        "importoFinanziato",
        "importoCredito",
        "scontrino",
        "finanziatore",
        "tipologiaVendita",
      ]);
      if (det) {
        const qas = (src.dettaglio as Obj).domandeRisposte;
        if (Array.isArray(qas) && qas.length > 0) {
          det.domandeRisposte = qas.map((q: unknown) => pick(q, ["domanda", "domandaTesto", "risposta"]) ?? {});
        }
        a.dettaglio = det;
      }
      return a;
    });
  }
  const cliente = pick(rawData.cliente, ["codiceFiscale", "piva", "nominativo"]);
  if (cliente) out.cliente = cliente;
  const attivita = pick(rawData.attivita, ATTIVITA_KEYS);
  if (attivita) out.attivita = attivita;
  const destinazione = pick(rawData.attivitaDestinazione, ATTIVITA_KEYS);
  if (destinazione) out.attivitaDestinazione = destinazione;
  const attAddetto = isObj(rawData.addetto) ? rawData.addetto.attivita : undefined;
  if (Array.isArray(attAddetto) && attAddetto.length > 0) {
    out.addetto = { attivita: [pick(attAddetto[0], ATTIVITA_KEYS) ?? {}] };
  }
  return out;
}

/**
 * Trasforma una riga `bisuite_sales` (con `rawData` JSONB) nella riga piatta
 * `dw_sales` + l'array delle righe articolo `dw_sale_items`, usando esattamente
 * la stessa logica di classificazione IVA e incassi di Prima Nota.
 */
export function extractDwSaleAndItems(sale: DwSourceSale): {
  dwSale: ExtractedDwSale;
  dwItems: ExtractedDwSaleItem[];
} {
  const rawData = (sale.rawData && typeof sale.rawData === "object" ? sale.rawData : null) as RawSaleData | null;
  const dataVenditaDate =
    sale.dataVendita instanceof Date
      ? (Number.isNaN(sale.dataVendita.getTime()) ? null : sale.dataVendita)
      : sale.dataVendita
        ? (() => {
            const d = new Date(sale.dataVendita);
            return Number.isNaN(d.getTime()) ? null : d;
          })()
        : null;
  const saleDate = saleDateYmd(sale.dataVendita);
  const stato = (sale.stato ?? "").trim();
  const isAnnullata = stato.toUpperCase() === "ANNULLATA";
  const codicePos = (sale.codicePos ?? "").trim();
  const nomeNegozio = (sale.nomeNegozio ?? "").trim();
  const ragioneSociale = (sale.ragioneSociale ?? "").trim();
  const nomeAddetto = (sale.nomeAddetto ?? "").trim();
  const nomeCliente = (sale.nomeCliente ?? "").trim();
  const matricolaFiscale = extractMatricolaFiscale(rawData);
  const incasso = computeIncassoTotals([{ rawData }]);

  const dwSale: ExtractedDwSale = {
    id: sale.id,
    organizationId: sale.organizationId,
    bisuiteId: sale.bisuiteId,
    saleDate,
    dataVendita: dataVenditaDate,
    codicePos,
    nomeNegozio,
    ragioneSociale,
    nomeAddetto,
    nomeCliente,
    matricolaFiscale,
    stato,
    isAnnullata,
    totaleCents: toCents(toNum(sale.totale)),
    contantiCents: toCents(incasso.contanti),
    posCents: toCents(incasso.pos),
    finanziatoCents: toCents(incasso.finanziato),
    varCents: toCents(incasso.var),
    nonScontrinatoCents: toCents(incasso.nonScontrinato),
    nonScontrinatoPosCents: toCents(incasso.nonScontrinatoPos),
    bonificiCents: toCents(incasso.bonifici),
    assegniCents: toCents(incasso.assegni),
    buoniCents: toCents(incasso.buoni),
    couponCents: toCents(incasso.coupon),
    altriPagamentiCents: toCents(incasso.altriPagamenti),
  };

  const articoli: ArticoloRaw[] = Array.isArray(rawData?.articoli) ? rawData!.articoli! : [];
  const dwItems: ExtractedDwSaleItem[] = articoli.map((art, idx) => {
    const tipo = String(art?.tipo ?? "").trim().toUpperCase();
    const isFiscale = isArticoloFiscale(art);
    const calc = classifyIvaArticolo(art?.dettaglio);
    const fin = toNum(art?.dettaglio?.importoFinanziato);
    const cred = toNum(art?.dettaglio?.importoCredito);

    return {
      saleId: sale.id,
      organizationId: sale.organizationId,
      bisuiteId: sale.bisuiteId,
      itemIndex: idx,
      saleDate,
      dataVendita: dataVenditaDate,
      codicePos,
      nomeNegozio,
      ragioneSociale,
      nomeAddetto,
      nomeCliente,
      stato,
      isAnnullata,
      codiceArticolo: String(art?.codiceArticolo ?? art?.codice ?? "").trim(),
      categoria: (art?.categoria?.nome ?? "").trim(),
      tipologia: (art?.tipologia?.nome ?? "").trim(),
      descrizione: (art?.descrizione ?? "").trim(),
      tipo,
      isFiscale,
      fiscalCategory: calc.categoria,
      naturaCode: calc.naturaCode,
      aliquota: calc.aliquotaNormalizzata,
      aliquotaCalcolata: calc.aliquotaCalcolata,
      imponibileCents: toCents(calc.imponibile),
      impostaCents: toCents(calc.imposta),
      lordoCents: toCents(calc.lordo),
      finanziatoCents: fin > 0 ? toCents(fin) : 0,
      varCents: cred > 0 ? toCents(cred) : 0,
      iccid: extractArticleIccid(art),
    };
  });

  return { dwSale, dwItems };
}

export interface MonthlyChunk {
  from: string;
  to: string;
}

/** Restituisce `YYYY-MM` dal prefisso di una stringa `YYYY-MM-DD`. */
export function chunkYearMonth(chunk: MonthlyChunk): string | null {
  const m = /^(\d{4}-\d{2})-\d{2}$/.exec(chunk.from);
  if (!m) return null;
  return m[1];
}

/** Ultimo giorno (`YYYY-MM-DD`) di un mese `YYYY-MM`. */
export function lastDayOfYearMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${yearMonth}-${String(lastDay).padStart(2, "0")}`;
}

/**
 * Vero se il chunk copre esattamente l'intero mese calendario `YYYY-MM`
 * (dal giorno 01 all'ultimo giorno del mese). Solo un fetch completo può
 * promuovere un mese storico a `closed`.
 */
export function isFullMonthChunk(chunk: MonthlyChunk, yearMonth: string): boolean {
  return chunk.from === `${yearMonth}-01` && chunk.to === lastDayOfYearMonth(yearMonth);
}

/**
 * Un mese storico `YYYY-MM` è eleggibile alla chiusura quando è strettamente
 * precedente al mese italiano corrente (es. oggi `2026-12-23` => tutti i mesi
 * `<= 2026-11` sono mesi storici chiusi; `2026-12` resta aperto).
 */
export function isMonthEligibleToClose(yearMonth: string, italianTodayYMD: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(yearMonth) || !/^\d{4}-\d{2}-\d{2}$/.test(italianTodayYMD)) {
    return false;
  }
  const currentYearMonth = italianTodayYMD.slice(0, 7);
  return yearMonth < currentYearMonth;
}

/**
 * Decide quali chunk mensili devono essere scaricati dalle API esterne di
 * BiSuite e quali possono essere saltati perché già coperti come mesi chiusi
 * nel Data Warehouse locale.
 *
 * Se `force === true`, nessun mese viene saltato (risincronizzazione forzata).
 */
export function planMonthlySyncChunks(
  chunks: MonthlyChunk[],
  closedMonths: ReadonlySet<string>,
  opts: { force?: boolean; italianTodayYMD: string },
): {
  toFetch: MonthlyChunk[];
  skippedMonths: string[];
} {
  if (opts.force) {
    return { toFetch: [...chunks], skippedMonths: [] };
  }
  const toFetch: MonthlyChunk[] = [];
  const skippedMonths: string[] = [];
  for (const c of chunks) {
    const ym = chunkYearMonth(c);
    if (ym && closedMonths.has(ym) && isMonthEligibleToClose(ym, opts.italianTodayYMD)) {
      skippedMonths.push(ym);
    } else {
      toFetch.push(c);
    }
  }
  return { toFetch, skippedMonths };
}
