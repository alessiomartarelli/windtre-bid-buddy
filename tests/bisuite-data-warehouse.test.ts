import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../server/db";
import { storage } from "../server/storage";
import {
  bisuiteSales,
  bisuiteSyncMonths,
  dwDailySummary,
  dwSaleItems,
  dwSales,
  organizations,
} from "../shared/schema";
import {
  extractDwSaleAndItems,
  isFullMonthChunk,
  isMonthEligibleToClose,
  planMonthlySyncChunks,
  toCents,
} from "../shared/bisuiteDataWarehouse";
import { classifyIvaArticolo, computeIncassoTotals, isArticoloFiscale } from "../shared/incassoUtils";
import {
  backfillDwForOrg,
  countDwPendingSales,
  prepareDwHistory,
  getClosedSyncMonths,
  getDwCoverage,
  getDwDailySummary,
  getDwSaleItems,
  getDwSales,
  recordSyncMonthCoverage,
} from "../server/bisuiteDataWarehouse";
import { buildMonthlyChunks, runBisuiteFetchForOrg } from "../server/bisuiteFetch";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
}

async function createTempOrg(name: string): Promise<string> {
  const [org] = await db.insert(organizations).values({ name }).returning({ id: organizations.id });
  return org.id;
}

async function deleteTempOrg(orgId: string): Promise<void> {
  await storage.deleteBisuiteSalesByOrg(orgId).catch(() => {});
  await db.delete(organizations).where(eq(organizations.id, orgId)).catch(() => {});
}

// ---------------------------------------------------------------------------
// 1. PURE UNIT TESTS: extraction & closed-month planning
// ---------------------------------------------------------------------------
test("extractDwSaleAndItems matches Prima Nota incasso and IVA classification", () => {
  const rawData = {
    matricolaFiscale: "MF-00123",
    pagamento: {
      contanti: "50.00",
      pagamentiElettronici: "122.00",
      bonifici: "10.50",
    },
    articoli: [
      {
        tipo: "P",
        codiceArticolo: "ACC-01",
        categoria: { nome: "ACCESSORI" },
        tipologia: { nome: "COVER" },
        descrizione: "Cover Silicone",
        dettaglio: {
          importoScontrino: "122.00",
          importoImponibile: "100.00",
          importoFinanziato: "30.00",
        },
      },
      {
        tipo: "S",
        codice: "SRV-01",
        categoria: { nome: "SERVIZI" },
        tipologia: { nome: "SETUP" },
        descrizione: "Configurazione",
        dettaglio: {
          importoScontrino: "50.00",
          importoImponibile: "50.00",
          natura: "N4",
          importoCredito: "15.00",
        },
      },
      {
        tipo: "C",
        codice: "SIM-01",
        categoria: { nome: "TELEFONIA" },
        tipologia: { nome: "NUOVA ATTIVAZIONE" },
        descrizione: "MIA 5G",
        iccid: "8939880000001234567",
        dettaglio: { importoScontrino: "0", importoImponibile: "0" },
      },
    ],
  };

  const { dwSale, dwItems } = extractDwSaleAndItems({
    id: "sale-1",
    organizationId: "org-1",
    bisuiteId: 1001,
    dataVendita: new Date("2025-06-15T14:30:00.000Z"),
    codicePos: "POS01",
    nomeNegozio: "Store Milano",
    ragioneSociale: "Retail Srl",
    nomeAddetto: "Mario Rossi",
    nomeCliente: "Luca Verdi",
    totale: "182.50",
    stato: "COMPLETATA",
    rawData,
  });

  const expectedIncasso = computeIncassoTotals([{ rawData }]);
  assert.equal(dwSale.saleDate, "2025-06-15");
  assert.equal(dwSale.matricolaFiscale, "MF-00123");
  assert.equal(dwSale.isAnnullata, false);
  assert.equal(dwSale.totaleCents, 18250);
  assert.equal(dwSale.contantiCents, toCents(expectedIncasso.contanti));
  assert.equal(dwSale.posCents, toCents(expectedIncasso.pos));
  assert.equal(dwSale.bonificiCents, toCents(expectedIncasso.bonifici));
  assert.equal(dwSale.finanziatoCents, toCents(expectedIncasso.finanziato));
  assert.equal(dwSale.varCents, toCents(expectedIncasso.var));

  assert.equal(dwItems.length, 3);
  assert.equal(dwItems[0].isFiscale, true);
  assert.equal(dwItems[0].fiscalCategory, "standard");
  assert.equal(dwItems[0].aliquota, 22);
  assert.equal(dwItems[0].imponibileCents, 10000);
  assert.equal(dwItems[0].impostaCents, 2200);
  assert.equal(dwItems[0].lordoCents, 12200);

  assert.equal(dwItems[1].isFiscale, true);
  assert.equal(dwItems[1].fiscalCategory, "natura");
  assert.equal(dwItems[1].naturaCode, "N4");
  assert.equal(dwItems[1].imponibileCents, 5000);
  assert.equal(dwItems[1].impostaCents, 0);

  assert.equal(dwItems[2].isFiscale, false);
  assert.equal(dwItems[2].tipo, "C");
  assert.equal(dwItems[2].iccid, "8939880000001234567");
});

