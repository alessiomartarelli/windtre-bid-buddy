import { and, asc, desc, eq, gte, gt, inArray, lte, sql, type SQL } from "drizzle-orm";
import { db } from "./db";
import {
  bisuiteSales,
  bisuiteSyncMonths,
  dwDailySummary,
  dwSaleDetails,
  dwSaleItems,
  dwSales,
  type BisuiteSyncMonth,
  type DwDailySummary,
  type DwSale,
  type DwSaleItem,
} from "@shared/schema";
import {
  buildDwSaleDetail,
  extractDwSaleAndItems,
  fromCents,
  isMonthEligibleToClose,
  saleDateYmd,
  type DwSourceSale,
  type ExtractedDwSale,
  type ExtractedDwSaleItem,
} from "@shared/bisuiteDataWarehouse";

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

function italianTodayYmdNow(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Ricostruisce `dw_daily_summary` SOLO per le date `sale_date` toccate
 * di una specifica organizzazione (aggiornamento incrementale a delta).
 */
export async function rebuildDwDailySummaryForDates(
  tx: DbOrTx,
  orgId: string,
  dates: Iterable<string>,
): Promise<number> {
  const uniqueDates = Array.from(
    new Set(Array.from(dates).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))),
  );
  if (uniqueDates.length === 0) return 0;

  const CHUNK = 200;
  for (let i = 0; i < uniqueDates.length; i += CHUNK) {
    const slice = uniqueDates.slice(i, i + CHUNK);
    const dateLiterals = sql.join(
      slice.map((d) => sql`${d}::date`),
      sql`, `,
    );

    await tx
      .delete(dwDailySummary)
      .where(
        and(
          eq(dwDailySummary.organizationId, orgId),
          sql`${dwDailySummary.saleDate} IN (${dateLiterals})`,
        ),
      );

    await tx.execute(sql`
      INSERT INTO dw_daily_summary (
        organization_id,
        sale_date,
        codice_pos,
        nome_negozio,
        ragione_sociale,
        sales_count,
        totale_cents,
        contanti_cents,
        pos_cents,
        finanziato_cents,
        var_cents,
        non_scontrinato_cents,
        non_scontrinato_pos_cents,
        bonifici_cents,
        assegni_cents,
        buoni_cents,
        coupon_cents,
        altri_pagamenti_cents,
        contanti_count,
        pos_count,
        finanziato_count,
        var_count,
        non_scontrinato_count,
        non_scontrinato_pos_count,
        bonifici_count,
        assegni_count,
        buoni_count,
        coupon_count,
        altri_pagamenti_count,
        iva_pezzi_count,
        iva_imponibile_cents,
        iva_imposta_cents,
        iva_lordo_cents,
        updated_at
      )
      WITH iva_per_sale AS (
        SELECT
          sale_id,
          count(*)::int AS iva_pezzi_count,
          coalesce(sum(imponibile_cents), 0)::int AS iva_imponibile_cents,
          coalesce(sum(imposta_cents), 0)::int AS iva_imposta_cents,
          coalesce(sum(lordo_cents), 0)::int AS iva_lordo_cents
        FROM dw_sale_items
        WHERE organization_id = ${orgId}
          AND sale_date IN (${dateLiterals})
          AND is_annullata = false
          AND is_fiscale = true
          AND fiscal_category NOT IN ('da_verificare', 'fuori_scontrino')
        GROUP BY sale_id
      )
      SELECT
        s.organization_id,
        s.sale_date,
        s.codice_pos,
        s.nome_negozio,
        s.ragione_sociale,
        count(*)::int AS sales_count,
        coalesce(sum(s.totale_cents), 0)::int AS totale_cents,
        coalesce(sum(s.contanti_cents), 0)::int AS contanti_cents,
        coalesce(sum(s.pos_cents), 0)::int AS pos_cents,
        coalesce(sum(s.finanziato_cents), 0)::int AS finanziato_cents,
        coalesce(sum(s.var_cents), 0)::int AS var_cents,
        coalesce(sum(s.non_scontrinato_cents), 0)::int AS non_scontrinato_cents,
        coalesce(sum(s.non_scontrinato_pos_cents), 0)::int AS non_scontrinato_pos_cents,
        coalesce(sum(s.bonifici_cents), 0)::int AS bonifici_cents,
        coalesce(sum(s.assegni_cents), 0)::int AS assegni_cents,
        coalesce(sum(s.buoni_cents), 0)::int AS buoni_cents,
        coalesce(sum(s.coupon_cents), 0)::int AS coupon_cents,
        coalesce(sum(s.altri_pagamenti_cents), 0)::int AS altri_pagamenti_cents,
        count(*) FILTER (WHERE s.contanti_cents > 0)::int AS contanti_count,
        count(*) FILTER (WHERE s.pos_cents > 0)::int AS pos_count,
        count(*) FILTER (WHERE s.finanziato_cents > 0)::int AS finanziato_count,
        count(*) FILTER (WHERE s.var_cents > 0)::int AS var_count,
        count(*) FILTER (WHERE s.non_scontrinato_cents > 0)::int AS non_scontrinato_count,
        count(*) FILTER (WHERE s.non_scontrinato_pos_cents > 0)::int AS non_scontrinato_pos_count,
        count(*) FILTER (WHERE s.bonifici_cents > 0)::int AS bonifici_count,
        count(*) FILTER (WHERE s.assegni_cents > 0)::int AS assegni_count,
        count(*) FILTER (WHERE s.buoni_cents > 0)::int AS buoni_count,
        count(*) FILTER (WHERE s.coupon_cents > 0)::int AS coupon_count,
        count(*) FILTER (WHERE s.altri_pagamenti_cents > 0)::int AS altri_pagamenti_count,
        coalesce(sum(i.iva_pezzi_count), 0)::int AS iva_pezzi_count,
        coalesce(sum(i.iva_imponibile_cents), 0)::int AS iva_imponibile_cents,
        coalesce(sum(i.iva_imposta_cents), 0)::int AS iva_imposta_cents,
        coalesce(sum(i.iva_lordo_cents), 0)::int AS iva_lordo_cents,
        now() AS updated_at
      FROM dw_sales s
      LEFT JOIN iva_per_sale i ON i.sale_id = s.id
      WHERE s.organization_id = ${orgId}
        AND s.sale_date IN (${dateLiterals})
        AND s.is_annullata = false
      GROUP BY s.organization_id, s.sale_date, s.codice_pos, s.nome_negozio, s.ragione_sociale
    `);
  }

  return uniqueDates.length;
}

