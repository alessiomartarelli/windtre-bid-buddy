import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import XLSX from 'xlsx';

import {
  BASE,
  uniq,
  signup,
  setRole,
  cleanupOrg,
  newPool,
  launchBrowser,
  newAuthedContext,
} from './helpers/uiTest.mjs';

// Task #730: copertura archivio locale (Data Warehouse) ed export annuale
// Prima Nota IVA in Amministrazione, con più righe del limite di anteprima
// (500 articoli per Ragione Sociale).
//
// Copre:
//   - badge-dw-coverage e button-force-refresh-bisuite sui mesi chiusi di un
//     anno precedente (assenti sul mese corrente, non chiuso);
//   - "Forza risincronizzo" invia force=true sul periodo selezionato
//     (la chiamata a BiSuite è intercettata: nessuna rete esterna);
//   - "Esporta IVA" (Excel) ed "Esporta Registro Corrispettivi" (CSV)
//     interrogano /api/bisuite-dw/prima-nota/iva-export, la pagina resta
//     usabile durante l'attesa e i file contengono tutte le righe.

const YEAR = new Date().getFullYear() - 1;
const FROM = `${YEAR}-01-01`;
const TO = `${YEAR}-12-31`;
const MONTHS = Array.from({ length: 12 }, (_, i) => `${YEAR}-${String(i + 1).padStart(2, '0')}`);
const ART_PER_MONTH = 50;
const TOTAL_ART = MONTHS.length * ART_PER_MONTH; // 600
const PREVIEW_CAP = 500;
const RS = 'RS AMM ARCHIVIO';
const EXPORT_PATH = '/api/bisuite-dw/prima-nota/iva-export';

const flat = (s) => s.replace(/[\s\u00a0]/g, '');

// Una vendita per mese con 50 articoli IVA 22% (imponibile 1,00 / lordo 1,22).
async function seedYear(pool, orgId) {
  const codicePos = uniq('AMMDW');
  const baseId = Math.floor(Math.random() * 1_000_000_000);
  for (const [i, ym] of MONTHS.entries()) {
    const articoli = Array.from({ length: ART_PER_MONTH }, (_, n) => ({
      tipo: 'S',
      categoria: { nome: 'SERVIZI' },
      tipologia: { nome: 'SERVIZIO' },
      descrizione: `ART ${ym} ${n}`,
      dettaglio: { prezzo: '1.22', importoScontrino: '1.22', importoImponibile: '1.00' },
    }));
    await pool.query(
      `INSERT INTO bisuite_sales
         (organization_id, bisuite_id, data_vendita, codice_pos, nome_negozio,
          ragione_sociale, nome_addetto, stato, totale, raw_data)
       VALUES ($1, $2, $3, $4, 'Negozio Amm Archivio', $5, 'ADD AMM TEST',
               'FINALIZZATA', '61.00', $6::jsonb)`,
      [orgId, baseId + i, `${ym}-10T10:00:00.000Z`, codicePos, RS,
        JSON.stringify({ articoli, pagamento: { contanti: '61.00' } })],
    );
    await pool.query(
      `INSERT INTO bisuite_sync_months (organization_id, year_month, status, sales_count, closed_at)
       VALUES ($1, $2, 'closed', 1, now())`,
      [orgId, ym],
    );
  }
}

