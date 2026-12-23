import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../server/db";
import { storage } from "../server/storage";
import { organizations } from "../shared/schema";
import {
  classifyIvaArticolo,
  computeIncassoCounts,
  computeIncassoTotals,
  INCASSO_ITEMS_CONFIG,
  isArticoloFiscale,
} from "../shared/incassoUtils";
import { backfillDwForOrg } from "../server/bisuiteDataWarehouse";
import { queryPrimaNotaFromDw, queryPrimaNotaIvaExportFromDw } from "../server/primaNotaDw";

const BASE = process.env.TEST_BASE_URL || "http://127.0.0.1:5000";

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

test("queryPrimaNotaFromDw matches raw Contabile, IVA, Bilancio IVA, filters, and full IVA export on a full year", async () => {
  const orgId = await createTempOrg(uid("pn_parity"));
  try {
    const rawSales = [
      {
        bisuiteId: 10001,
        dataVendita: new Date("2025-01-15T10:00:00.000Z"),
        codicePos: "POS01",
        nomeNegozio: "Negozio Alfa",
        ragioneSociale: "Retail Uno Srl",
        nomeAddetto: "Mario Rossi",
        nomeCliente: "Cliente A",
        totale: "122.00",
        stato: "COMPLETATA",
        rawData: {
          pagamento: { contanti: "122.00" },
          articoli: [
            {
              tipo: "P",
              codiceArticolo: "P-22",
              categoria: { nome: "ACCESSORI" },
              tipologia: { nome: "COVER" },
              descrizione: "Cover 22%",
              dettaglio: { importoScontrino: "122.00", importoImponibile: "100.00" },
            },
            {
              tipo: "C",
              codiceArticolo: "SIM-1",
              categoria: { nome: "TELEFONIA" },
              descrizione: "Contratto Canvass escluso da IVA",
              dettaglio: { importoScontrino: "0", importoImponibile: "0" },
            },
          ],
        },
      },
      {
        bisuiteId: 10002,
        dataVendita: new Date("2025-06-20T14:30:00.000Z"),
        codicePos: "POS02",
        nomeNegozio: "Negozio Beta",
        ragioneSociale: "Retail Uno Srl",
        nomeAddetto: "Giulia Bianchi",
        nomeCliente: "Cliente B",
        totale: "160.00",
        stato: "COMPLETATA",
        rawData: {
          pagamento: { pagamentiElettronici: "110.00", bonifici: "50.00" },
          articoli: [
            {
              tipo: "S",
              codiceArticolo: "S-10",
              categoria: { nome: "SERVIZI" },
              descrizione: "Servizio 10%",
              dettaglio: { importoScontrino: "110.00", importoImponibile: "100.00" },
            },
            {
              tipo: "S",
              codiceArticolo: "S-N4",
              categoria: { nome: "SERVIZI" },
              descrizione: "Esente N4",
              dettaglio: { importoScontrino: "50.00", importoImponibile: "50.00", natura: "N4" },
            },
            {
              tipo: "P",
              codiceArticolo: "P-ZERO",
              categoria: { nome: "ACCESSORI" },
              descrizione: "Omaggio fuori scontrino",
              dettaglio: { importoScontrino: "0", importoImponibile: "0" },
            },
          ],
        },
      },
      {
        bisuiteId: 10003,
        dataVendita: new Date("2025-11-05T16:00:00.000Z"),
        codicePos: "POS03",
        nomeNegozio: "Negozio Gamma",
        ragioneSociale: "Retail Due Srl",
        nomeAddetto: "Luca Verdi",
        nomeCliente: "Cliente C",
        totale: "40.00",
        stato: "COMPLETATA",
        rawData: {
          pagamento: { contanti: "40.00" },
          articoli: [
            {
              tipo: "P",
              codiceArticolo: "P-VRF",
              categoria: { nome: "ACCESSORI" },
              descrizione: "Articolo anomalo senza imponibile",
              dettaglio: { importoScontrino: "40.00", importoImponibile: "0" },
            },
          ],
        },
      },
      // ANNULLATA: deve essere esclusa da tutto
      {
        bisuiteId: 10004,
        dataVendita: new Date("2025-12-01T12:00:00.000Z"),
        codicePos: "POS01",
        nomeNegozio: "Negozio Alfa",
        ragioneSociale: "Retail Uno Srl",
        nomeAddetto: "Mario Rossi",
        nomeCliente: "Cliente Annullato",
        totale: "999.00",
        stato: "ANNULLATA",
        rawData: {
          pagamento: { contanti: "999.00" },
          articoli: [
            {
              tipo: "P",
              codiceArticolo: "P-ANN",
              categoria: { nome: "ACCESSORI" },
              descrizione: "Annullato",
              dettaglio: { importoScontrino: "999.00", importoImponibile: "818.85" },
            },
          ],
        },
      },
    ];

    await storage.upsertBisuiteSales(
      rawSales.map((s) => ({
        organizationId: orgId,
        ...s,
        categorieArticoli: "",
      })),
    );

    // Marca i mesi del 2025 come chiusi (oggi 2026-01-10)
    await backfillDwForOrg(orgId, { italianTodayYMD: "2026-01-10" });

    // 1. Intero anno 2025 senza filtri
    const full = await queryPrimaNotaFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      escludiZero: true,
    });

    const activeSales = rawSales.filter((s) => s.stato !== "ANNULLATA");
    const expectedIncasso = computeIncassoTotals(activeSales);
    const expectedCounts = computeIncassoCounts(activeSales);

    assert.equal(full.totalSalesCount, 3);
    assert.equal(full.rsGroups.length, 2);
    assert.equal(full.contabileTotals.totale, 322);
    for (const cfg of INCASSO_ITEMS_CONFIG) {
      assert.equal(
        Math.round(full.contabileTotals.incasso[cfg.key] * 100),
        Math.round(expectedIncasso[cfg.key] * 100),
        `Incasso mismatch for ${cfg.key}`,
      );
      assert.equal(
        full.contabileTotals.counts[cfg.key],
        expectedCounts[cfg.key],
        `Count mismatch for ${cfg.key}`,
      );
    }

    // Parità IVA contro classifyIvaArticolo su tutti gli articoli fiscali attivi
    const expectedFiscalItems = activeSales.flatMap((s) =>
      s.rawData.articoli.filter(isArticoloFiscale).map((a) => classifyIvaArticolo(a.dettaglio)),
    );
    const expectedImposta = expectedFiscalItems
      .filter((x) => x.categoria === "standard" || x.categoria === "non_standard")
      .reduce((acc, x) => acc + x.imposta, 0);
    const expectedImponibile = expectedFiscalItems
      .filter((x) => x.categoria === "standard" || x.categoria === "non_standard" || x.categoria === "natura")
      .reduce((acc, x) => acc + x.imponibile, 0);

    assert.equal(Math.round(full.ivaTotals.imposta * 100), Math.round(expectedImposta * 100));
    assert.equal(Math.round(full.ivaTotals.imponibile * 100), Math.round(expectedImponibile * 100));
    assert.equal(full.ivaRiepilogo.standardArr.length, 2); // 10% e 22%
    assert.equal(full.ivaRiepilogo.naturaArr.length, 1); // N4
    assert.equal(full.ivaRiepilogo.daVerificare.pezzi, 1);
    assert.equal(full.ivaRiepilogo.fuoriScontrino.pezzi, 1);
    assert.equal(full.ivaAlerts.daVerificare.scontrini, 1);
    assert.equal(full.ivaAlerts.daVerificare.lordo, 40);

    // Bilancio IVA debito per RS: Retail Uno = 22 + 10 = 32, Retail Due = 0
    const unoDeb = full.bilancioIvaDebitoByRs.find((r) => r.rs === "Retail Uno Srl");
    const dueDeb = full.bilancioIvaDebitoByRs.find((r) => r.rs === "Retail Due Srl");
    assert.equal(unoDeb?.debito, 32);
    assert.equal(dueDeb?.debito, 0);

    // Copertura mesi chiusi (gennaio, giugno, novembre presenti)
    assert.equal(full.coverage.closedMonths.includes("2025-01"), true);
    assert.equal(full.coverage.closedMonths.includes("2025-06"), true);
    assert.equal(full.coverage.closedMonths.includes("2025-11"), true);

    // 2. Filtro multi-PDV (solo POS01 + POS03)
    const pdvFiltered = await queryPrimaNotaFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      filterPdvs: ["POS01", "POS03"],
    });
    assert.equal(pdvFiltered.totalSalesCount, 2);
    assert.equal(pdvFiltered.contabileTotals.totale, 162);
    assert.equal(pdvFiltered.ivaTotals.imposta, 22);

    // 3. Filtro RS
    const rsFiltered = await queryPrimaNotaFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      filterRs: "Retail Due Srl",
    });
    assert.equal(rsFiltered.totalSalesCount, 1);
    assert.equal(rsFiltered.contabileTotals.totale, 40);

    // 4. Filtro Cerca (match addetto)
    const searchFiltered = await queryPrimaNotaFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      search: "giulia bianchi",
    });
    assert.equal(searchFiltered.totalSalesCount, 1);
    assert.equal(searchFiltered.contabileTotals.totale, 160);

    // 5. Export IVA completo (escludiZero=false include fuori_scontrino, escludiZero=true lo esclude)
    const expWithZero = await queryPrimaNotaIvaExportFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      escludiZero: false,
    });
    const expNoZero = await queryPrimaNotaIvaExportFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      escludiZero: true,
    });
    assert.equal(expWithZero.length, 5);
    assert.equal(expNoZero.length, 4);
  } finally {
    await deleteTempOrg(orgId);
  }
});