/**
 * Aggiorna in modo transazionale e incrementale `dw_sales`, `dw_sale_items`
 * e `dw_daily_summary` per un lotto di vendite appena inserite o aggiornate
 * in `bisuite_sales`.
 */
export async function syncDwForSales(
  sales: DwSourceSale[],
): Promise<{ salesSynced: number; itemsSynced: number; daysRebuilt: number }> {
  if (sales.length === 0) {
    return { salesSynced: 0, itemsSynced: 0, daysRebuilt: 0 };
  }

  const dwSalesRows: ExtractedDwSale[] = [];
  const dwItemsRows: ExtractedDwSaleItem[] = [];
  const dwDetailRows: Array<typeof dwSaleDetails.$inferInsert> = [];
  const affectedDatesByOrg = new Map<string, Set<string>>();

  const addDate = (orgId: string, d: string | null) => {
    if (!d) return;
    let set = affectedDatesByOrg.get(orgId);
    if (!set) {
      set = new Set();
      affectedDatesByOrg.set(orgId, set);
    }
    set.add(d);
  };

  for (const s of sales) {
    const { dwSale, dwItems } = extractDwSaleAndItems(s);
    dwSalesRows.push(dwSale);
    dwDetailRows.push({ saleId: s.id, organizationId: s.organizationId, dettaglio: buildDwSaleDetail(s.rawData) });
    for (const it of dwItems) dwItemsRows.push(it);
    addDate(dwSale.organizationId, dwSale.saleDate);
  }

  const allSaleIds = dwSalesRows.map((r) => r.id);
  let daysRebuilt = 0;

  await db.transaction(async (tx) => {
    // 1. Cattura eventuali date precedenti (se una vendita ha cambiato dataVendita)
    const ID_CHUNK = 500;
    for (let i = 0; i < allSaleIds.length; i += ID_CHUNK) {
      const idSlice = allSaleIds.slice(i, i + ID_CHUNK);
      const prevRows = await tx
        .select({
          organizationId: dwSales.organizationId,
          saleDate: dwSales.saleDate,
        })
        .from(dwSales)
        .where(inArray(dwSales.id, idSlice));
      for (const p of prevRows) {
        addDate(p.organizationId, p.saleDate);
      }
    }

    // 2. Upsert `dw_sales` in batch
    const SALE_BATCH = 300;
    for (let i = 0; i < dwSalesRows.length; i += SALE_BATCH) {
      const slice = dwSalesRows.slice(i, i + SALE_BATCH);
      await tx
        .insert(dwSales)
        .values(slice)
        .onConflictDoUpdate({
          target: dwSales.id,
          set: {
            bisuiteId: sql`excluded.bisuite_id`,
            saleDate: sql`excluded.sale_date`,
            dataVendita: sql`excluded.data_vendita`,
            codicePos: sql`excluded.codice_pos`,
            nomeNegozio: sql`excluded.nome_negozio`,
            ragioneSociale: sql`excluded.ragione_sociale`,
            nomeAddetto: sql`excluded.nome_addetto`,
            nomeCliente: sql`excluded.nome_cliente`,
            matricolaFiscale: sql`excluded.matricola_fiscale`,
            stato: sql`excluded.stato`,
            isAnnullata: sql`excluded.is_annullata`,
            totaleCents: sql`excluded.totale_cents`,
            contantiCents: sql`excluded.contanti_cents`,
            posCents: sql`excluded.pos_cents`,
            finanziatoCents: sql`excluded.finanziato_cents`,
            varCents: sql`excluded.var_cents`,
            nonScontrinatoCents: sql`excluded.non_scontrinato_cents`,
            nonScontrinatoPosCents: sql`excluded.non_scontrinato_pos_cents`,
            bonificiCents: sql`excluded.bonifici_cents`,
            assegniCents: sql`excluded.assegni_cents`,
            buoniCents: sql`excluded.buoni_cents`,
            couponCents: sql`excluded.coupon_cents`,
            altriPagamentiCents: sql`excluded.altri_pagamenti_cents`,
            updatedAt: sql`now()`,
          },
        });
    }

    for (let i = 0; i < dwDetailRows.length; i += SALE_BATCH) {
      await tx
        .insert(dwSaleDetails)
        .values(dwDetailRows.slice(i, i + SALE_BATCH))
        .onConflictDoUpdate({
          target: dwSaleDetails.saleId,
          set: { dettaglio: sql`excluded.dettaglio` },
        });
    }

    // 3. Sostituisce `dw_sale_items` solo per le `saleId` del delta
    for (let i = 0; i < allSaleIds.length; i += ID_CHUNK) {
      const idSlice = allSaleIds.slice(i, i + ID_CHUNK);
      await tx.delete(dwSaleItems).where(inArray(dwSaleItems.saleId, idSlice));
    }

    const ITEM_BATCH = 300;
    for (let i = 0; i < dwItemsRows.length; i += ITEM_BATCH) {
      const slice = dwItemsRows.slice(i, i + ITEM_BATCH);
      await tx.insert(dwSaleItems).values(slice);
    }

    // 4. Ricostruisce `dw_daily_summary` solo per le date toccate
    for (const [orgId, dates] of Array.from(affectedDatesByOrg.entries())) {
      daysRebuilt += await rebuildDwDailySummaryForDates(tx, orgId, dates);
    }
  });

  return {
    salesSynced: dwSalesRows.length,
    itemsSynced: dwItemsRows.length,
    daysRebuilt,
  };
}

