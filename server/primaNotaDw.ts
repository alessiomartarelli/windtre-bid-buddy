import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db } from "./db";
import {
  bisuiteSales,
  dwDailySummary,
  dwSaleItems,
  dwSales,
} from "@shared/schema";
import {
  emptyIncassoTotals,
  INCASSO_ITEMS_CONFIG,
  type IncassoTotals,
  type IvaCategoria,
} from "@shared/incassoUtils";
import { normalizeRsName } from "@shared/ragioneSociale";
import { fromCents } from "@shared/bisuiteDataWarehouse";
import {
  getClosedSyncMonths,
  syncDwForSales,
} from "./bisuiteDataWarehouse";
import { buildMonthlyChunks } from "./bisuiteFetch";
import { cdgStorage } from "./cdgStorage";

const SENZA_RS = "— Senza Ragione Sociale —";

export interface PrimaNotaIvaRowDto {
  saleId: string;
  bisuiteId: number;
  data: string | null;
  dataMs: number;
  codicePos: string;
  nomeNegozio: string;
  ragioneSociale: string;
  nomeCliente: string;
  codiceArticolo: string;
  categoria: string;
  tipologia: string;
  descrizione: string;
  tipo: string;
  aliquota: number;
  aliquotaCalcolata: number;
  imponibile: number;
  imposta: number;
  lordo: number;
  fiscalCategory: IvaCategoria;
  naturaCode: string | null;
}

export interface PrimaNotaRiepilogoBucket {
  pezzi: number;
  imponibile: number;
  imposta: number;
  lordo: number;
}

export interface PrimaNotaIvaRiepilogo {
  standardArr: Array<{ aliquota: number } & PrimaNotaRiepilogoBucket>;
  nonStandardArr: Array<{ aliquota: number } & PrimaNotaRiepilogoBucket>;
  naturaArr: Array<{ code: string } & PrimaNotaRiepilogoBucket>;
  daVerificare: PrimaNotaRiepilogoBucket;
  fuoriScontrino: PrimaNotaRiepilogoBucket;
}

export interface PrimaNotaContabileAggRow {
  key: string;
  dataDay: string;
  dataMs: number;
  codicePos: string;
  nomeNegozio: string;
  scontrini: number;
  totale: number;
  incasso: IncassoTotals;
}

export interface PrimaNotaRsGroupDto {
  rs: string;
  salesCount: number;
  contabileAggRows: PrimaNotaContabileAggRow[];
  contabileTotals: {
    totale: number;
    incasso: IncassoTotals;
    counts: IncassoTotals;
  };
  ivaRiepilogo: PrimaNotaIvaRiepilogo;
  ivaTotals: {
    imponibile: number;
    imposta: number;
    lordo: number;
    pezzi: number;
  };
  ivaTotalCount: number;
  ivaFilteredCount: number;
  ivaRows: PrimaNotaIvaRowDto[];
}

export interface PrimaNotaResponseDto {
  pdvOptions: Array<[string, string]>;
  rsOptions: string[];
  rsGroups: PrimaNotaRsGroupDto[];
  totalSalesCount: number;
  contabileTotals: {
    totale: number;
    incasso: IncassoTotals;
    counts: IncassoTotals;
  };
  ivaRiepilogo: PrimaNotaIvaRiepilogo;
  ivaTotals: {
    imponibile: number;
    imposta: number;
    lordo: number;
    pezzi: number;
  };
  ivaAlerts: {
    nonStandard: { scontrini: number; lordo: number };
    daVerificare: { scontrini: number; lordo: number };
  };
  ivaTotalCount: number;
  ivaFilteredCount: number;
  bilancioIvaDebitoByRs: Array<{ rs: string; debito: number }>;
  coverage: {
    closedMonths: string[];
    openMonths: string[];
    totalRequestedMonths: number;
    allClosed: boolean;
  };
}

function emptyRiepilogo(): PrimaNotaIvaRiepilogo {
  return {
    standardArr: [],
    nonStandardArr: [],
    naturaArr: [],
    daVerificare: { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 },
    fuoriScontrino: { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 },
  };
}

function computeIvaTotalsFromRiepilogo(r: PrimaNotaIvaRiepilogo) {
  const t = { imponibile: 0, imposta: 0, lordo: 0, pezzi: 0 };
  for (const e of r.standardArr) {
    t.imponibile += e.imponibile;
    t.imposta += e.imposta;
    t.lordo += e.lordo;
    t.pezzi += e.pezzi;
  }
  for (const e of r.nonStandardArr) {
    t.imponibile += e.imponibile;
    t.imposta += e.imposta;
    t.lordo += e.lordo;
    t.pezzi += e.pezzi;
  }
  for (const e of r.naturaArr) {
    t.imponibile += e.imponibile;
    t.lordo += e.lordo;
    t.pezzi += e.pezzi;
  }
  return t;
}