test("planMonthlySyncChunks skips closed historical months unless forced, always fetches current month", () => {
  const chunks = buildMonthlyChunks("2025-11-01", "2026-01-31");
  const closed = new Set(["2025-11", "2025-12", "2026-01"]);

  // Today is 2026-01-15: 2025-11 and 2025-12 are closed historical months; 2026-01 is current (open!)
  const normal = planMonthlySyncChunks(chunks, closed, {
    force: false,
    italianTodayYMD: "2026-01-15",
  });
  assert.deepEqual(normal.skippedMonths, ["2025-11", "2025-12"]);
  assert.equal(normal.toFetch.length, 1);
  assert.equal(normal.toFetch[0].from, "2026-01-01");

  // Force re-fetches every chunk
  const forced = planMonthlySyncChunks(chunks, closed, {
    force: true,
    italianTodayYMD: "2026-01-15",
  });
  assert.deepEqual(forced.skippedMonths, []);
  assert.equal(forced.toFetch.length, 3);

  assert.equal(isMonthEligibleToClose("2025-12", "2026-01-15"), true);
  assert.equal(isMonthEligibleToClose("2026-01", "2026-01-15"), false);
  assert.equal(isFullMonthChunk({ from: "2025-02-01", to: "2025-02-28" }, "2025-02"), true);
  assert.equal(isFullMonthChunk({ from: "2025-02-01", to: "2025-02-15" }, "2025-02"), false);
});