/**
 * Aggiorna `dw_daily_summary` dopo l'eliminazione di vendite da `bisuite_sales`
 * (`dw_sales` e `dw_sale_items` si puliscono automaticamente via FK ON DELETE CASCADE).
 */
export async function syncDwAfterDeletedDates(
  orgId: string,
  deletedDates: Array<Date | string | null | undefined>,
): Promise<number> {
  const ymds = deletedDates
    .map((d) => saleDateYmd(d))
    .filter((d): d is string => d !== null);
  if (ymds.length === 0) return 0;
  return await db.transaction((tx) => rebuildDwDailySummaryForDates(tx, orgId, ymds));
}

/**
 * Restituisce l'insieme dei mesi `YYYY-MM` già marcati come `closed` per `orgId`.
 */
export async function getClosedSyncMonths(orgId: string): Promise<Set<string>> {
  const rows = await db
    .select({ yearMonth: bisuiteSyncMonths.yearMonth })
    .from(bisuiteSyncMonths)
    .where(
      and(
        eq(bisuiteSyncMonths.organizationId, orgId),
        eq(bisuiteSyncMonths.status, "closed"),
      ),
    );
  return new Set(rows.map((r) => r.yearMonth));
}

/**
 * Aggiorna la tabella `bisuite_sync_months` dopo il sync riuscito di un chunk mensile.
 * Promuove il mese a `closed` solo se il chunk copre l'intero mese ed è un mese
 * storico chiuso (strettamente precedente al mese italiano corrente).
 */