test("IVA preview never starves secondary RS or filtered PDV even when earlier dates exceed ivaLimit", async () => {
  const orgId = await createTempOrg(uid("pn_starvation"));
  try {
    // 25 articoli su RS Alfa / POS1 a gennaio + 8 articoli su RS Beta / POS2 a dicembre.
    // Con ivaLimit = 5: senza filtro in SQL, POS1 monopolizzerebbe le prime 10-20 righe
    // lasciando RS Beta / POS2 a 0 righe di anteprima!
    const salesToInsert = [];
    for (let i = 1; i <= 25; i++) {
      salesToInsert.push({
        organizationId: orgId,
        bisuiteId: 30000 + i,
        dataVendita: new Date(`2025-01-${String((i % 28) + 1).padStart(2, "0")}T10:00:00.000Z`),
        codicePos: "POS1",
        nomeNegozio: "Negozio Uno",
        ragioneSociale: "RS Alfa Srl",
        nomeAddetto: "Addetto Alfa",
        nomeCliente: `Cliente Alfa ${i}`,
        totale: "12.20",
        stato: "COMPLETATA",
        categorieArticoli: "ACCESSORI",
        rawData: {
          pagamento: { contanti: "12.20" },
          articoli: [
            {
              tipo: "P",
              codiceArticolo: `A-${i}`,
              categoria: { nome: "ACCESSORI" },
              descrizione: `Articolo Alfa ${i}`,
              dettaglio: { importoScontrino: "12.20", importoImponibile: "10.00" },
            },
          ],
        },
      });
    }
    for (let j = 1; j <= 8; j++) {
      salesToInsert.push({
        organizationId: orgId,
        bisuiteId: 40000 + j,
        dataVendita: new Date(`2025-12-${String(j).padStart(2, "0")}T10:00:00.000Z`),
        codicePos: "POS2",
        nomeNegozio: "Negozio Due",
        ragioneSociale: "RS Beta Srl",
        nomeAddetto: "Addetto Beta",
        nomeCliente: `Cliente Beta ${j}`,
        totale: "24.40",
        stato: "COMPLETATA",
        categorieArticoli: "SERVIZI",
        rawData: {
          pagamento: { pagamentiElettronici: "24.40" },
          articoli: [
            {
              tipo: "S",
              codiceArticolo: `B-${j}`,
              categoria: { nome: "SERVIZI" },
              descrizione: `Articolo Beta ${j}`,
              dettaglio: { importoScontrino: "24.40", importoImponibile: "20.00" },
            },
          ],
        },
      });
    }

    await storage.upsertBisuiteSales(salesToInsert);

    // 1. Multi-RS senza filtri con ivaLimit=5: ENTRAMBE le RS ricevono 5 righe di anteprima
    const allRes = await queryPrimaNotaFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      ivaLimit: 5,
    });
    const gAlfa = allRes.rsGroups.find((g) => g.rs === "RS Alfa Srl");
    const gBeta = allRes.rsGroups.find((g) => g.rs === "RS Beta Srl");
    assert.equal(gAlfa?.ivaFilteredCount, 25);
    assert.equal(gAlfa?.ivaRows.length, 5);
    assert.equal(gBeta?.ivaFilteredCount, 8);
    assert.equal(gBeta?.ivaRows.length, 5);

    // 2. Filtro PDV = POS2 con ivaLimit=5: riceve 5 righe di POS2 (mai 0!)
    const pos2Res = await queryPrimaNotaFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      filterPdvs: ["POS2"],
      ivaLimit: 5,
    });
    assert.equal(pos2Res.rsGroups.length, 1);
    assert.equal(pos2Res.rsGroups[0].ivaFilteredCount, 8);
    assert.equal(pos2Res.rsGroups[0].ivaRows.length, 5);
    assert.ok(pos2Res.rsGroups[0].ivaRows.every((r) => r.codicePos === "POS2"));

    // 3. Ricerca ampia ("srl") usa predicato SQL senza IN (...) illimitato
    const broadSearch = await queryPrimaNotaFromDw({
      orgId,
      fromYMD: "2025-01-01",
      toYMD: "2025-12-31",
      search: "srl",
      ivaLimit: 5,
    });
    assert.equal(broadSearch.totalSalesCount, 33);
    assert.equal(broadSearch.rsGroups.length, 2);
    assert.equal(broadSearch.rsGroups[0].ivaRows.length, 5);
    assert.equal(broadSearch.rsGroups[1].ivaRows.length, 5);
  } finally {
    await deleteTempOrg(orgId);
  }
});

test("HTTP authz: /api/bisuite-dw/prima-nota rejects unauthenticated requests with 401", async () => {
  const res1 = await fetch(`${BASE}/api/bisuite-dw/prima-nota?from=2025-01-01&to=2025-12-31`);
  assert.equal(res1.status, 401);
  const res2 = await fetch(`${BASE}/api/bisuite-dw/prima-nota/iva-export?from=2025-01-01&to=2025-12-31`);
  assert.equal(res2.status, 401);
});

test.after(async () => {
  setTimeout(() => process.exit(0), 100).unref();
});