// ---------------------------------------------------------------------------
// 2. DB-BACKED INTEGRATION TESTS: delta upsert/update/delete, isolation, backfill
// ---------------------------------------------------------------------------
test("incremental delta sync updates dw_sales, dw_sale_items, dw_daily_summary on insert/update/reconcile and isolates orgs", async () => {
  const orgA = await createTempOrg(uid("dw_org_a"));
  const orgB = await createTempOrg(uid("dw_org_b"));
  try {
    const saleA1Raw = {
      pagamento: { contanti: "122.00", pagamentiElettronici: "0" },
      articoli: [
        {
          tipo: "P",
          codiceArticolo: "P1",
          categoria: { nome: "ACCESSORI" },
          descrizione: "Caricatore",
          dettaglio: { importoScontrino: "122.00", importoImponibile: "100.00" },
        },
      ],
    };
    const saleA2Raw = {
      pagamento: { contanti: "0", pagamentiElettronici: "61.00" },
      articoli: [
        {
          tipo: "S",
          codiceArticolo: "S1",
          categoria: { nome: "SERVIZI" },
          descrizione: "Pellicola",
          dettaglio: { importoScontrino: "61.00", importoImponibile: "50.00" },
        },
      ],
    };
    const saleB1Raw = {
      pagamento: { contanti: "244.00" },
      articoli: [
        {
          tipo: "P",
          codiceArticolo: "B1",
          categoria: { nome: "ACCESSORI" },
          descrizione: "Cuffie",
          dettaglio: { importoScontrino: "244.00", importoImponibile: "200.00" },
        },
      ],
    };

    // 1. Insert delta for Org A and Org B
    await storage.upsertBisuiteSales([
      {
        organizationId: orgA,
        bisuiteId: 5001,
        dataVendita: new Date("2025-03-10T10:00:00.000Z"),
        codicePos: "POSA",
        nomeNegozio: "Negozio A",
        ragioneSociale: "Azienda A",
        nomeAddetto: "Addetto 1",
        nomeCliente: "Cliente 1",
        totale: "122.00",
        stato: "COMPLETATA",
        categorieArticoli: "ACCESSORI",
        rawData: saleA1Raw,
      },
      {
        organizationId: orgA,
        bisuiteId: 5002,
        dataVendita: new Date("2025-03-10T15:00:00.000Z"),
        codicePos: "POSA",
        nomeNegozio: "Negozio A",
        ragioneSociale: "Azienda A",
        nomeAddetto: "Addetto 1",
        nomeCliente: "Cliente 2",
        totale: "61.00",
        stato: "COMPLETATA",
        categorieArticoli: "SERVIZI",
        rawData: saleA2Raw,
      },
      {
        organizationId: orgB,
        bisuiteId: 9001,
        dataVendita: new Date("2025-03-10T11:00:00.000Z"),
        codicePos: "POSB",
        nomeNegozio: "Negozio B",
        ragioneSociale: "Azienda B",
        nomeAddetto: "Addetto B",
        nomeCliente: "Cliente B",
        totale: "244.00",
        stato: "COMPLETATA",
        categorieArticoli: "ACCESSORI",
        rawData: saleB1Raw,
      },
    ]);

    // Check parity & multi-tenant isolation for Org A
    const dwSalesA = await getDwSales(orgA, "2025-03-01", "2025-03-31");
    const dwItemsA = await getDwSaleItems(orgA, "2025-03-01", "2025-03-31", { fiscalOnly: true });
    const summaryA = await getDwDailySummary(orgA, "2025-03-01", "2025-03-31");

    assert.equal(dwSalesA.length, 2);
    assert.equal(dwItemsA.length, 2);
    assert.equal(summaryA.length, 1);
    assert.equal(summaryA[0].salesCount, 2);
    assert.equal(summaryA[0].totaleCents, 18300);
    assert.equal(summaryA[0].contantiCents, 12200);
    assert.equal(summaryA[0].posCents, 6100);
    assert.equal(summaryA[0].contantiCount, 1);
    assert.equal(summaryA[0].posCount, 1);
    assert.equal(summaryA[0].ivaPezziCount, 2);
    assert.equal(summaryA[0].ivaImponibileCents, 15000);
    assert.equal(summaryA[0].ivaImpostaCents, 3300);
    assert.equal(summaryA[0].ivaLordoCents, 18300);

    // Cross-check against raw calculation
    const rawIncasso = computeIncassoTotals([{ rawData: saleA1Raw }, { rawData: saleA2Raw }]);
    assert.equal(summaryA[0].contantiCents, toCents(rawIncasso.contanti));
    assert.equal(summaryA[0].posCents, toCents(rawIncasso.pos));
    const rawIvaTotal = [saleA1Raw.articoli[0], saleA2Raw.articoli[0]]
      .filter(isArticoloFiscale)
      .map((a) => classifyIvaArticolo(a.dettaglio))
      .reduce((acc, x) => acc + toCents(x.imposta), 0);
    assert.equal(summaryA[0].ivaImpostaCents, rawIvaTotal);

    // Check Org B never leaked into Org A and vice versa
    const summaryB = await getDwDailySummary(orgB, "2025-03-01", "2025-03-31");
    assert.equal(summaryB.length, 1);
    assert.equal(summaryB[0].totaleCents, 24400);

    // 2. Update sale 5002: move date from 2025-03-10 to 2025-03-11 and change amount
    await storage.upsertBisuiteSales([
      {
        organizationId: orgA,
        bisuiteId: 5002,
        dataVendita: new Date("2025-03-11T15:00:00.000Z"),
        codicePos: "POSA",
        nomeNegozio: "Negozio A",
        ragioneSociale: "Azienda A",
        nomeAddetto: "Addetto 1",
        nomeCliente: "Cliente 2",
        totale: "24.40",
        stato: "COMPLETATA",
        categorieArticoli: "SERVIZI",
        rawData: {
          pagamento: { pagamentiElettronici: "24.40" },
          articoli: [
            {
              tipo: "S",
              codiceArticolo: "S1",
              categoria: { nome: "SERVIZI" },
              descrizione: "Pellicola",
              dettaglio: { importoScontrino: "24.40", importoImponibile: "20.00" },
            },
          ],
        },
      },
    ]);

    const summaryAfterMove = await getDwDailySummary(orgA, "2025-03-01", "2025-03-31");
    assert.equal(summaryAfterMove.length, 2);
    assert.equal(summaryAfterMove[0].saleDate, "2025-03-10");
    assert.equal(summaryAfterMove[0].salesCount, 1);
    assert.equal(summaryAfterMove[0].totaleCents, 12200);
    assert.equal(summaryAfterMove[1].saleDate, "2025-03-11");
    assert.equal(summaryAfterMove[1].salesCount, 1);
    assert.equal(summaryAfterMove[1].totaleCents, 2440);

    // 3. Reconcile deletion removes stale sale 5001 and updates 2025-03-10 summary
    const futureThreshold = new Date(Date.now() + 60_000);
    const rec = await storage.reconcileBisuiteSales(orgA, "2025-03-10", "2025-03-10", futureThreshold);
    assert.equal(rec.deleted, 1);

    const summaryAfterDelete = await getDwDailySummary(orgA, "2025-03-01", "2025-03-31");
    assert.equal(summaryAfterDelete.length, 1);
    assert.equal(summaryAfterDelete[0].saleDate, "2025-03-11");
  } finally {
    await deleteTempOrg(orgA);
    await deleteTempOrg(orgB);
  }
});