export async function recordSyncMonthCoverage(
  orgId: string,
  yearMonth: string,
  opts: {
    isFullMonth: boolean;
    salesCount: number;
    italianTodayYMD?: string;
  },
): Promise<"closed" | "open"> {
  const today = opts.italianTodayYMD ?? italianTodayYmdNow();
  const shouldClose = opts.isFullMonth && isMonthEligibleToClose(yearMonth, today);
  const status: "closed" | "open" = shouldClose ? "closed" : "open";

  await db
    .insert(bisuiteSyncMonths)
    .values({
      organizationId: orgId,
      yearMonth,
      status,
      salesCount: opts.salesCount,
      lastSyncedAt: new Date(),
      closedAt: shouldClose ? new Date() : null,
    })
    .onConflictDoUpdate({
      target: [bisuiteSyncMonths.organizationId, bisuiteSyncMonths.yearMonth],
      set: {
        status: shouldClose
          ? sql`'closed'`
          : sql`CASE WHEN ${bisuiteSyncMonths.status} = 'closed' THEN 'closed' ELSE 'open' END`,
        salesCount: opts.salesCount,
        lastSyncedAt: sql`now()`,
        closedAt: shouldClose
          ? sql`COALESCE(${bisuiteSyncMonths.closedAt}, now())`
          : bisuiteSyncMonths.closedAt,
      },
    });

  return status;
}

export async function listSyncMonths(orgId: string): Promise<BisuiteSyncMonth[]> {
  return await db
    .select()
    .from(bisuiteSyncMonths)
    .where(eq(bisuiteSyncMonths.organizationId, orgId))
    .orderBy(asc(bisuiteSyncMonths.yearMonth));
}

/**
 * Backfill idempotente e paginato a bassa RAM per popolare il Data Warehouse
 * dallo storico già salvato in `bisuite_sales` di una singola organizzazione.
 * Usa keyset pagination (`id > lastId ORDER BY id LIMIT batchSize`) per non
 * caricare mai l'intera tabella in memoria.
 */