test('Amministrazione UI: archivio locale ed export annuale Prima Nota IVA oltre 500 righe', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'amm_dw', fullName: 'Amministrazione DW UI Test' });
  let browser;
  try {
    await setRole(pool, session.profileId, 'admin');
    await seedYear(pool, session.orgId);

    browser = await launchBrowser();
    const context = await newAuthedContext(browser, session);
    const page = await context.newPage();
    const exportRequests = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.endsWith(EXPORT_PATH)) exportRequests.push(new URL(req.url()));
    });
    await page.goto(`${BASE}/amministrazione`, { waitUntil: 'networkidle' });

    const badge = page.getByTestId('badge-dw-coverage');
    const forceButton = page.getByTestId('button-force-refresh-bisuite');

    // ── Mese corrente (non chiuso): né badge né forzatura ──
    await page.getByTestId('button-refresh-bisuite').waitFor({ timeout: 20000 });
    assert.equal(await badge.count(), 0, 'mese corrente: nessun badge archivio');
    assert.equal(await forceButton.count(), 0, 'mese corrente: nessun Forza risincronizzo');

    // ── Anno precedente: tutti i mesi chiusi ──
    await page.getByTestId('input-from-date').fill(FROM);
    await page.getByTestId('input-to-date').fill(TO);
    await page.waitForFunction(
      () => document.querySelector('[data-testid="badge-dw-coverage"]')?.textContent?.includes('(12/12 mesi)'),
      null,
      { timeout: 30000 },
    );
    assert.ok((await badge.innerText()).includes('Archivio locale completo (12/12 mesi)'));
    await forceButton.waitFor();

    // ── Forza risincronizzo (BiSuite intercettata) ──
    await page.route('**/api/bisuite-fetch', (route) =>
      route.fulfill({ json: { count: 0, message: 'Risincronizzo di test' } }),
    );
    const [fetchRequest] = await Promise.all([
      page.waitForRequest((req) => req.url().endsWith('/api/bisuite-fetch') && req.method() === 'POST'),
      forceButton.click(),
    ]);
    assert.deepEqual(fetchRequest.postDataJSON(), { start_date: FROM, end_date: TO, force: true });

    // ── Prima Nota IVA: anteprima limitata a 500, totale completo ──
    await page.locator('[data-testid^="tab-iva"]:visible').first().click();
    await page.getByTestId(`rs-iva-header-${RS}`).waitFor({ timeout: 20000 });
    const previewRows = page.locator('[data-testid^="row-iva-"]');
    await previewRows.first().waitFor({ timeout: 20000 });
    assert.equal(await previewRows.count(), PREVIEW_CAP, 'anteprima limitata a 500 righe');
    const iva22 = flat(await page.locator('tr', { hasText: 'IVA 22%' }).first().innerText());
    assert.ok(iva22.includes(`IVA22%${TOTAL_ART}`), `riepilogo su tutti i 600 pezzi (${iva22})`);
    assert.equal(exportRequests.length, 0, 'nessun export prima del click');

    // ── Esporta IVA: risposta trattenuta per verificare che la UI non si blocchi ──
    let releaseExport;
    const gate = new Promise((resolve) => { releaseExport = resolve; });
    await page.route(`**${EXPORT_PATH}?*`, async (route) => {
      await gate;
      await route.continue();
    });

    const exportButton = page.getByTestId('button-export-iva');
    const downloadPromise = page.waitForEvent('download', { timeout: 60000 });
    downloadPromise.catch(() => {}); // l'errore emerge dall'await sotto
    await Promise.all([
      page.waitForRequest((req) => req.url().includes(EXPORT_PATH), { timeout: 15000 }),
      exportButton.click(),
    ]);
    assert.ok(await exportButton.isDisabled(), 'export in corso: pulsante disabilitato');
    // La pagina risponde ai click mentre l'export è in attesa.
    await page.locator('[data-testid^="tab-contabile"]:visible').first().click({ timeout: 5000 });
    await page.getByTestId(`totals-scontrini-${RS}`).waitFor({ timeout: 5000 });
    await page.locator('[data-testid^="tab-iva"]:visible').first().click({ timeout: 5000 });
    await exportButton.waitFor({ timeout: 5000 });
    releaseExport();

    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), `prima_nota_iva_${FROM}_${TO}.xlsx`);
    const workbook = XLSX.read(await readFile(await download.path()), { type: 'buffer' });
    const dettaglio = XLSX.utils.sheet_to_json(workbook.Sheets['Prima Nota IVA']);
    assert.equal(dettaglio.length, TOTAL_ART, 'Excel: tutte le righe, oltre il limite anteprima');
    assert.equal(new Set(dettaglio.map((r) => r.Descrizione)).size, TOTAL_ART, 'Excel: nessun duplicato');

    assert.equal(exportRequests.length, 1, 'una sola chiamata iva-export');
    assert.equal(exportRequests[0].searchParams.get('from'), FROM);
    assert.equal(exportRequests[0].searchParams.get('to'), TO);

    // ── Registro Corrispettivi (CSV): stessa sorgente completa ──
    const csvPromise = page.waitForEvent('download', { timeout: 60000 });
    await page.getByTestId('button-export-registro-corrispettivi').click();
    const csvDownload = await csvPromise;
    assert.ok(csvDownload.suggestedFilename().endsWith('.csv'));
    const csv = await readFile(await csvDownload.path(), 'utf8');
    assert.equal(exportRequests.length, 2, 'anche il CSV interroga iva-export');
    // 600 articoli × 1,22 = 732,00 (con la sola anteprima sarebbero 610,00).
    assert.ok(csv.includes('732,00'), 'CSV: totale lordo su tutte le 600 righe');
  } finally {
    if (browser) await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});