test("backfillDwForOrg populates historical data in small batches and closed months skip external BiSuite API", async () => {
  const orgId = await createTempOrg(uid("dw_backfill"));
  try {
    // Seed raw bisuite_sales directly (simulating pre-existing historical rows before DW existed)
    await db.insert(bisuiteSales).values([
      {
        organizationId: orgId,
        bisuiteId: 7001,
        dataVendita: new Date("2025-01-10T09:00:00.000Z"),
        codicePos: "P1",
        nomeNegozio: "Store 1",
        ragioneSociale: "RS 1",
        totale: "100.00",
        stato: "COMPLETATA",
        rawData: { pagamento: { contanti: "100.00" }, articoli: [] },
      },
      {
        organizationId: orgId,
        bisuiteId: 7002,
        dataVendita: new Date("2025-02-12T09:00:00.000Z"),
        codicePos: "P1",
        nomeNegozio: "Store 1",
        ragioneSociale: "RS 1",
        totale: "200.00",
        stato: "COMPLETATA",
        rawData: { pagamento: { pagamentiElettronici: "200.00" }, articoli: [] },
      },
      {
        organizationId: orgId,
        bisuiteId: 7003,
        dataVendita: new Date("2025-03-14T09:00:00.000Z"),
        codicePos: "P1",
        nomeNegozio: "Store 1",
        ragioneSociale: "RS 1",
        totale: "300.00",
        stato: "COMPLETATA",
        rawData: { pagamento: { contanti: "300.00" }, articoli: [] },
      },
    ]);

    // Before backfill: dw_sales is empty
    const beforeCov = await getDwCoverage(orgId);
    assert.equal(beforeCov.sourceSalesCount, 3);
    assert.equal(beforeCov.dwSalesCount, 0);

    // Run paginated backfill with small batchSize=50 (minimum clamp)
    const bf = await backfillDwForOrg(orgId, {
      batchSize: 50,
      italianTodayYMD: "2025-03-20",
    });
    assert.equal(bf.salesProcessed, 3);
    assert.deepEqual(bf.closedMonthsMarked, ["2025-01", "2025-02"]);

    const closed = await getClosedSyncMonths(orgId);
    assert.equal(closed.has("2025-01"), true);
    assert.equal(closed.has("2025-02"), true);
    assert.equal(closed.has("2025-03"), false);

    // Configure dummy BiSuite credentials pointing to an unreachable port:
    // if runBisuiteFetchForOrg skips closed months 2025-01..2025-02, it MUST NOT hit the network!
    await storage.upsertOrgConfig(orgId, {
      bisuiteCredentials: {
        api_url: "http://127.0.0.1:1/unreachable",
        client_id: "dummy",
        client_secret: "dummy",
      },
    }, "2.0");

    const skippedRes = await runBisuiteFetchForOrg(orgId, {
      startDate: "2025-01-01",
      endDate: "2025-02-28",
      force: false,
    });
    assert.equal(skippedRes.chunks, 0);
    assert.equal(skippedRes.totalFromApi, 0);
    assert.deepEqual(skippedRes.skippedMonths, ["2025-01", "2025-02"]);
    assert.equal(skippedRes.failedChunks.length, 0);

    // With force: true, it MUST attempt the network call (and fail against unreachable port)
    await assert.rejects(
      () => runBisuiteFetchForOrg(orgId, { startDate: "2025-01-01", endDate: "2025-01-31", force: true }),
    );

    // Also verify recordSyncMonthCoverage does not close a partial month
    const partialStatus = await recordSyncMonthCoverage(orgId, "2025-04", {
      isFullMonth: false,
      salesCount: 10,
      italianTodayYMD: "2026-01-15",
    });
    assert.equal(partialStatus, "open");
  } finally {
    await deleteTempOrg(orgId);
  }
});