function addBucket(target: PrimaNotaRiepilogoBucket, src: PrimaNotaRiepilogoBucket) {
  target.pezzi += src.pezzi;
  target.imponibile += src.imponibile;
  target.imposta += src.imposta;
  target.lordo += src.lordo;
}

function mergeRiepiloghi(list: PrimaNotaIvaRiepilogo[]): PrimaNotaIvaRiepilogo {
  const standard = new Map<number, PrimaNotaRiepilogoBucket>();
  const nonStandard = new Map<number, PrimaNotaRiepilogoBucket>();
  const natura = new Map<string, PrimaNotaRiepilogoBucket>();
  const daVerificare: PrimaNotaRiepilogoBucket = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 };
  const fuoriScontrino: PrimaNotaRiepilogoBucket = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 };

  const ensure = <K,>(map: Map<K, PrimaNotaRiepilogoBucket>, k: K): PrimaNotaRiepilogoBucket => {
    let b = map.get(k);
    if (!b) {
      b = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 };
      map.set(k, b);
    }
    return b;
  };

  for (const r of list) {
    for (const e of r.standardArr) addBucket(ensure(standard, e.aliquota), e);
    for (const e of r.nonStandardArr) addBucket(ensure(nonStandard, e.aliquota), e);
    for (const e of r.naturaArr) addBucket(ensure(natura, e.code), e);
    addBucket(daVerificare, r.daVerificare);
    addBucket(fuoriScontrino, r.fuoriScontrino);
  }

  return {
    standardArr: Array.from(standard.entries())
      .map(([aliquota, b]) => ({ aliquota, ...b }))
      .sort((a, b) => a.aliquota - b.aliquota),
    nonStandardArr: Array.from(nonStandard.entries())
      .map(([aliquota, b]) => ({ aliquota, ...b }))
      .sort((a, b) => a.aliquota - b.aliquota),
    naturaArr: Array.from(natura.entries())
      .map(([code, b]) => ({ code, ...b }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    daVerificare,
    fuoriScontrino,
  };
}

/**
 * Auto-riallineamento on-demand del range `[fromYMD..toYMD]`:
 * se esistono vendite in `bisuite_sales` non ancora presenti in `dw_sales`
 * (es. subito dopo deploy prima del backfill o righe inserite direttamente in SQL),
 * le sincronizza a batch di 400 righe senza caricare l'intera tabella.
 */
export async function ensureDwRangeSynced(
  orgId: string,
  fromYMD: string,
  toYMD: string,
): Promise<number> {
  const probe = await db.execute(sql`
    SELECT 1
    FROM bisuite_sales s
    WHERE s.organization_id = ${orgId}
      AND s.data_vendita::date >= ${fromYMD}::date
      AND s.data_vendita::date <= ${toYMD}::date
      AND NOT EXISTS (SELECT 1 FROM dw_sales d WHERE d.id = s.id)
    LIMIT 1
  `);
  const hasMissing = ((probe as unknown as { rows: unknown[] }).rows ?? []).length > 0;
  if (!hasMissing) return 0;

  let synced = 0;
  const BATCH = 400;
  while (true) {
    const missingIdsRes = await db.execute(sql`
      SELECT s.id
      FROM bisuite_sales s
      WHERE s.organization_id = ${orgId}
        AND s.data_vendita::date >= ${fromYMD}::date
        AND s.data_vendita::date <= ${toYMD}::date
        AND NOT EXISTS (SELECT 1 FROM dw_sales d WHERE d.id = s.id)
      ORDER BY s.id ASC
      LIMIT ${BATCH}
    `);
    const ids = ((missingIdsRes as unknown as { rows: Array<{ id: string }> }).rows ?? []).map((r) => r.id);
    if (ids.length === 0) break;

    const batch = await db
      .select()
      .from(bisuiteSales)
      .where(inArray(bisuiteSales.id, ids));
    if (batch.length === 0) break;
    await syncDwForSales(batch);
    synced += batch.length;
    if (ids.length < BATCH) break;
  }
  return synced;
}

function matchesPdvFilter(codicePos: string, filterPdvs: Set<string>): boolean {
  if (filterPdvs.size === 0) return true;
  const code = codicePos || "N/D";
  return filterPdvs.has(code);
}

function matchesSearchHaystack(
  row: {
    codicePos: string;
    nomeNegozio: string;
    ragioneSociale: string;
    nomeAddetto: string;
    nomeCliente: string;
    bisuiteId: number;
  },
  qLower: string,
): boolean {
  if (!qLower) return true;
  const hay = [
    row.codicePos,
    row.nomeNegozio,
    row.ragioneSociale,
    row.nomeAddetto,
    row.nomeCliente,
    String(row.bisuiteId),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(qLower);
}

export interface PrimaNotaQueryParams {
  orgId: string;
  fromYMD: string;
  toYMD: string;
  filterPdvs?: string[];
  filterRs?: string;
  search?: string;
  escludiZero?: boolean;
  ivaCategory?: string;
  ivaLimit?: number;
}

export async function queryPrimaNotaFromDw(
  params: PrimaNotaQueryParams,
): Promise<PrimaNotaResponseDto> {
  const {
    orgId,
    fromYMD,
    toYMD,
    filterPdvs = [],
    filterRs = "all",
    search = "",
    escludiZero = true,
    ivaCategory = "all",
    ivaLimit = 500,
  } = params;

  await ensureDwRangeSynced(orgId, fromYMD, toYMD);

  const [resolveRs, closedMonthsSet, facetRes] = await Promise.all([
    cdgStorage.getRsResolver(orgId),
    getClosedSyncMonths(orgId),
    db.execute(sql`
      SELECT DISTINCT codice_pos, nome_negozio, ragione_sociale
      FROM dw_sales
      WHERE organization_id = ${orgId}
        AND sale_date >= ${fromYMD}::date
        AND sale_date <= ${toYMD}::date
        AND is_annullata = false
    `),
  ]);

  const canonRs = (raw: string | null | undefined): string => {
    const trimmed = (raw ?? "").trim();
    if (!trimmed) return "";
    return resolveRs(trimmed);
  };

  // Opzioni filtri PDV / RS sul periodo intero (non ristrette ai filtri attivi)
  // + mappa canonicalNormRs -> insieme dei valori grezzi `ragione_sociale` presenti in DB
  const pdvMap = new Map<string, string>();
  const rsMap = new Map<string, string>();
  const rawRsByNormCanon = new Map<string, Set<string>>();
  const addRawRs = (normCanon: string, rawVal: string) => {
    let s = rawRsByNormCanon.get(normCanon);
    if (!s) {
      s = new Set();
      rawRsByNormCanon.set(normCanon, s);
    }
    s.add(rawVal);
  };
  const facetRows = (facetRes as unknown as {
    rows: Array<{ codice_pos: string; nome_negozio: string; ragione_sociale: string }>;
  }).rows ?? [];
  for (const r of facetRows) {
    const code = (r.codice_pos || "").trim() || "N/D";
    if (!pdvMap.has(code)) pdvMap.set(code, (r.nome_negozio || "").trim() || code);
    const rawRs = r.ragione_sociale ?? "";
    const rs = canonRs(rawRs);
    const display = rs || SENZA_RS;
    const normKey = normalizeRsName(display);
    addRawRs(normKey, rawRs);
    if (rs && normKey && !rsMap.has(normKey)) {
      rsMap.set(normKey, rs);
    }
  }
  const pdvOptions = Array.from(pdvMap.entries()).sort(([a], [b]) => a.localeCompare(b));
  const rsOptions = Array.from(rsMap.values()).sort();

  // Copertura mesi chiusi nel Data Warehouse locale
  const chunks = buildMonthlyChunks(fromYMD, toYMD);
  const closedMonths: string[] = [];
  const openMonths: string[] = [];
  for (const c of chunks) {
    const ym = c.from.slice(0, 7);
    if (closedMonthsSet.has(ym)) closedMonths.push(ym);
    else openMonths.push(ym);
  }
  const coverage = {
    closedMonths,
    openMonths,
    totalRequestedMonths: chunks.length,
    allClosed: chunks.length > 0 && openMonths.length === 0,
  };

  const pdvSet = new Set(filterPdvs.filter(Boolean));
  const normFilterRs = filterRs && filterRs !== "all" ? normalizeRsName(filterRs) : "";
  const qLower = search.trim().toLowerCase();

  // Struttura accumulatori per gruppo RS (chiave = normalizeRsName(display))
  type RsAcc = {
    rs: string;
    salesCount: number;
    aggByDayPdv: Map<string, PrimaNotaContabileAggRow>;
    totaleCents: number;
    incassoCents: IncassoTotals;
    counts: IncassoTotals;
    ivaStd: Map<number, PrimaNotaRiepilogoBucket>;
    ivaNonStd: Map<number, PrimaNotaRiepilogoBucket>;
    ivaNatura: Map<string, PrimaNotaRiepilogoBucket>;
    ivaDaVer: PrimaNotaRiepilogoBucket;
    ivaFuori: PrimaNotaRiepilogoBucket;
    ivaTotalCount: number;
    ivaFilteredCount: number;
    ivaRows: PrimaNotaIvaRowDto[];
    debitoIvaCents: number;
  };

  const groupsByNormRs = new Map<string, RsAcc>();
  const ensureGroup = (rawRs: string | null | undefined): RsAcc => {
    const c = canonRs(rawRs);
    const display = c || SENZA_RS;
    const key = normalizeRsName(display);
    let g = groupsByNormRs.get(key);
    if (!g) {
      g = {
        rs: display,
        salesCount: 0,
        aggByDayPdv: new Map(),
        totaleCents: 0,
        incassoCents: emptyIncassoTotals(),
        counts: emptyIncassoTotals(),
        ivaStd: new Map(),
        ivaNonStd: new Map(),
        ivaNatura: new Map(),
        ivaDaVer: { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 },
        ivaFuori: { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 },
        ivaTotalCount: 0,
        ivaFilteredCount: 0,
        ivaRows: [],
        debitoIvaCents: 0,
      };
      groupsByNormRs.set(key, g);
    }
    return g;
  };

  // Helper per accumulare una riga giornaliera × PDV in `aggByDayPdv`
  const addDayPdv = (
    g: RsAcc,
    dataDay: string,
    codicePos: string,
    nomeNegozio: string,
    scontrini: number,
    totaleCents: number,
    incCents: IncassoTotals,
  ) => {
    const k = `${dataDay}|${codicePos}`;
    let a = g.aggByDayPdv.get(k);
    if (!a) {
      const ms = dataDay ? Date.parse(`${dataDay}T00:00:00.000Z`) : 0;
      a = {
        key: k,
        dataDay,
        dataMs: Number.isNaN(ms) ? 0 : ms,
        codicePos,
        nomeNegozio,
        scontrini: 0,
        totale: 0,
        incasso: emptyIncassoTotals(),
      };
      g.aggByDayPdv.set(k, a);
    }
    a.scontrini += scontrini;
    a.totale += fromCents(totaleCents);
    for (const cfg of INCASSO_ITEMS_CONFIG) {
      a.incasso[cfg.key] += fromCents(incCents[cfg.key]);
    }
  };

  // ── 1. CONTABILE: fast-path su `dw_daily_summary` quando `search` è vuoto ──
  let matchedSaleIdsForSearch: Set<string> | null = null;
  if (!qLower) {
    const summaryRows = await db
      .select()
      .from(dwDailySummary)
      .where(
        and(
          eq(dwDailySummary.organizationId, orgId),
          gte(dwDailySummary.saleDate, fromYMD),
          lte(dwDailySummary.saleDate, toYMD),
        ),
      )
      .orderBy(asc(dwDailySummary.saleDate), asc(dwDailySummary.nomeNegozio));

    for (const row of summaryRows) {
      if (!matchesPdvFilter(row.codicePos, pdvSet)) continue;
      const rsDisplay = canonRs(row.ragioneSociale) || SENZA_RS;
      if (normFilterRs && normalizeRsName(rsDisplay) !== normFilterRs) continue;

      const g = ensureGroup(row.ragioneSociale);
      const incCents: IncassoTotals = {
        contanti: row.contantiCents,
        pos: row.posCents,
        finanziato: row.finanziatoCents,
        var: row.varCents,
        nonScontrinato: row.nonScontrinatoCents,
        nonScontrinatoPos: row.nonScontrinatoPosCents,
        bonifici: row.bonificiCents,
        assegni: row.assegniCents,
        buoni: row.buoniCents,
        coupon: row.couponCents,
        altriPagamenti: row.altriPagamentiCents,
      };
      const rowCounts: IncassoTotals = {
        contanti: row.contantiCount,
        pos: row.posCount,
        finanziato: row.finanziatoCount,
        var: row.varCount,
        nonScontrinato: row.nonScontrinatoCount,
        nonScontrinatoPos: row.nonScontrinatoPosCount,
        bonifici: row.bonificiCount,
        assegni: row.assegniCount,
        buoni: row.buoniCount,
        coupon: row.couponCount,
        altriPagamenti: row.altriPagamentiCount,
      };
      g.salesCount += row.salesCount;
      g.totaleCents += row.totaleCents;
      for (const cfg of INCASSO_ITEMS_CONFIG) {
        g.incassoCents[cfg.key] += incCents[cfg.key];
        g.counts[cfg.key] += rowCounts[cfg.key];
      }
      addDayPdv(g, row.saleDate, row.codicePos, row.nomeNegozio, row.salesCount, row.totaleCents, incCents);
    }
  } else {
    // Con ricerca testuale: filtra su `dw_sales` (flat, zero JSONB!)
    matchedSaleIdsForSearch = new Set<string>();
    const saleRows = await db
      .select()
      .from(dwSales)
      .where(
        and(
          eq(dwSales.organizationId, orgId),
          gte(dwSales.saleDate, fromYMD),
          lte(dwSales.saleDate, toYMD),
          eq(dwSales.isAnnullata, false),
        ),
      )
      .orderBy(asc(dwSales.dataVendita), asc(dwSales.bisuiteId));

    for (const s of saleRows) {
      if (!matchesPdvFilter(s.codicePos, pdvSet)) continue;
      const rsCanon = canonRs(s.ragioneSociale);
      if (normFilterRs && normalizeRsName(rsCanon || SENZA_RS) !== normFilterRs) continue;
      if (
        !matchesSearchHaystack(
          {
            codicePos: s.codicePos,
            nomeNegozio: s.nomeNegozio,
            ragioneSociale: rsCanon,
            nomeAddetto: s.nomeAddetto,
            nomeCliente: s.nomeCliente,
            bisuiteId: s.bisuiteId,
          },
          qLower,
        )
      ) {
        continue;
      }
      matchedSaleIdsForSearch.add(s.id);
      const g = ensureGroup(s.ragioneSociale);
      const incCents: IncassoTotals = {
        contanti: s.contantiCents,
        pos: s.posCents,
        finanziato: s.finanziatoCents,
        var: s.varCents,
        nonScontrinato: s.nonScontrinatoCents,
        nonScontrinatoPos: s.nonScontrinatoPosCents,
        bonifici: s.bonificiCents,
        assegni: s.assegniCents,
        buoni: s.buoniCents,
        coupon: s.couponCents,
        altriPagamenti: s.altriPagamentiCents,
      };
      g.salesCount += 1;
      g.totaleCents += s.totaleCents;
      for (const cfg of INCASSO_ITEMS_CONFIG) {
        g.incassoCents[cfg.key] += incCents[cfg.key];
        if (incCents[cfg.key] > 0) g.counts[cfg.key] += 1;
      }
      addDayPdv(g, s.saleDate || "", s.codicePos, s.nomeNegozio, 1, s.totaleCents, incCents);
    }
  }

  // ── 2. IVA RIEPILOGO + ALERTS via SQL GROUP BY su `dw_sale_items` ──
  const ivaAlerts = {
    nonStandard: { scontrini: 0, lordo: 0 },
    daVerificare: { scontrini: 0, lordo: 0 },
  };

  // Costruisce predicati SQL per PDV, RS e ricerca testuale (zero liste IN di sale_id!)
  const sqlPdvValues = filterPdvs.length > 0
    ? Array.from(new Set(filterPdvs.map((p) => (p === "N/D" ? "" : p))))
    : null;
  const pdvFilterSql = sqlPdvValues
    ? sql`AND codice_pos IN (${sql.join(sqlPdvValues.map((v) => sql`${v}`), sql`, `)})`
    : sql``;

  // Per il filtro RS, mappiamo l'RS canonica richiesta ai suoi valori grezzi presenti in DB
  const filteredRawRsValues = normFilterRs
    ? Array.from(rawRsByNormCanon.get(normFilterRs) ?? [])
    : null;
  const rsFilterEmpty = filteredRawRsValues !== null && filteredRawRsValues.length === 0;
  const rsFilterSql = filteredRawRsValues && filteredRawRsValues.length > 0
    ? sql`AND ragione_sociale IN (${sql.join(filteredRawRsValues.map((v) => sql`${v}`), sql`, `)})`
    : sql``;

  // Predicato SQL diretto per ricerca testuale (1 solo parametro LIKE + eventuali alias RS canonici),
  // evitando di espandere migliaia di `sale_id` in parametri SQL.
  const escapeLike = (s: string) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
  let searchFilterSql = sql``;
  if (qLower) {
    const likePattern = `%${escapeLike(qLower)}%`;
    const matchingCanonRawRs: string[] = [];
    for (const [normKey, rawSet] of Array.from(rawRsByNormCanon.entries())) {
      const displayRs = rsMap.get(normKey) ?? "";
      if (displayRs && displayRs.toLowerCase().includes(qLower)) {
        for (const rv of Array.from(rawSet)) matchingCanonRawRs.push(rv);
      }
    }
    const canonRsOrSql = matchingCanonRawRs.length > 0
      ? sql`OR ragione_sociale IN (${sql.join(matchingCanonRawRs.map((v) => sql`${v}`), sql`, `)})`
      : sql``;
    searchFilterSql = sql`AND (
      lower(concat_ws(' ', codice_pos, nome_negozio, ragione_sociale, nome_addetto, nome_cliente, bisuite_id::text)) LIKE ${likePattern} ESCAPE '\\'
      ${canonRsOrSql}
    )`;
  }

  const skipIva = rsFilterEmpty || (matchedSaleIdsForSearch !== null && matchedSaleIdsForSearch.size === 0);
  if (!skipIva) {
    const ivaAggRes = await db.execute(sql`
      SELECT
        ragione_sociale,
        codice_pos,
        fiscal_category,
        aliquota,
        natura_code,
        count(*)::int AS pezzi,
        coalesce(sum(imponibile_cents), 0)::bigint AS imponibile_cents,
        coalesce(sum(imposta_cents), 0)::bigint AS imposta_cents,
        coalesce(sum(lordo_cents), 0)::bigint AS lordo_cents
      FROM dw_sale_items
      WHERE organization_id = ${orgId}
        AND sale_date >= ${fromYMD}::date
        AND sale_date <= ${toYMD}::date
        AND is_annullata = false
        AND is_fiscale = true
        ${pdvFilterSql}
        ${rsFilterSql}
        ${searchFilterSql}
      GROUP BY ragione_sociale, codice_pos, fiscal_category, aliquota, natura_code
    `);

    const ensureBucket = <K,>(map: Map<K, PrimaNotaRiepilogoBucket>, k: K): PrimaNotaRiepilogoBucket => {
      let b = map.get(k);
      if (!b) {
        b = { pezzi: 0, imponibile: 0, imposta: 0, lordo: 0 };
        map.set(k, b);
      }
      return b;
    };

    const ivaAggRows = (ivaAggRes as unknown as {
      rows: Array<{
        ragione_sociale: string;
        codice_pos: string;
        fiscal_category: IvaCategoria;
        aliquota: number;
        natura_code: string | null;
        pezzi: number;
        imponibile_cents: string | number;
        imposta_cents: string | number;
        lordo_cents: string | number;
      }>;
    }).rows ?? [];

    for (const r of ivaAggRows) {
      if (!matchesPdvFilter(r.codice_pos, pdvSet)) continue;
      const rsDisplay = canonRs(r.ragione_sociale) || SENZA_RS;
      if (normFilterRs && normalizeRsName(rsDisplay) !== normFilterRs) continue;

      const g = ensureGroup(r.ragione_sociale);
      const pezzi = Number(r.pezzi ?? 0);
      const impCents = Number(r.imponibile_cents ?? 0);
      const impostaCents = Number(r.imposta_cents ?? 0);
      const lordoCents = Number(r.lordo_cents ?? 0);
      const bucket: PrimaNotaRiepilogoBucket = {
        pezzi,
        imponibile: fromCents(impCents),
        imposta: fromCents(impostaCents),
        lordo: fromCents(lordoCents),
      };

      g.ivaTotalCount += pezzi;
      g.debitoIvaCents += impostaCents;

      const matchesCatFilter =
        (!escludiZero || r.fiscal_category !== "fuori_scontrino") &&
        (ivaCategory === "all" || r.fiscal_category === ivaCategory);
      if (matchesCatFilter) g.ivaFilteredCount += pezzi;

      switch (r.fiscal_category) {
        case "standard":
          addBucket(ensureBucket(g.ivaStd, Number(r.aliquota)), bucket);
          break;
        case "non_standard":
          addBucket(ensureBucket(g.ivaNonStd, Number(r.aliquota)), bucket);
          break;
        case "natura":
          addBucket(ensureBucket(g.ivaNatura, r.natura_code || "N/D"), bucket);
          break;
        case "da_verificare":
          addBucket(g.ivaDaVer, bucket);
          break;
        case "fuori_scontrino":
          addBucket(g.ivaFuori, bucket);
          break;
      }
    }

    // Alerts: conteggio distinto scontrini per non_standard e da_verificare
    const alertRes = await db.execute(sql`
      SELECT
        ragione_sociale,
        codice_pos,
        fiscal_category,
        sale_id,
        coalesce(sum(lordo_cents), 0)::bigint AS lordo_cents
      FROM dw_sale_items
      WHERE organization_id = ${orgId}
        AND sale_date >= ${fromYMD}::date
        AND sale_date <= ${toYMD}::date
        AND is_annullata = false
        AND is_fiscale = true
        AND fiscal_category IN ('non_standard', 'da_verificare')
        ${pdvFilterSql}
        ${rsFilterSql}
        ${searchFilterSql}
      GROUP BY ragione_sociale, codice_pos, fiscal_category, sale_id
    `);
    const nonStdSet = new Set<string>();
    const daVerSet = new Set<string>();
    let nonStdLordoCents = 0;
    let daVerLordoCents = 0;
    const alertRows = (alertRes as unknown as {
      rows: Array<{
        ragione_sociale: string;
        codice_pos: string;
        fiscal_category: string;
        sale_id: string;
        lordo_cents: string | number;
      }>;
    }).rows ?? [];
    for (const r of alertRows) {
      if (!matchesPdvFilter(r.codice_pos, pdvSet)) continue;
      const rsDisplay = canonRs(r.ragione_sociale) || SENZA_RS;
      if (normFilterRs && normalizeRsName(rsDisplay) !== normFilterRs) continue;
      if (r.fiscal_category === "non_standard") {
        nonStdSet.add(r.sale_id);
        nonStdLordoCents += Number(r.lordo_cents ?? 0);
      } else if (r.fiscal_category === "da_verificare") {
        daVerSet.add(r.sale_id);
        daVerLordoCents += Number(r.lordo_cents ?? 0);
      }
    }
    ivaAlerts.nonStandard = { scontrini: nonStdSet.size, lordo: fromCents(nonStdLordoCents) };
    ivaAlerts.daVerificare = { scontrini: daVerSet.size, lordo: fromCents(daVerLordoCents) };

    // ── 3. PREVIEW ARTICOLI IVA: fino a `cap` righe PER OGNI gruppo RS canonico ──
    // Tutti i filtri (PDV, RS, categoria fiscale, ricerca) sono applicati in SQL
    // prima di `LIMIT`, garantendo che nessun PDV o RS secondaria resti mai vuota.
    const cap = Math.max(1, Math.min(500, ivaLimit));
    const baseCatConds = [
      eq(dwSaleItems.organizationId, orgId),
      gte(dwSaleItems.saleDate, fromYMD),
      lte(dwSaleItems.saleDate, toYMD),
      eq(dwSaleItems.isAnnullata, false),
      eq(dwSaleItems.isFiscale, true),
    ];
    if (escludiZero) {
      baseCatConds.push(sql`${dwSaleItems.fiscalCategory} <> 'fuori_scontrino'`);
    }
    if (ivaCategory !== "all") {
      baseCatConds.push(eq(dwSaleItems.fiscalCategory, ivaCategory));
    }
    if (sqlPdvValues) {
      baseCatConds.push(inArray(dwSaleItems.codicePos, sqlPdvValues));
    }
    if (qLower) {
      baseCatConds.push(sql`(${sql`true`} ${searchFilterSql})`);
    }

    await Promise.all(
      Array.from(groupsByNormRs.entries()).map(async ([normKey, g]) => {
        if (g.ivaFilteredCount === 0) return;
        const groupRawRs = Array.from(rawRsByNormCanon.get(normKey) ?? []);
        if (groupRawRs.length === 0) return;

        const items = await db
          .select()
          .from(dwSaleItems)
          .where(and(...baseCatConds, inArray(dwSaleItems.ragioneSociale, groupRawRs)))
          .orderBy(asc(dwSaleItems.dataVendita), asc(dwSaleItems.bisuiteId), asc(dwSaleItems.itemIndex))
          .limit(cap);

        for (const it of items) {
          const rsDisplay = canonRs(it.ragioneSociale) || SENZA_RS;
          const iso = it.dataVendita ? it.dataVendita.toISOString() : null;
          g.ivaRows.push({
            saleId: it.saleId,
            bisuiteId: it.bisuiteId,
            data: iso,
            dataMs: it.dataVendita ? it.dataVendita.getTime() : 0,
            codicePos: it.codicePos,
            nomeNegozio: it.nomeNegozio,
            ragioneSociale: rsDisplay === SENZA_RS ? "" : rsDisplay,
            nomeCliente: it.nomeCliente,
            codiceArticolo: it.codiceArticolo,
            categoria: it.categoria,
            tipologia: it.tipologia,
            descrizione: it.descrizione,
            tipo: it.tipo,
            aliquota: it.aliquota,
            aliquotaCalcolata: it.aliquotaCalcolata,
            imponibile: fromCents(it.imponibileCents),
            imposta: fromCents(it.impostaCents),
            lordo: fromCents(it.lordoCents),
            fiscalCategory: it.fiscalCategory as IvaCategoria,
            naturaCode: it.naturaCode ?? null,
          });
        }
      }),
    );
  }

  // Compila gruppi RS ordinati alfabeticamente
  const rsGroups: PrimaNotaRsGroupDto[] = Array.from(groupsByNormRs.values())
    .sort((a, b) => a.rs.localeCompare(b.rs))
    .map((g) => {
      const riepilogo: PrimaNotaIvaRiepilogo = {
        standardArr: Array.from(g.ivaStd.entries())
          .map(([aliquota, b]) => ({ aliquota, ...b }))
          .sort((a, b) => a.aliquota - b.aliquota),
        nonStandardArr: Array.from(g.ivaNonStd.entries())
          .map(([aliquota, b]) => ({ aliquota, ...b }))
          .sort((a, b) => a.aliquota - b.aliquota),
        naturaArr: Array.from(g.ivaNatura.entries())
          .map(([code, b]) => ({ code, ...b }))
          .sort((a, b) => a.code.localeCompare(b.code)),
        daVerificare: g.ivaDaVer,
        fuoriScontrino: g.ivaFuori,
      };
      const incasso = emptyIncassoTotals();
      for (const cfg of INCASSO_ITEMS_CONFIG) {
        incasso[cfg.key] = fromCents(g.incassoCents[cfg.key]);
      }
      const contabileAggRows = Array.from(g.aggByDayPdv.values()).sort(
        (a, b) => a.dataMs - b.dataMs || a.nomeNegozio.localeCompare(b.nomeNegozio),
      );
      return {
        rs: g.rs,
        salesCount: g.salesCount,
        contabileAggRows,
        contabileTotals: {
          totale: fromCents(g.totaleCents),
          incasso,
          counts: g.counts,
        },
        ivaRiepilogo: riepilogo,
        ivaTotals: computeIvaTotalsFromRiepilogo(riepilogo),
        ivaTotalCount: g.ivaTotalCount,
        ivaFilteredCount: g.ivaFilteredCount,
        ivaRows: g.ivaRows,
      };
    });

  // Globali
  const globalIncasso = emptyIncassoTotals();
  const globalCounts = emptyIncassoTotals();
  let globalTotale = 0;
  let totalSalesCount = 0;
  let ivaTotalCount = 0;
  let ivaFilteredCount = 0;

  for (const g of rsGroups) {
    totalSalesCount += g.salesCount;
    globalTotale += g.contabileTotals.totale;
    ivaTotalCount += g.ivaTotalCount;
    ivaFilteredCount += g.ivaFilteredCount;
    for (const cfg of INCASSO_ITEMS_CONFIG) {
      globalIncasso[cfg.key] += g.contabileTotals.incasso[cfg.key] || 0;
      globalCounts[cfg.key] += g.contabileTotals.counts[cfg.key] || 0;
    }
  }

  const globalIvaRiepilogo = rsGroups.length > 0
    ? mergeRiepiloghi(rsGroups.map((g) => g.ivaRiepilogo))
    : emptyRiepilogo();
  const globalIvaTotals = computeIvaTotalsFromRiepilogo(globalIvaRiepilogo);
  const bilancioIvaDebitoByRs = Array.from(groupsByNormRs.values())
    .sort((a, b) => a.rs.localeCompare(b.rs))
    .map((g) => ({ rs: g.rs, debito: fromCents(g.debitoIvaCents) }));

  return {
    pdvOptions,
    rsOptions,
    rsGroups,
    totalSalesCount,
    contabileTotals: {
      totale: globalTotale,
      incasso: globalIncasso,
      counts: globalCounts,
    },
    ivaRiepilogo: globalIvaRiepilogo,
    ivaTotals: globalIvaTotals,
    ivaAlerts,
    ivaTotalCount,
    ivaFilteredCount,
    bilancioIvaDebitoByRs,
    coverage,
  };
}

/**
 * Export on-demand delle righe IVA piatte da `dw_sale_items` (senza JSONB)
 * per i pulsanti "Esporta IVA" e "Esporta Registro Corrispettivi".
 */
export async function queryPrimaNotaIvaExportFromDw(
  params: Omit<PrimaNotaQueryParams, "ivaLimit">,
): Promise<PrimaNotaIvaRowDto[]> {
  const {
    orgId,
    fromYMD,
    toYMD,
    filterPdvs = [],
    filterRs = "all",
    search = "",
    escludiZero = true,
    ivaCategory = "all",
  } = params;

  await ensureDwRangeSynced(orgId, fromYMD, toYMD);
  const resolveRs = await cdgStorage.getRsResolver(orgId);
  const canonRs = (raw: string | null | undefined): string => {
    const trimmed = (raw ?? "").trim();
    return trimmed ? resolveRs(trimmed) : "";
  };

  const pdvSet = new Set(filterPdvs.filter(Boolean));
  const normFilterRs = filterRs && filterRs !== "all" ? normalizeRsName(filterRs) : "";
  const qLower = search.trim().toLowerCase();

  const conds = [
    eq(dwSaleItems.organizationId, orgId),
    gte(dwSaleItems.saleDate, fromYMD),
    lte(dwSaleItems.saleDate, toYMD),
    eq(dwSaleItems.isAnnullata, false),
    eq(dwSaleItems.isFiscale, true),
  ];
  if (escludiZero) {
    conds.push(sql`${dwSaleItems.fiscalCategory} <> 'fuori_scontrino'`);
  }
  if (ivaCategory !== "all") {
    conds.push(eq(dwSaleItems.fiscalCategory, ivaCategory));
  }

  const rows = await db
    .select()
    .from(dwSaleItems)
    .where(and(...conds))
    .orderBy(asc(dwSaleItems.dataVendita), asc(dwSaleItems.bisuiteId), asc(dwSaleItems.itemIndex));

  const out: PrimaNotaIvaRowDto[] = [];
  for (const it of rows) {
    if (!matchesPdvFilter(it.codicePos, pdvSet)) continue;
    const rsCanon = canonRs(it.ragioneSociale);
    if (normFilterRs && normalizeRsName(rsCanon || SENZA_RS) !== normFilterRs) continue;
    if (
      qLower &&
      !matchesSearchHaystack(
        {
          codicePos: it.codicePos,
          nomeNegozio: it.nomeNegozio,
          ragioneSociale: rsCanon,
          nomeAddetto: it.nomeAddetto,
          nomeCliente: it.nomeCliente,
          bisuiteId: it.bisuiteId,
        },
        qLower,
      )
    ) {
      continue;
    }
    out.push({
      saleId: it.saleId,
      bisuiteId: it.bisuiteId,
      data: it.dataVendita ? it.dataVendita.toISOString() : null,
      dataMs: it.dataVendita ? it.dataVendita.getTime() : 0,
      codicePos: it.codicePos,
      nomeNegozio: it.nomeNegozio,
      ragioneSociale: rsCanon,
      nomeCliente: it.nomeCliente,
      codiceArticolo: it.codiceArticolo,
      categoria: it.categoria,
      tipologia: it.tipologia,
      descrizione: it.descrizione,
      tipo: it.tipo,
      aliquota: it.aliquota,
      aliquotaCalcolata: it.aliquotaCalcolata,
      imponibile: fromCents(it.imponibileCents),
      imposta: fromCents(it.impostaCents),
      lordo: fromCents(it.lordoCents),
      fiscalCategory: it.fiscalCategory as IvaCategoria,
      naturaCode: it.naturaCode ?? null,
    });
  }
  return out;
}