export async function backfillDwForOrg(
  orgId: string,
  opts?: {
    batchSize?: number;
    markClosedHistoricalMonths?: boolean;
    italianTodayYMD?: string;
  },
): Promise<{
  orgId: string;
  salesProcessed: number;
  itemsProcessed: number;
  daysRebuilt: number;
  closedMonthsMarked: string[];
}> {
  const batchSize = Math.max(50, Math.min(2000, opts?.batchSize ?? 400));
  const today = opts?.italianTodayYMD ?? italianTodayYmdNow();
  const markClosed = opts?.markClosedHistoricalMonths !== false;

  let lastId = "";
  let salesProcessed = 0;
  let itemsProcessed = 0;
  let daysRebuilt = 0;

  while (true) {
    const conds = [eq(bisuiteSales.organizationId, orgId)];
    if (lastId) conds.push(gt(bisuiteSales.id, lastId));

    const batch = await db
      .select()
      .from(bisuiteSales)
      .where(and(...conds))
      .orderBy(asc(bisuiteSales.id))
      .limit(batchSize);

    if (batch.length === 0) break;
    lastId = batch[batch.length - 1].id;

    const r = await syncDwForSales(batch);
    salesProcessed += r.salesSynced;
    itemsProcessed += r.itemsSynced;
    daysRebuilt += r.daysRebuilt;

    if (batch.length < batchSize) break;
  }

  const closedMonthsMarked: string[] = [];
  if (markClosed) {
    const monthStats = await db.execute(sql`
      SELECT
        to_char(sale_date, 'YYYY-MM') AS ym,
        count(*)::int AS cnt
      FROM dw_sales
      WHERE organization_id = ${orgId}
        AND sale_date IS NOT NULL
      GROUP BY 1
      ORDER BY 1
    `);
    const rows = (monthStats as unknown as { rows: Array<{ ym: string; cnt: number }> }).rows ?? [];
    for (const row of rows) {
      if (!row.ym) continue;
      if (isMonthEligibleToClose(row.ym, today)) {
        await recordSyncMonthCoverage(orgId, row.ym, {
          isFullMonth: true,
          salesCount: Number(row.cnt ?? 0),
          italianTodayYMD: today,
        });
        closedMonthsMarked.push(row.ym);
      } else {
        await recordSyncMonthCoverage(orgId, row.ym, {
          isFullMonth: false,
          salesCount: Number(row.cnt ?? 0),
          italianTodayYMD: today,
        });
      }
    }
  }

  return {
    orgId,
    salesProcessed,
    itemsProcessed,
    daysRebuilt,
    closedMonthsMarked,
  };
}

const rangeSyncQueue = new Map<string, Promise<unknown>>();

/** Vendita `s` senza testata DW o, con `withDetails`, senza proiezione aggiornata. */
function dwPendingCondition(withDetails?: boolean) {
  return withDetails
    ? sql`(NOT EXISTS (SELECT 1 FROM dw_sale_details x WHERE x.sale_id = s.id)
           OR NOT EXISTS (SELECT 1 FROM dw_sales d WHERE d.id = s.id
                          AND (s.fetched_at IS NULL OR d.updated_at >= s.fetched_at)))`
    : sql`NOT EXISTS (SELECT 1 FROM dw_sales d WHERE d.id = s.id)`;
}

/**
 * Sincronizza a batch di 400 le vendite dell'org ancora da preparare,
 * eventualmente ristrette da `scope`. Le chiamate della stessa org sono
 * serializzate per non riscrivere in parallelo le stesse righe.
 */
function syncPendingDwSales(orgId: string, scope: SQL, withDetails?: boolean): Promise<number> {
  const run = async () => {
    const BATCH = 400;
    let lastId = "";
    let synced = 0;
    while (true) {
      const res = await db.execute(sql`
        SELECT s.id
        FROM bisuite_sales s
        WHERE s.organization_id = ${orgId}
          AND ${scope}
          AND s.id > ${lastId}
          AND ${dwPendingCondition(withDetails)}
        ORDER BY s.id ASC
        LIMIT ${BATCH}
      `);
      const ids = (res as unknown as { rows: Array<{ id: string }> }).rows.map((r) => r.id);
      if (ids.length === 0) break;
      lastId = ids[ids.length - 1];
      const batch = await db.select().from(bisuiteSales).where(inArray(bisuiteSales.id, ids));
      await syncDwForSales(batch);
      synced += batch.length;
      if (ids.length < BATCH) break;
    }
    return synced;
  };
  const next = (rangeSyncQueue.get(orgId) ?? Promise.resolve()).then(run, run);
  rangeSyncQueue.set(orgId, next);
  return next;
}