test("prepareDwHistory fills missing and stale projections without closing months", async () => {
  const orgId = await createTempOrg(uid("dw_prepare"));
  try {
    const base = { organizationId: orgId, stato: "COMPLETATA", totale: "10.00", rawData: { articoli: [] } };
    const inserted = await db.insert(bisuiteSales).values([
      { ...base, bisuiteId: 7101, dataVendita: new Date("2025-01-10T09:00:00.000Z") },
      { ...base, bisuiteId: 7102, dataVendita: null },
      { ...base, bisuiteId: 7103, dataVendita: new Date("2025-02-10T09:00:00.000Z"), fetchedAt: null },
    ]).returning({ id: bisuiteSales.id });

    assert.deepEqual(await countDwPendingSales(orgId), [{ orgId, pending: 3 }]);
    assert.equal(await prepareDwHistory(orgId), 3);
    assert.deepEqual(await countDwPendingSales(orgId), []);
    assert.equal(await prepareDwHistory(orgId), 0);

    // Riscaricata dopo la preparazione (versione vecchia ancora online).
    await db.update(bisuiteSales)
      .set({ fetchedAt: new Date(Date.now() + 60_000) })
      .where(eq(bisuiteSales.id, inserted[0].id));
    assert.deepEqual(await countDwPendingSales(orgId), [{ orgId, pending: 1 }]);
    assert.equal(await prepareDwHistory(orgId), 1);

    assert.equal((await getClosedSyncMonths(orgId)).size, 0);
  } finally {
    await deleteTempOrg(orgId);
  }
});

test.after(async () => {
  // Explicit clean exit since server/db holds an idle pg pool
  setTimeout(() => process.exit(0), 100).unref();
});