/**
 * Auto-riallineamento on-demand del range `[fromYMD..toYMD]` (es. sync DW
 * fallito). Con `withDetails` rigenera anche le vendite senza proiezione
 * leggera o più vecchie dell'ultimo fetch.
 */
export async function ensureDwRangeSynced(
  orgId: string,
  fromYMD: string,
  toYMD: string,
  opts?: { withDetails?: boolean },
): Promise<number> {
  return syncPendingDwSales(
    orgId,
    sql`s.data_vendita >= ${fromYMD}::date AND s.data_vendita < ${toYMD}::date + 1`,
    opts?.withDetails,
  );
}

/**
 * Prepara al rilascio tutto lo storico dell'org (anche vendite senza data):
 * solo righe mancanti o vecchie, quindi ripetibile. A differenza di
 * `backfillDwForOrg` non marca mai i mesi come chiusi.
 */
export async function prepareDwHistory(orgId: string): Promise<number> {
  return syncPendingDwSales(orgId, sql`TRUE`, true);
}

/** Vendite ancora senza proiezione aggiornata, per organizzazione (sola lettura). */
export async function countDwPendingSales(
  orgId?: string,
): Promise<Array<{ orgId: string; pending: number }>> {
  const res = await db.execute(sql`
    SELECT s.organization_id AS "orgId", count(*)::int AS pending
    FROM bisuite_sales s
    WHERE ${orgId ? sql`s.organization_id = ${orgId}` : sql`TRUE`}
      AND ${dwPendingCondition(true)}
    GROUP BY 1
    ORDER BY 1
  `);
  return (res as unknown as { rows: Array<{ orgId: string; pending: number }> }).rows;
}

/**
 * Elenco vendite per la pagina Vendite BiSuite: testata da `dw_sales` e
 * proiezione leggera da `dw_sale_details`, mai `raw_data`. Di `bisuite_sales`
 * legge solo le due colonne scalari non replicate nel DW.
 * `addetti`: null = nessun filtro; lista vuota = nessuna vendita (operatore).
 */
export async function listDwSalesForVendite(
  orgId: string,
  fromYMD: string,
  toYMD: string,
  opts: { includeAnnullate: boolean; addetti: string[] | null },
) {
  if (opts.addetti && opts.addetti.length === 0) return [];
  await ensureDwRangeSynced(orgId, fromYMD, toYMD, { withDetails: true });
  const conds = [
    eq(dwSales.organizationId, orgId),
    gte(dwSales.saleDate, fromYMD),
    lte(dwSales.saleDate, toYMD),
  ];
  if (!opts.includeAnnullate) conds.push(eq(dwSales.isAnnullata, false));
  if (opts.addetti) conds.push(inArray(sql`lower(${dwSales.nomeAddetto})`, opts.addetti));
  const rows = await db
    .select({
      id: dwSales.id,
      organizationId: dwSales.organizationId,
      bisuiteId: dwSales.bisuiteId,
      dataVendita: dwSales.dataVendita,
      codicePos: dwSales.codicePos,
      nomeNegozio: dwSales.nomeNegozio,
      ragioneSociale: dwSales.ragioneSociale,
      nomeAddetto: dwSales.nomeAddetto,
      nomeCliente: dwSales.nomeCliente,
      totaleCents: dwSales.totaleCents,
      stato: dwSales.stato,
      categorieArticoli: bisuiteSales.categorieArticoli,
      fetchedAt: bisuiteSales.fetchedAt,
      rawData: dwSaleDetails.dettaglio,
    })
    .from(dwSales)
    .innerJoin(bisuiteSales, eq(bisuiteSales.id, dwSales.id))
    .innerJoin(dwSaleDetails, eq(dwSaleDetails.saleId, dwSales.id))
    .where(and(...conds))
    .orderBy(desc(dwSales.dataVendita), desc(dwSales.bisuiteId));
  return rows.map(({ totaleCents, ...r }) => ({ ...r, totale: fromCents(totaleCents).toFixed(2) }));
}

/**
 * Query analitiche in sola lettura direttamente sul Data Warehouse (zero `raw_data` JSONB),
 * sempre isolate per `organization_id`.
 */
export async function getDwDailySummary(
  orgId: string,
  fromYMD?: string,
  toYMD?: string,
): Promise<DwDailySummary[]> {
  const conds = [eq(dwDailySummary.organizationId, orgId)];
  if (fromYMD) conds.push(gte(dwDailySummary.saleDate, fromYMD));
  if (toYMD) conds.push(lte(dwDailySummary.saleDate, toYMD));
  return await db
    .select()
    .from(dwDailySummary)
    .where(and(...conds))
    .orderBy(asc(dwDailySummary.saleDate), asc(dwDailySummary.codicePos));
}

export async function getDwSales(
  orgId: string,
  fromYMD?: string,
  toYMD?: string,
  includeAnnullate: boolean = false,
): Promise<DwSale[]> {
  const conds = [eq(dwSales.organizationId, orgId)];
  if (fromYMD) conds.push(gte(dwSales.saleDate, fromYMD));
  if (toYMD) conds.push(lte(dwSales.saleDate, toYMD));
  if (!includeAnnullate) conds.push(eq(dwSales.isAnnullata, false));
  return await db
    .select()
    .from(dwSales)
    .where(and(...conds))
    .orderBy(asc(dwSales.dataVendita), asc(dwSales.bisuiteId));
}

export async function getDwSaleItems(
  orgId: string,
  fromYMD?: string,
  toYMD?: string,
  opts?: { fiscalOnly?: boolean; includeAnnullate?: boolean },
): Promise<DwSaleItem[]> {
  const conds = [eq(dwSaleItems.organizationId, orgId)];
  if (fromYMD) conds.push(gte(dwSaleItems.saleDate, fromYMD));
  if (toYMD) conds.push(lte(dwSaleItems.saleDate, toYMD));
  if (opts?.fiscalOnly) conds.push(eq(dwSaleItems.isFiscale, true));
  if (!opts?.includeAnnullate) conds.push(eq(dwSaleItems.isAnnullata, false));
  return await db
    .select()
    .from(dwSaleItems)
    .where(and(...conds))
    .orderBy(asc(dwSaleItems.dataVendita), asc(dwSaleItems.bisuiteId), asc(dwSaleItems.itemIndex));
}

export async function getDwCoverage(orgId: string): Promise<{
  sourceSalesCount: number;
  dwSalesCount: number;
  dwItemsCount: number;
  dwSummaryDaysCount: number;
  syncMonths: BisuiteSyncMonth[];
}> {
  const countsRes = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM bisuite_sales WHERE organization_id = ${orgId}) AS source_sales_count,
      (SELECT count(*)::int FROM dw_sales WHERE organization_id = ${orgId}) AS dw_sales_count,
      (SELECT count(*)::int FROM dw_sale_items WHERE organization_id = ${orgId}) AS dw_items_count,
      (SELECT count(DISTINCT sale_date)::int FROM dw_daily_summary WHERE organization_id = ${orgId}) AS dw_summary_days_count
  `);
  const row = ((countsRes as unknown as { rows: Array<Record<string, unknown>> }).rows ?? [])[0] ?? {};
  const syncMonths = await listSyncMonths(orgId);
  return {
    sourceSalesCount: Number(row.source_sales_count ?? 0),
    dwSalesCount: Number(row.dw_sales_count ?? 0),
    dwItemsCount: Number(row.dw_items_count ?? 0),
    dwSummaryDaysCount: Number(row.dw_summary_days_count ?? 0),
    syncMonths,
  };
}
