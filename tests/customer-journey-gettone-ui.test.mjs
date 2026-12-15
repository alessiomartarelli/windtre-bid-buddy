import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  BASE,
  uniq,
  signup,
  newPool,
  launchBrowser,
  newAuthedContext,
  setRole,
  seedJourney,
  setCjTriggerDate,
  cleanupOrg,
} from './helpers/uiTest.mjs';
const { CJ_NO_DESTINATION_FILTER_VALUE } = await import('../shared/customerJourney.ts');
const XLSXmod = await import('xlsx');
const XLSX = XLSXmod.default ?? XLSXmod;

async function attachSaleDestination(pool, orgId, journeyId, driver, destination, occurrence = 0, sourceSaleId = null) {
  const matchingItem = sourceSaleId
    ? await pool.query(
      `SELECT id FROM customer_journey_items
        WHERE journey_id=$1 AND driver=$2 AND bisuite_sale_id=$3 LIMIT 1`,
      [journeyId, driver, sourceSaleId],
    )
    : null;
  const item = await pool.query(
    `SELECT id FROM customer_journey_items
      WHERE journey_id=$1 AND driver=$2 ORDER BY id OFFSET $3 LIMIT 1`,
    [journeyId, driver, occurrence],
  );
  const selectedItem = sourceSaleId ? matchingItem?.rows[0] : item.rows[0];
  assert.ok(selectedItem, `expected ${driver} item ${occurrence}`);
  const bisuiteId = crypto.randomInt(1, 2_000_000_000);
  const rawData = destination ? {
    attivitaDestinazione: { codiceOperatoreWind: destination, nominativo: destination },
  } : {};
  const sale = await pool.query(
    `INSERT INTO bisuite_sales (organization_id, bisuite_id, raw_data)
     VALUES ($1,$2,$3::jsonb) RETURNING id`,
    [orgId, bisuiteId, JSON.stringify(rawData)],
  );
  if (sourceSaleId) {
    await pool.query(
      `UPDATE customer_journey_items SET bisuite_sale_id=$2
        WHERE journey_id=$1 AND bisuite_sale_id=$3`,
      [journeyId, sale.rows[0].id, sourceSaleId],
    );
  } else {
    await pool.query(
      `UPDATE customer_journey_items SET bisuite_sale_id=$2 WHERE id=$1`,
      [selectedItem.id, sale.rows[0].id],
    );
  }
}

function pdfTextTokens(buf) {
  const raw = buf.toString('latin1');
  const tokens = [];
  const re = /\(((?:\\.|[^\\()])*)\)\s*Tj/g;
  let match;
  while ((match = re.exec(raw)) !== null) {
    tokens.push(match[1].replace(/\\([()\\])/g, '$1'));
  }
  return tokens;
}

// Test suite UI per l'espansione del dettaglio dell'Analisi gettoni
// (Task #194). Protegge da regressioni l'interazione di espansione/chiusura
// della riga PDV/addetto nella vista "Reportistica > Analisi gettoni" e
// l'isolamento per operatore di quella stessa vista.
//
// Task #195: estende la copertura a TUTTE le tabelle report interattive della
// Reportistica, non solo all'espansione della riga Addetto:
//   - scenario 1 espande ANCHE una riga nella dimensione NEGOZIO/PDV
//     (`button-gettone-dim-negozio`) e verifica la sua sotto-tabella, così una
//     regressione del solo ramo negozio non passa inosservata;
//   - scenario 3 copre la tab "Dettaglio" (ReportView): verifica che le righe
//     aggregate rendano i valori attesi e che il selettore di dimensione
//     (`button-report-dim-*`) funzioni (interazione che cambia il grouping).
//
// Perché serve un test UI e non solo logica pura: i builder gettone
// (`buildGettoneJourneys`, `simSaturationPct`, `gettoneDetailByKey`) sono già
// coperti dai test puri di `customer-journey-report.test.mjs`. Quello che NON
// è coperto è il rendering React: il toggle `useState` che apre/chiude la
// sotto-tabella in `AnalisiView` e la corretta proiezione delle colonne
// (Cliente / SIM attive / Piste attive / % saturazione / Fatturato). Una
// modifica accidentale a `AnalisiView` potrebbe rompere l'espansione o
// l'isolamento senza che nessun test puro se ne accorga.
//
// Strategia: signup crea un profilo `admin` + org (la route report richiede
// l'org). Seminiamo DIRETTAMENTE due journey con i loro item (mobile attiva +
// cross-sell) via SQL — è deterministico e dà pieno controllo su
// driver/stato/PDV/addetto, così i valori di saturazione/fatturato attesi
// sono prevedibili (il reconcile da BiSuite è già coperto altrove e la vista
// gettone consuma comunque l'output di `/api/customer-journeys/report`,
// identico nelle due strade). Iniettiamo il cookie di sessione nel browser
// Playwright e guidiamo la UI. Per l'isolamento mutiamo `role`/`bisuite_addetti`
// del profilo (la route rilegge il profilo ad ogni richiesta) e ricarichiamo
// la pagina. Cleanup completo del dev DB alla fine.
//
// Il boilerplate (chromium path, launch browser, signup + cookie injection,
// pool pg, seed/cleanup, setRole) vive ora in `tests/helpers/uiTest.mjs`,
// condiviso con gli altri test UI/DB-backed.

// Driver/stato attesi -> 2 piste cross-sell per Mario (energia + fisso) e 1
// per Luigi (energia). gettoneForPiste: [0,20,30,40,100,120], CJ_MAX_PISTE=5.
// Mario: 2 piste => fatturato 30€, saturazione 2/5 = 40%.
// Luigi: 1 pista  => fatturato 20€, saturazione 1/5 = 20%.
const MARIO_ADDETTO = `MARIO ROSSI ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
const LUIGI_ADDETTO = `LUIGI VERDI ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
// PDV univoci per testare la dimensione NEGOZIO senza collisioni di test-id.
const MARIO_PDV = `PDV MILANO ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
const LUIGI_PDV = `PDV ROMA ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
// Addetto/PDV dedicati allo scenario 4 (contratti annullati): hanno una pista
// cross-sell ATTIVA (energia) + una ANNULLATA (fisso). Se la vista contasse per
// errore l'annullato, Anna avrebbe 2 piste / 40% / 30€ invece di 1 / 20% / 20€.
const ANNA_ADDETTO = `ANNA NERI ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
const ANNA_PDV = `PDV TORINO ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
// Addetto/PDV dedicati allo scenario 7 (SIM mobile annullata): la journey ha la
// SIM mobile in stato "annullato" + cross-sell ATTIVI. Poiché la cohort gettone
// richiede simAttive >= 1, l'intera journey deve essere ESCLUSA dall'Analisi
// gettoni. Se la cohort la ammettesse per errore, Gina comparirebbe come riga.
const GINA_ADDETTO = `GINA BLU ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
const GINA_PDV = `PDV GENOVA ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
const MULTISTORE_PDV_A = `PDV APERTURA ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
const MULTISTORE_PDV_B = `PDV EXTRA ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
const MULTISTORE_MANUAL_DESTINATION = `DESTINAZIONE MANUALE ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();

// Apre la pagina Customer Journey autenticata con il cookie di sessione e
// naviga fino alla vista Analisi gettoni raggruppata per addetto.
async function openAnalisiByAddetto(context, { keepDefaultDate = false } = {}) {
  const page = await context.newPage();
  await page.goto(`${BASE}/customer-journey`, { waitUntil: 'networkidle' });
  // Reportistica -> Analisi gettoni -> raggruppa per Addetto.
  await page.getByTestId('tab-report').click();
  await page.getByTestId('button-report-tab-analisi').click();
  await page.getByTestId('button-gettone-dim-addetto').click();
  if (!keepDefaultDate) {
    const resetDateBtn = page.getByTestId('button-gettone-reset-date');
    if (await resetDateBtn.isVisible().catch(() => false)) {
      await resetDateBtn.click();
    }
  }
  return page;
}

// ---------------------------------------------------------------------------
// SCENARIO 1: admin — espansione/chiusura riga + sotto-tabella dettaglio.
// ---------------------------------------------------------------------------
test('scenario 1: admin can expand a gettone row and see the saturation detail', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    // Le journey sono seminate con data "now()": abbassiamo il trigger così
    // il floor dell'Analisi gettoni (SIM dal trigger in poi) non le esclude.
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    const jMario = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMARIO').toUpperCase(),
      nome: 'Cliente Mario',
      addetto: MARIO_ADDETTO,
      pdv: MARIO_PDV,
      pdvOrigine: MARIO_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        { driver: 'fisso', state: 'inserito', importo: '20.00' },
      ],
    });
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFLUIGI').toUpperCase(),
      nome: 'Cliente Luigi',
      addetto: LUIGI_ADDETTO,
      pdv: LUIGI_PDV,
      pdvOrigine: LUIGI_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    // Entrambe le righe addetto sono presenti.
    const marioRow = page.getByTestId(`row-gettone-${MARIO_ADDETTO}`);
    const luigiRow = page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`);
    await marioRow.waitFor({ state: 'visible', timeout: 15000 });
    await luigiRow.waitFor({ state: 'visible', timeout: 15000 });

    // Valori aggregati attesi per la riga di Mario.
    assert.equal(
      (await page.getByTestId(`text-gettone-sim-${MARIO_ADDETTO}`).innerText()).trim(),
      '1', 'Mario row: 1 SIM attivata',
    );
    assert.equal(
      (await page.getByTestId(`text-gettone-clienti-${MARIO_ADDETTO}`).innerText()).trim(),
      '1', 'Mario row: 1 cliente',
    );
    assert.equal(
      (await page.getByTestId(`text-gettone-conprodotti-${MARIO_ADDETTO}`).innerText()).trim(),
      '1', 'Mario row: 1 cliente con cross-sell',
    );

    // Il dettaglio non è ancora aperto.
    assert.equal(
      await page.getByTestId(`row-gettone-detail-${MARIO_ADDETTO}`).count(),
      0, 'detail row must NOT exist before expanding',
    );

    // Espandi la riga di Mario.
    await marioRow.click();
    const detail = page.getByTestId(`row-gettone-detail-${MARIO_ADDETTO}`);
    await detail.waitFor({ state: 'visible', timeout: 10000 });

    // La sotto-tabella mostra la riga cliente con i valori attesi.
    const simRow = detail.getByTestId(`row-gettone-sim-${jMario}`);
    await simRow.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await detail.getByTestId(`text-gettone-sim-cliente-${jMario}`).innerText()).trim(),
      'Cliente Mario', 'detail row shows the customer name',
    );
    assert.equal(
      (await detail.getByTestId(`text-gettone-sim-saturazione-${jMario}`).innerText()).trim(),
      '40%', 'detail row shows 40% saturation (2/5 piste)',
    );
    // Verifica le intestazioni della sotto-tabella.
    const detailText = await detail.innerText();
    for (const h of ['Cliente', 'SIM attive', 'Piste attive', '% saturazione', 'Stimato', 'Incl. presunti']) {
      assert.ok(detailText.includes(h), `detail table must include header "${h}"`);
    }
    assert.ok(detailText.includes('2/5'), 'detail row shows 2/5 piste attive');
    const diagnostics = page.getByTestId('cj-sim-diagnostics');
    await diagnostics.waitFor({ state: 'visible' });
    await diagnostics.getByText('SIM valide nel periodo').waitFor({ state: 'visible', timeout: 15000 });
    assert.ok((await diagnostics.innerText()).includes('SIM valide nel periodo'));
    assert.ok((await diagnostics.innerText()).includes('Gettone calcolato su piste con esito positivo esplicito'));
    assert.ok((await diagnostics.innerText()).includes('non una prova di bonifico'));
    await page.setViewportSize({ width: 375, height: 812 });
    assert.ok(await diagnostics.evaluate(el => el.getBoundingClientRect().width <= 375), 'diagnostic card fits mobile');
    await diagnostics.getByRole('button', { name: 'Mostra contratti e articoli' }).click();
    assert.ok((await diagnostics.innerText()).includes('Esiti SIM dei clienti selezionati'));
    await diagnostics.getByRole('button', { name: 'Nascondi contratti e articoli' }).click();
    await page.setViewportSize({ width: 1280, height: 720 });

    // Richiudi la riga: la sotto-tabella sparisce.
    await marioRow.click();
    await detail.waitFor({ state: 'detached', timeout: 10000 });
    assert.equal(
      await page.getByTestId(`row-gettone-detail-${MARIO_ADDETTO}`).count(),
      0, 'detail row must be removed after collapsing',
    );

    // --- Dimensione NEGOZIO/PDV (Task #195): stessa interazione di espansione,
    // ma sul ramo `negozio` di AnalisiView, che la sola riga Addetto non copre.
    await page.getByTestId('button-gettone-dim-negozio').click();
    const milanoRow = page.getByTestId(`row-gettone-${MARIO_PDV}`);
    const romaRow = page.getByTestId(`row-gettone-${LUIGI_PDV}`);
    await milanoRow.waitFor({ state: 'visible', timeout: 15000 });
    await romaRow.waitFor({ state: 'visible', timeout: 15000 });

    // Valori aggregati attesi per il PDV di Mario (una journey, una SIM attiva).
    assert.equal(
      (await page.getByTestId(`text-gettone-sim-${MARIO_PDV}`).innerText()).trim(),
      '1', 'Milano PDV row: 1 SIM attivata',
    );
    assert.equal(
      (await page.getByTestId(`text-gettone-clienti-${MARIO_PDV}`).innerText()).trim(),
      '1', 'Milano PDV row: 1 cliente',
    );

    // Il dettaglio del negozio non è ancora aperto.
    assert.equal(
      await page.getByTestId(`row-gettone-detail-${MARIO_PDV}`).count(),
      0, 'negozio detail row must NOT exist before expanding',
    );

    // Espandi la riga del PDV di Mario.
    await milanoRow.click();
    const milanoDetail = page.getByTestId(`row-gettone-detail-${MARIO_PDV}`);
    await milanoDetail.waitFor({ state: 'visible', timeout: 10000 });

    // La sotto-tabella mostra la stessa journey con i valori attesi.
    const milanoSimRow = milanoDetail.getByTestId(`row-gettone-sim-${jMario}`);
    await milanoSimRow.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await milanoDetail.getByTestId(`text-gettone-sim-cliente-${jMario}`).innerText()).trim(),
      'Cliente Mario', 'negozio detail row shows the customer name',
    );
    assert.equal(
      (await milanoDetail.getByTestId(`text-gettone-sim-saturazione-${jMario}`).innerText()).trim(),
      '40%', 'negozio detail row shows 40% saturation (2/5 piste)',
    );
    const milanoDetailText = await milanoDetail.innerText();
    for (const h of ['Cliente', 'SIM attive', 'Piste attive', '% saturazione', 'Stimato', 'Incl. presunti']) {
      assert.ok(milanoDetailText.includes(h), `negozio detail table must include header "${h}"`);
    }
    assert.ok(milanoDetailText.includes('2/5'), 'negozio detail row shows 2/5 piste attive');

    // Richiudi: la sotto-tabella del negozio sparisce.
    await milanoRow.click();
    await milanoDetail.waitFor({ state: 'detached', timeout: 10000 });
    assert.equal(
      await page.getByTestId(`row-gettone-detail-${MARIO_PDV}`).count(),
      0, 'negozio detail row must be removed after collapsing',
    );

    // Le due card gettone aprono breakdown completi usando la stessa coorte e
    // il link cliente richiude il dialogo prima di aprire la scheda.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByTestId('button-gettone-open-estimated-detail').click();
    const estimatedDialog = page.getByTestId('dialog-gettone-detail');
    await estimatedDialog.waitFor({ state: 'visible' });
    const estimatedText = await estimatedDialog.innerText();
    assert.ok(estimatedText.includes('Scaglioni del gettone base'));
    assert.ok(estimatedText.includes('Contratti ammissibili'));
    assert.ok(estimatedText.includes('T0–T5'));
    await estimatedDialog.getByTestId(`button-gettone-audit-open-${jMario}`).click();
    await page.getByTestId('button-back').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('text-detail-title').waitFor({ state: 'visible', timeout: 15000 });
    assert.ok((await page.getByTestId('text-detail-title').innerText()).includes('Cliente Mario'));
    await page.getByTestId('button-back').click();
    await page.getByTestId('button-gettone-open-matured-detail').click();
    const maturedDialog = page.getByTestId('dialog-gettone-detail');
    await maturedDialog.waitFor({ state: 'visible' });
    const maturedText = await maturedDialog.innerText();
    assert.ok(maturedText.includes('Base da esiti espliciti'));
    assert.ok(maturedText.includes('Gettone confermato manualmente'));
    assert.ok(maturedText.includes('non prova un pagamento realmente ricevuto'));
    await page.keyboard.press('Escape');
    await maturedDialog.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 2: operatore — vede SOLO i propri clienti nell'Analisi gettoni.
// ---------------------------------------------------------------------------
test('scenario 2: operator sees only their own clients in the gettone analysis', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    // Trigger abbassato: il floor dell'Analisi gettoni vale ANCHE per gli
    // operatori, quindi senza questo le journey "now()" verrebbero escluse.
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    const operatorJourney = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMARIO').toUpperCase(),
      nome: 'Cliente Mario',
      addetto: MARIO_ADDETTO,
      pdv: MARIO_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        { driver: 'fisso', state: 'inserito', importo: '20.00' },
      ],
    });
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFLUIGI').toUpperCase(),
      nome: 'Cliente Luigi',
      addetto: LUIGI_ADDETTO,
      pdv: LUIGI_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });

    // L'operatore è associato SOLO all'addetto di Mario (match case-insensitive).
    await setRole(pool, session.profileId, 'operatore', [MARIO_ADDETTO.toLowerCase()]);

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    // Vede la riga di Mario...
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });
    // ...e NON quella di Luigi (nessun leakage del tenant).
    assert.equal(
      await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).count(),
      0, 'operator must NOT see Luigi gettone row',
    );

    // Solo una riga gettone totale presente.
    const allRows = await page.locator('[data-testid^="row-gettone-"]:not([data-testid^="row-gettone-detail-"]):not([data-testid^="row-gettone-sim-"])').count();
    assert.equal(allRows, 1, 'operator must see exactly one gettone row');
    await page.getByTestId('button-gettone-open-estimated-detail').click();
    const operatorDetail = page.getByTestId('dialog-gettone-detail');
    await operatorDetail.waitFor({ state: 'visible' });
    const operatorDetailText = await operatorDetail.innerText();
    assert.ok(operatorDetailText.includes('Cliente Mario'));
    assert.ok(!operatorDetailText.includes('Cliente Luigi'), 'detail must keep the operator customer perimeter');
    await operatorDetail.getByTestId(`button-gettone-audit-open-${operatorJourney}`).waitFor({ state: 'visible' });

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 3 (Task #195): tab "Dettaglio" (ReportView) — le righe aggregate
// rendono i valori attesi e il selettore di dimensione funziona.
// A differenza dell'Analisi gettoni le righe della tab Dettaglio non sono
// espandibili, ma il selettore "Raggruppa per" (`button-report-dim-*`) cambia
// il grouping a runtime: senza questo test una regressione del rendering o del
// re-grouping di ReportView passerebbe inosservata.
// ---------------------------------------------------------------------------
test('scenario 3: admin sees the Dettaglio report rows and the dimension switcher works', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMARIO').toUpperCase(),
      nome: 'Cliente Mario',
      addetto: MARIO_ADDETTO,
      pdv: MARIO_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        { driver: 'fisso', state: 'inserito', importo: '20.00' },
      ],
    });
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFLUIGI').toUpperCase(),
      nome: 'Cliente Luigi',
      addetto: LUIGI_ADDETTO,
      pdv: LUIGI_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await context.newPage();
    await page.goto(`${BASE}/customer-journey`, { waitUntil: 'networkidle' });
    // Reportistica -> tab "Dettaglio".
    await page.getByTestId('tab-report').click();
    await page.getByTestId('button-report-tab-dettaglio').click();

    // Default dim = "negozio": una riga per PDV. Verifica i valori di Mario.
    const milanoReportRow = page.getByTestId(`row-report-${MARIO_PDV}`);
    await milanoReportRow.waitFor({ state: 'visible', timeout: 15000 });
    // Card riepilogative: solo Clienti, Contratti e Contratti attivi (nessun Valore totale).
    await page.getByTestId('card-report-total-clienti').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('card-report-total-contratti').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('card-report-total-attivati').waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.getByTestId('card-report-total-valore').count(),
      0, 'Valore totale KPI card must not be rendered in Dettaglio',
    );
    assert.equal(
      await page.getByTestId(`text-report-valore-${MARIO_PDV}`).count(),
      0, 'Valore cell must not be rendered in Dettaglio rows',
    );
    const dettaglioHeaders = await milanoReportRow.locator('xpath=ancestor::table[1]//thead//th').allInnerTexts();
    assert.deepEqual(
      dettaglioHeaders.map((h) => h.trim()),
      ['PDV origine', 'Clienti', 'Contratti', 'Attivi'],
      'Dettaglio table must have exactly 4 columns without Valore',
    );
    assert.equal(
      (await page.getByTestId(`text-report-label-${MARIO_PDV}`).innerText()).trim(),
      MARIO_PDV, 'Milano report row shows the PDV label',
    );
    assert.equal(
      (await page.getByTestId(`text-report-clienti-${MARIO_PDV}`).innerText()).trim(),
      '1', 'Milano report row: 1 cliente',
    );
    assert.equal(
      (await page.getByTestId(`text-report-contratti-${MARIO_PDV}`).innerText()).trim(),
      '3', 'Milano report row: 3 contratti (mobile + energia + fisso)',
    );
    assert.equal(
      (await page.getByTestId(`text-report-attivati-${MARIO_PDV}`).innerText()).trim(),
      '3', 'Milano report row: 3 contratti attivi',
    );
    // Anche la riga del PDV di Luigi è presente nel grouping per negozio.
    await page.getByTestId(`row-report-${LUIGI_PDV}`).waitFor({ state: 'visible', timeout: 10000 });

    // Interazione: cambia il grouping su "addetto" -> compaiono le righe addetto
    // e spariscono quelle PDV.
    await page.getByTestId('button-report-dim-addetto').click();
    await page.getByTestId(`row-report-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-report-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.getByTestId(`row-report-${MARIO_PDV}`).count(),
      0, 'PDV rows must disappear after switching grouping to addetto',
    );
    assert.equal(
      (await page.getByTestId(`text-report-contratti-${MARIO_ADDETTO}`).innerText()).trim(),
      '3', 'Mario addetto report row: 3 contratti',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 4 (Task #199): i filtri condivisi (negozio/PDV) narrowano davvero
// le tabelle report. La logica del predicato `matchesCjFilters` è coperta dai
// test puri di `customer-journey-report.test.mjs`, ma nessun test verificava
// che interagire col CONTROLLO di filtro nella barra condivisa re-renderizzi
// le tabelle Dettaglio e Analisi gettoni con il sottoinsieme corretto. Una
// regressione di wiring tra il <Select> negozio e la tabella renderizzata
// passerebbe inosservata.
// ---------------------------------------------------------------------------
test('scenario 4: the shared store (PDV) filter narrows both the Dettaglio and gettone tables', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    // Journey con data "now()": trigger abbassato così il floor gettone non le esclude.
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMARIO').toUpperCase(),
      nome: 'Cliente Mario',
      addetto: MARIO_ADDETTO,
      pdv: MARIO_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        { driver: 'fisso', state: 'inserito', importo: '20.00' },
      ],
    });
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFLUIGI').toUpperCase(),
      nome: 'Cliente Luigi',
      addetto: LUIGI_ADDETTO,
      pdv: LUIGI_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await context.newPage();
    await page.goto(`${BASE}/customer-journey`, { waitUntil: 'networkidle' });
    const resetSchedeDate = page.getByTestId('button-schede-reset-date');
    if (await resetSchedeDate.isVisible().catch(() => false)) {
      await resetSchedeDate.click();
    }
    await page.getByTestId('tab-report').click();
    await page.getByTestId('button-report-tab-dettaglio').click();

    // Entrambi i PDV sono presenti prima di filtrare.
    await page.getByTestId(`row-report-${MARIO_PDV}`).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId(`row-report-${LUIGI_PDV}`).waitFor({ state: 'visible', timeout: 10000 });

    // Applica il filtro Negozio = PDV di Mario tramite il controllo <Select>.
    await page.getByTestId('select-filter-negozio').click();
    await page.getByTestId(`option-select-filter-negozio-${MARIO_PDV}`).click();
    await page.keyboard.press('Escape');

    // La tabella Dettaglio si restringe alla sola riga di Mario.
    await page.getByTestId(`row-report-${MARIO_PDV}`).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-report-${LUIGI_PDV}`).waitFor({ state: 'detached', timeout: 10000 });
    assert.equal(
      await page.getByTestId(`row-report-${LUIGI_PDV}`).count(),
      0, 'Luigi PDV report row must disappear once the store filter is applied',
    );

    // Il filtro è condiviso: anche l'Analisi gettoni (per addetto) si restringe.
    await page.getByTestId('button-report-tab-analisi').click();
    await page.getByTestId('button-gettone-dim-addetto').click();
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).count(),
      0, 'Luigi gettone row must disappear under the active store filter',
    );
    await page.getByTestId('button-gettone-open-estimated-detail').click();
    const filteredAudit = page.getByTestId('dialog-gettone-detail');
    await filteredAudit.waitFor({ state: 'visible' });
    const filteredAuditText = await filteredAudit.innerText();
    assert.ok(filteredAuditText.includes('Cliente Mario'));
    assert.ok(!filteredAuditText.includes('Cliente Luigi'), 'detail must inherit the active PDV filter');
    await page.keyboard.press('Escape');
    await filteredAudit.waitFor({ state: 'detached' });

    // Multi-selezione (Task #466): aggiungendo anche il PDV di Luigi entrambe
    // le righe tornano visibili (semantica OR fra i negozi selezionati).
    await page.getByTestId('select-filter-negozio').click();
    await page.getByTestId(`option-select-filter-negozio-${LUIGI_PDV}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });

    // "Tutti i negozi" azzera la selezione multipla: tutto resta visibile e il
    // filtro non è più attivo.
    await page.getByTestId('select-filter-negozio').click();
    await page.getByTestId('option-select-filter-negozio-all').click();
    await page.keyboard.press('Escape');
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });

    // Riapplica il filtro sul solo PDV di Mario e azzera con il reset globale.
    await page.getByTestId('select-filter-negozio').click();
    await page.getByTestId(`option-select-filter-negozio-${MARIO_PDV}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'detached', timeout: 10000 });

    // Azzerando il filtro torna anche Luigi.
    await page.getByTestId('button-reset-filters').click();
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 5 (Task #199, aggiornato Task #232): il filtro a intervallo
// dell'Analisi gettoni (`input-gettone-date-from`/`input-gettone-date-to`) ora
// ragiona per data di INSERIMENTO della SIM, non per data attivazione.
// `filterGettoneByInsertDate` è coperta dai test puri, ma il wiring tra gli
// <Input type="date"> e la tabella gettone re-renderizzata no. Seminiamo due
// journey con date di inserimento SIM diverse e verifichiamo che impostare il
// range escluda la coorte fuori intervallo.
// ---------------------------------------------------------------------------
test('scenario 5: the SIM-insertion date range filter narrows the gettone cohort', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    // Mario inserisce a marzo, Luigi a gennaio: un range a febbraio li separa.
    // `dataInserimento` di journey si applica a tutti gli item (la coorte usa
    // la SIM mobile più vecchia). `openedAt` resta coerente per la finestra T0.
    // Trigger abbassato a inizio gennaio così il floor (per data attivazione)
    // non esclude nessuna delle due: il test isola il filtro per inserimento.
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMARIO').toUpperCase(),
      nome: 'Cliente Mario',
      addetto: MARIO_ADDETTO,
      pdv: MARIO_PDV,
      openedAt: '2026-03-15T10:00:00Z',
      dataInserimento: '2026-03-15T10:00:00Z',
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        { driver: 'fisso', state: 'inserito', importo: '20.00' },
      ],
    });
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFLUIGI').toUpperCase(),
      nome: 'Cliente Luigi',
      addetto: LUIGI_ADDETTO,
      pdv: LUIGI_PDV,
      openedAt: '2026-01-10T10:00:00Z',
      dataInserimento: '2026-01-10T10:00:00Z',
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context, { keepDefaultDate: true });

    // Con triggerDate = 2026-01-01, il filtro "Inserimento SIM dal–al" parte
    // di default su 2026-01-01..2026-01-31: solo Luigi (gennaio) è visibile.
    assert.equal(await page.getByTestId('input-gettone-date-from').inputValue(), '2026-01-01');
    assert.equal(await page.getByTestId('input-gettone-date-to').inputValue(), '2026-01-31');
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(
      await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).count(),
      0, 'Mario (Mar) must be excluded by the default Jan trigger-month range',
    );

    // Selezionando un altro mese in "Mese di apertura journey" (2026-03), il
    // filtro Inserimento SIM dal–al si allinea al 01/03..31/03 (solo Mario).
    await page.getByTestId('input-trigger-date').fill('2026-03');
    assert.equal(await page.getByTestId('input-gettone-date-from').inputValue(), '2026-03-01');
    assert.equal(await page.getByTestId('input-gettone-date-to').inputValue(), '2026-03-31');
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'detached', timeout: 10000 });

    // Azzerando le date, entrambe le coorti diventano visibili.
    await page.getByTestId('button-gettone-reset-date').click();
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });

    // "dal 2026-02-01" => resta solo Mario (marzo), Luigi (gennaio) esce.
    await page.getByTestId('input-gettone-date-from').fill('2026-02-01');
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'detached', timeout: 10000 });
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).count(),
      0, 'Luigi (Jan) must be excluded by a "from 2026-02-01" filter',
    );

    // Azzera le date: tornano entrambe.
    await page.getByTestId('button-gettone-reset-date').click();
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });

    // "al 2026-02-01" => resta solo Luigi (gennaio), Mario (marzo) esce.
    await page.getByTestId('input-gettone-date-to').fill('2026-02-01');
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'detached', timeout: 10000 });
    await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).count(),
      0, 'Mario (Mar) must be excluded by a "to 2026-02-01" filter',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 6 (Task #198): contratti ANNULLATI/KO esclusi da attivi/saturazione/
// fatturato. I report e l'Analisi gettoni escludono per design gli item in stato
// ko/stornato/annullato (isCjItemActive in shared/customerJourney.ts). Una
// regressione che li contasse di nuovo nella sotto-tabella gettone o nella riga
// Dettaglio NON sarebbe rilevata dagli scenari 1-3 (che seminano solo item
// attivi). Qui seminiamo una journey con una pista cross-sell ATTIVA (energia)
// e una ANNULLATA (fisso) accanto alla SIM mobile: la vista deve contare 1
// pista (20% / 20€), non 2 (40% / 30€), e la riga Dettaglio 2 contratti attivi
// su 3, non 3.
// ---------------------------------------------------------------------------
test('scenario 6: i contratti annullati/rifiutati sono esclusi da attivi, saturazione e fatturato', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    // Journey con data "now()": trigger abbassato così il floor gettone non le esclude.
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    const jAnna = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFANNA').toUpperCase(),
      nome: 'Cliente Anna',
      addetto: ANNA_ADDETTO,
      pdv: ANNA_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        // Contratto cross-sell ANNULLATO: NON deve contare come pista attiva.
        { driver: 'fisso', state: 'annullato', importo: '20.00' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    // --- Analisi gettoni: la riga addetto conta 1 cliente con cross-sell.
    const annaRow = page.getByTestId(`row-gettone-${ANNA_ADDETTO}`);
    await annaRow.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(
      (await page.getByTestId(`text-gettone-clienti-${ANNA_ADDETTO}`).innerText()).trim(),
      '1', 'riga Anna: 1 cliente',
    );
    assert.equal(
      (await page.getByTestId(`text-gettone-conprodotti-${ANNA_ADDETTO}`).innerText()).trim(),
      '1', 'riga Anna: 1 cliente con cross-sell (solo energia, fisso annullato escluso)',
    );
    // Fatturato = 20€ (1 pista), NON 30€ (che sarebbe 2 piste se contasse l'annullato).
    const fatturato = (await page.getByTestId(`text-gettone-fatturato-${ANNA_ADDETTO}`).innerText()).trim();
    assert.ok(fatturato.includes('20'), `il fatturato di Anna deve essere 20€ (1 pista), trovato "${fatturato}"`);
    assert.ok(!fatturato.includes('30'), `il fatturato di Anna NON deve essere 30€ (annullato conteggiato), trovato "${fatturato}"`);

    // Espandi la riga: la sotto-tabella mostra 1/5 piste e 20% saturazione.
    await annaRow.click();
    const detail = page.getByTestId(`row-gettone-detail-${ANNA_ADDETTO}`);
    await detail.waitFor({ state: 'visible', timeout: 10000 });
    const simRow = detail.getByTestId(`row-gettone-sim-${jAnna}`);
    await simRow.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await detail.getByTestId(`text-gettone-sim-saturazione-${jAnna}`).innerText()).trim(),
      '20%', 'la riga di dettaglio mostra 20% di saturazione (1/5 piste, fisso annullato escluso)',
    );
    const detailText = await detail.innerText();
    assert.ok(detailText.includes('1/5'), 'la riga di dettaglio mostra 1/5 piste attive (non 2/5)');
    assert.ok(!detailText.includes('2/5'), 'la riga di dettaglio NON deve mostrare 2/5 piste (annullato conteggiato)');
    assert.ok(!detailText.includes('40%'), 'la riga di dettaglio NON deve mostrare 40% di saturazione (annullato conteggiato)');

    // --- Tab "Dettaglio" (ReportView): 3 contratti totali, ma solo 2 attivi.
    await page.getByTestId('button-report-tab-dettaglio').click();
    await page.getByTestId('button-report-dim-addetto').click();
    const reportRow = page.getByTestId(`row-report-${ANNA_ADDETTO}`);
    await reportRow.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(
      (await page.getByTestId(`text-report-contratti-${ANNA_ADDETTO}`).innerText()).trim(),
      '3', 'riga report Anna: 3 contratti totali (mobile + energia + fisso)',
    );
    assert.equal(
      (await page.getByTestId(`text-report-attivati-${ANNA_ADDETTO}`).innerText()).trim(),
      '2', 'riga report Anna: 2 contratti attivi (fisso annullato escluso)',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 7 (Task #200): un cliente la cui SIM MOBILE è annullata/rifiutata è
// escluso dall'intera coorte gettone. Lo scenario 6 copre un cross-sell
// annullato accanto a una SIM ATTIVA; qui invece è la SIM mobile stessa ad
// essere in stato non attivo ("annullato"). `buildGettoneJourneys` richiede
// almeno una SIM mobile attiva (`simAttive >= 1`) perché una journey entri
// nella coorte: una regressione che ammettesse questi clienti li farebbe
// comparire come riga nell'Analisi gettoni. La logica pura è coperta dai test
// di `customer-journey-report.test.mjs`, ma NESSUN test UI verificava il
// rendering React di questa esclusione. Seminiamo Gina (SIM mobile annullata +
// cross-sell energia ATTIVO) accanto a Mario (SIM attiva): solo Mario deve
// comparire.
// ---------------------------------------------------------------------------
test('scenario 7: a customer whose mobile SIM is cancelled is excluded from the gettone cohort', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    // Journey con data "now()": trigger abbassato così il floor gettone non le esclude.
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    // Mario: SIM mobile ATTIVA + cross-sell => entra nella coorte.
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMARIO').toUpperCase(),
      nome: 'Cliente Mario',
      addetto: MARIO_ADDETTO,
      pdv: MARIO_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        { driver: 'fisso', state: 'inserito', importo: '20.00' },
      ],
    });
    // Gina: SIM mobile ANNULLATA + cross-sell ATTIVO => esclusa dalla coorte.
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFGINA').toUpperCase(),
      nome: 'Cliente Gina',
      addetto: GINA_ADDETTO,
      pdv: GINA_PDV,
      items: [
        { driver: 'mobile', state: 'annullato' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    // Mario (SIM attiva) compare nell'Analisi gettoni...
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });
    // ...mentre Gina (SIM mobile annullata) è esclusa dalla coorte.
    assert.equal(
      await page.getByTestId(`row-gettone-${GINA_ADDETTO}`).count(),
      0, 'Gina (cancelled mobile SIM) must NOT appear in the gettone analysis',
    );

    // Solo una riga gettone totale presente (quella di Mario).
    const allRows = await page.locator('[data-testid^="row-gettone-"]:not([data-testid^="row-gettone-detail-"]):not([data-testid^="row-gettone-sim-"])').count();
    assert.equal(allRows, 1, 'exactly one gettone row (Mario); the cancelled-SIM customer is excluded');

    // Sanity check sulla tab "Dettaglio": Gina è comunque presente come riga
    // report (i suoi contratti esistono), così l'esclusione è specifica della
    // coorte gettone e non un effetto di un filtro globale.
    await page.getByTestId('button-report-tab-dettaglio').click();
    await page.getByTestId('button-report-dim-addetto').click();
    await page.getByTestId(`row-report-${GINA_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 8 (Task #229): il simulatore di scenari gettone. Accanto a
// "Saturazione attesa" (% clienti) c'è un selettore "Prodotti in più / cliente"
// (+1..+5). Combinati simulano "il X% dei clienti attiva +N prodotti" e il
// "Potenziale non espresso" si ricalcola di conseguenza. La logica pura
// (`gettoneIncremento` + il parametro `addProducts`) è coperta dai test puri di
// `customer-journey-report.test.mjs`; qui si protegge il WIRING React: lo stato
// `extraProdotti` threaded da parent a `AnalisiView`, le useMemo che rialimentano
// `gettoneTotals`, e il re-render della card Potenziale. Seminiamo un cliente con
// 2 piste cross-sell attive (energia + fisso) => 30€ maturato. Default (+5,
// 100%) => potenziale pieno residuo 120-30 = 90€. Con +1 (=> 3 piste, 40€) il
// potenziale scende a 10€; al 50% si dimezza.
// ---------------------------------------------------------------------------
test('scenario 8: the gettone scenario simulator recomputes the projected potential', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  try {
    // Journey con data "now()": trigger abbassato così il floor gettone non le esclude.
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMARIO').toUpperCase(),
      nome: 'Cliente Mario',
      addetto: MARIO_ADDETTO,
      pdv: MARIO_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '50.00' },
        { driver: 'fisso', state: 'inserito', importo: '20.00' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });

    const potenzialeText = () => page.getByTestId('text-gettone-potenziale').innerText();

    // Default (+5, 100%): potenziale pieno residuo 90€.
    assert.ok(
      (await potenzialeText()).includes('90'),
      `il potenziale di default (+5, 100%) deve essere 90€, trovato "${await potenzialeText()}"`,
    );

    // Cambia "Prodotti in più" a +1 => 3 piste (40€) => potenziale 10€.
    await page.getByTestId('select-gettone-prodotti').click();
    await page.getByTestId('option-gettone-prodotti-1').click();
    await assert.doesNotReject(async () => {
      await page.getByText('Potenziale non espresso').waitFor({ state: 'visible', timeout: 5000 });
    });
    // attende l'aggiornamento del valore (10€), non più 90€.
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="text-gettone-potenziale"]');
        return !!el && el.textContent.includes('10') && !el.textContent.includes('90');
      },
      { timeout: 10000 },
    );

    // Lo scenario è descritto in chiaro.
    const scenarioText = (await page.getByTestId('text-gettone-scenario').innerText()).trim();
    assert.ok(scenarioText.includes('+1'), `il testo scenario deve citare +1, trovato "${scenarioText}"`);
    assert.ok(scenarioText.includes('100%'), `il testo scenario deve citare 100%, trovato "${scenarioText}"`);

    // Riduci la saturazione al 50% (resta +1): potenziale 10€ * 50% = 5€.
    await page.getByTestId('select-gettone-saturation').click();
    await page.getByText('50%', { exact: true }).click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="text-gettone-potenziale"]');
        return !!el && el.textContent.includes('5') && !el.textContent.includes('10');
      },
      { timeout: 10000 },
    );

    // Il fatturato maturato resta invariato dallo scenario (30€): è già maturato.
    assert.ok(
      (await page.getByTestId('text-gettone-fatturato').innerText()).includes('30'),
      'il fatturato maturato non cambia con lo scenario',
    );

    // "Azzera scenario" riporta saturazione=100% e prodotti=+5 (potenziale 90€).
    await page.getByTestId('button-gettone-reset-scenario').click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="text-gettone-potenziale"]');
        return !!el && el.textContent.includes('90');
      },
      { timeout: 10000 },
    );
    const baseScenario = (await page.getByTestId('text-gettone-scenario').innerText()).trim();
    assert.ok(
      baseScenario.toLowerCase().includes('base'),
      `dopo l'azzeramento il testo deve indicare lo scenario base, trovato "${baseScenario}"`,
    );
    // Il pulsante di reset sparisce quando si è tornati al base.
    assert.equal(
      await page.getByTestId('button-gettone-reset-scenario').count(),
      0, 'il pulsante "Azzera scenario" non è mostrato nello scenario base',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 9 (regressione del bug "floor solo per admin"): il floor alla data
// trigger dell'Analisi gettoni deve valere ANCHE per gli operatori. Storicamente
// `configQuery` era `enabled: isAdmin`, quindi gli operatori non caricavano la
// config e vedevano SIM antecedenti al cutover. Qui semina, per lo stesso
// operatore, una journey PRE-trigger (deve sparire) e una POST-trigger (deve
// restare): se il floor non fosse applicato all'operatore comparirebbero
// entrambe le righe addetto.
// ---------------------------------------------------------------------------
test('scenario 9: the gettone trigger floor is enforced for operators too', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone UI Test', organizationName: uniq('CJGettoneUI') });
  const browser = await launchBrowser();
  // Addetti dedicati: uno PRE-trigger, uno POST-trigger, entrambi dell'operatore.
  const PRE_ADDETTO = `PRE FLOOR ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
  const POST_ADDETTO = `POST FLOOR ${crypto.randomBytes(3).toString('hex')}`.toUpperCase();
  try {
    // Trigger al 2026-06-15: la SIM attivata prima è fuori cohort, quella dopo dentro.
    await setCjTriggerDate(pool, session.orgId, '2026-06-15');
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFPRE').toUpperCase(),
      nome: 'Cliente Pre',
      addetto: PRE_ADDETTO,
      pdv: MARIO_PDV,
      openedAt: '2026-06-01', // attivazione SIM PRIMA del trigger => floored out
      dataInserimento: '2026-06-01',
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFPOST').toUpperCase(),
      nome: 'Cliente Post',
      addetto: POST_ADDETTO,
      pdv: LUIGI_PDV,
      openedAt: '2026-06-20', // attivazione SIM DOPO il trigger => in cohort
      dataInserimento: '2026-06-20',
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'energia', state: 'inserito', importo: '30.00' },
      ],
    });

    // Operatore associato a ENTRAMBI gli addetti: la sola cosa che esclude la
    // riga PRE è il floor, non l'isolamento per addetto.
    await setRole(pool, session.profileId, 'operatore', [
      PRE_ADDETTO.toLowerCase(),
      POST_ADDETTO.toLowerCase(),
    ]);

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    // La riga POST-trigger c'è...
    await page.getByTestId(`row-gettone-${POST_ADDETTO}`).waitFor({ state: 'visible', timeout: 15000 });
    // ...la PRE-trigger NO (floored anche per l'operatore).
    assert.equal(
      await page.getByTestId(`row-gettone-${PRE_ADDETTO}`).count(),
      0, 'la riga PRE-trigger deve essere esclusa dal floor anche per l\'operatore',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 10 (Task #648/#651): filtri indipendenti per PDV origine/destinazione
// e ragione sociale, applicati sia alle Schede sia al Dettaglio report; su
// viewport mobile devono restare raggiungibili senza overflow. Coorti conserva
// i propri filtri locali e non eredita quelli condivisi.
// ---------------------------------------------------------------------------
test('scenario 10: shared filters stay independent and usable on mobile without changing Coorti', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Filter UI Test', organizationName: uniq('CJFilterUI') });
  const browser = await launchBrowser();
  const token = crypto.randomBytes(3).toString('hex').toUpperCase();
  const marioOrigin = `ORIGINE MILANO ${token}`;
  const marioDestination = `DESTINAZIONE MILANO ${token}`;
  const marioManualDestination = `MANUALE CJ MARIO ${token}`;
  const luigiOrigin = `ORIGINE ROMA ${token}`;
  const luigiDestination = `DESTINAZIONE ROMA ${token}`;
  const luigiManualDestination = `MANUALE CJ LUIGI ${token}`;
  const marioCompany = `ALFA TELECOM ${token} SRL`;
  const marioKey = uniq('CFORIGINE').toUpperCase();
  const luigiKey = uniq('CFDESTINAZIONE').toUpperCase();
  const luigiCompany = `BETA SERVIZI ${token} SRL`;
  let marioId;
  let luigiId;
  try {
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    marioId = await seedJourney(pool, session.orgId, {
      customerKey: marioKey,
      nome: 'Contatto Mario',
      customerType: 'azienda',
      ragioneSociale: marioCompany,
      addetto: MARIO_ADDETTO,
      items: [
        { driver: 'mobile', state: 'inserito', pdvOrigine: marioOrigin, pdvDestinazione: marioManualDestination },
        { driver: 'energia', state: 'inserito', importo: '50.00', pdvOrigine: marioOrigin, pdvDestinazione: marioManualDestination },
        { driver: 'fisso', state: 'inserito', importo: '20.00', pdvOrigine: marioOrigin, pdvDestinazione: null },
      ],
    });
    luigiId = await seedJourney(pool, session.orgId, {
      customerKey: luigiKey,
      nome: 'Contatto Luigi',
      customerType: 'azienda',
      ragioneSociale: luigiCompany,
      addetto: LUIGI_ADDETTO,
      items: [
        { driver: 'mobile', state: 'inserito', pdvOrigine: luigiOrigin, pdvDestinazione: luigiManualDestination },
        { driver: 'energia', state: 'inserito', importo: '30.00', pdvOrigine: luigiOrigin, pdvDestinazione: luigiManualDestination },
      ],
    });
    await attachSaleDestination(pool, session.orgId, marioId, 'mobile', marioDestination);
    await attachSaleDestination(pool, session.orgId, marioId, 'energia', marioDestination);
    // The third Mario sale intentionally has no effective destination; its
    // manually entered destination must not be used as a substitute.
    await attachSaleDestination(pool, session.orgId, luigiId, 'mobile', luigiDestination);
    await attachSaleDestination(pool, session.orgId, luigiId, 'energia', luigiDestination);

    const context = await newAuthedContext(browser, session, { mobile: true });
    const page = await context.newPage();
    await page.goto(`${BASE}/customer-journey`, { waitUntil: 'networkidle' });

    const assertNoMobileOverflow = async (view) => {
      const dimensions = await page.evaluate(() => ({
        width: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
      }));
      assert.ok(
        dimensions.documentWidth <= dimensions.width,
        `${view}: document must not scroll horizontally at ${dimensions.width}px (content ${dimensions.documentWidth}px)`,
      );
    };
    const assertFilterFits = async (testid) => {
      const control = page.getByTestId(testid);
      await control.scrollIntoViewIfNeeded();
      assert.ok(await control.isVisible(), `${testid} must remain visible on mobile`);
      const box = await control.boundingBox();
      assert.ok(box, `${testid} must have a mobile hit target`);
      assert.ok(box.x >= 0 && box.x + box.width <= 375, `${testid} must fit within the 375px viewport`);
    };
    const sharedFilterIds = [
      'select-filter-pdv-origine',
      'select-filter-pdv-destinazione',
      'input-filter-ragione-sociale',
    ];
    await assertNoMobileOverflow('Schede');
    for (const testid of sharedFilterIds) await assertFilterFits(testid);
    const originTop = await page.getByTestId(sharedFilterIds[0]).evaluate(el => el.getBoundingClientRect().top);
    const destinationTop = await page.getByTestId(sharedFilterIds[1]).evaluate(el => el.getBoundingClientRect().top);
    const companyTop = await page.getByTestId(sharedFilterIds[2]).evaluate(el => el.getBoundingClientRect().top);
    assert.ok(originTop < destinationTop && destinationTop < companyTop, 'shared filters must stack without overlapping on mobile');

    // Le Schede usano il PDV origine e la ragione sociale dedicata.
    const resetDateBtn10 = page.getByTestId('button-schede-reset-date');
    if (await resetDateBtn10.isVisible().catch(() => false)) {
      await resetDateBtn10.click();
    }
    await page.getByTestId(`card-journey-${marioId}`).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId(`card-journey-${luigiId}`).waitFor({ state: 'visible', timeout: 10000 });
    const marioMobileItem = await pool.query(
      `SELECT id FROM customer_journey_items WHERE journey_id=$1 AND driver='mobile' LIMIT 1`,
      [marioId],
    );
    await page.getByTestId(`card-journey-${marioId}`).click();
    const effectiveDestinationCell = page.getByTestId(`text-pdv-destinazione-effettiva-${marioMobileItem.rows[0].id}`);
    await effectiveDestinationCell.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await effectiveDestinationCell.innerText()).trim(), marioDestination);
    assert.equal(
      (await page.getByTestId(`text-pdv-destinazione-manuale-${marioMobileItem.rows[0].id}`).innerText()).trim(),
      marioManualDestination,
      'the separately edited CJ destination remains unchanged',
    );
    await page.getByTestId('button-back').click();
    await page.getByTestId('select-filter-pdv-origine').waitFor({ state: 'visible' });
    await page.getByTestId('select-filter-pdv-origine').click();
    const originSearch = page.getByPlaceholder('Cerca PDV origine...');
    await originSearch.waitFor({ state: 'visible' });
    assert.ok((await originSearch.boundingBox()).x >= 0, 'origin search must be reachable on mobile');
    await assertNoMobileOverflow('Schede origin menu');
    await page.getByTestId(`option-select-filter-pdv-origine-${marioOrigin}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId(`card-journey-${marioId}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`card-journey-${luigiId}`).count(), 0, 'origin filter must hide the other journey');
    await assertNoMobileOverflow('Schede with origin selected');

    // I download di Schede devono contenere lo stesso insieme di clienti
    // mostrato dalla UI quando origine, destinazione e ragione sociale sono
    // selezionati insieme (ricerca parziale e case-insensitive).
    await page.getByTestId('select-filter-pdv-destinazione').click();
    await page.getByTestId(`option-select-filter-pdv-destinazione-${marioDestination}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId('input-filter-ragione-sociale').fill(`telecom ${token.toLowerCase()}`);
    await page.getByTestId(`card-journey-${marioId}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`card-journey-${luigiId}`).count(), 0);
    const visibleJourneyNames = await page.locator('[data-testid^="card-journey-"]').evaluateAll(cards =>
      cards.filter(card => card.getClientRects().length > 0).map(card => {
        const id = card.getAttribute('data-testid').slice('card-journey-'.length);
        return document.querySelector(`[data-testid="text-journey-name-${id}"]`)?.textContent?.trim();
      }).filter(Boolean));

    const excelPending = page.waitForEvent('download');
    await page.getByTestId('button-export-list-excel').click();
    const excelDownload = await excelPending;
    const excelBook = XLSX.read(fs.readFileSync(await excelDownload.path()), { type: 'buffer' });
    const excelRows = XLSX.utils.sheet_to_json(excelBook.Sheets.Elenco, { header: 1, defval: '' });
    const excelHeaderIndex = excelRows.findIndex(row => row[0] === 'Cliente');
    assert.notEqual(excelHeaderIndex, -1, 'Excel list must contain the client header');
    assert.deepEqual(
      excelRows.slice(excelHeaderIndex + 1).map(row => row[0]).filter(Boolean),
      visibleJourneyNames,
      'Excel client rows must exactly match the visible Schede cards',
    );

    const pdfPending = page.waitForEvent('download');
    await page.getByTestId('button-export-list-pdf').click();
    const pdfDownload = await pdfPending;
    const pdfText = pdfTextTokens(fs.readFileSync(await pdfDownload.path())).join(' ').replace(/\s+/g, '');
    for (const name of visibleJourneyNames) {
      assert.ok(pdfText.includes(name.replace(/\s+/g, '')), `PDF must include visible client ${name}`);
    }
    assert.ok(!pdfText.includes(`BETASERVIZI${token}SRL`), 'PDF must not include the filtered-out client');

    await page.getByTestId('button-reset-filters').click();
    await page.getByTestId(`card-journey-${luigiId}`).waitFor({ state: 'visible' });
    await page.getByTestId('input-filter-ragione-sociale').fill(`telecom ${token.toLowerCase()}`);
    await page.getByTestId(`card-journey-${marioId}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`card-journey-${luigiId}`).count(), 0, 'partial case-insensitive ragione sociale filter must hide the other journey');
    await assertNoMobileOverflow('Schede with company selected');

    // Reportistica uses the actual destination, with missing destination as
    // an explicit option; origin is never substituted for it.
    await page.getByTestId('button-reset-filters').click();
    await page.getByTestId('tab-report').click();
    await page.getByTestId('button-report-tab-dettaglio').click();
    await page.getByTestId('button-report-attribution-destinazione').click();
    await assertNoMobileOverflow('Reportistica');
    for (const testid of sharedFilterIds) await assertFilterFits(testid);
    await page.getByTestId(`row-report-${marioDestination}`).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId(`row-report-${luigiDestination}`).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-report-${CJ_NO_DESTINATION_FILTER_VALUE}`).waitFor({ state: 'visible', timeout: 10000 });

    await page.getByTestId('select-filter-pdv-destinazione').click();
    const destinationSearch = page.getByPlaceholder('Cerca PDV destinazione effettiva...');
    await destinationSearch.waitFor({ state: 'visible' });
    assert.ok((await destinationSearch.boundingBox()).x >= 0, 'destination search must be reachable on mobile');
    await assertNoMobileOverflow('Reportistica destination menu');
    await page.getByTestId(`option-select-filter-pdv-destinazione-${marioDestination}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId('select-filter-pdv-origine').click();
    await page.getByTestId(`option-select-filter-pdv-origine-${marioOrigin}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId('input-filter-ragione-sociale').fill(`telecom ${token.toLowerCase()}`);
    await page.getByTestId(`row-report-${marioDestination}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`row-report-${CJ_NO_DESTINATION_FILTER_VALUE}`).count(), 0, 'destination filter must exclude rows without an effective destination');
    assert.equal(await page.getByTestId(`row-report-${luigiDestination}`).count(), 0, 'destination filter must hide unrelated destinations');
    await assertNoMobileOverflow('Reportistica with destination selected');
    await page.getByTestId('button-report-tab-analisi').click();
    await page.getByTestId('button-gettone-dim-addetto').click();
    await page.getByTestId(`row-gettone-${MARIO_ADDETTO}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await page.getByTestId(`row-gettone-${LUIGI_ADDETTO}`).count(), 0, 'the Analisi table must share destination filtering');

    // Anche l'Excel disponibile in Reportistica usa origine, destinazione e
    // ricerca parziale sulla ragione sociale, come la tabella filtrata.
    await page.getByTestId('cj-sim-diagnostics-export').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="cj-sim-diagnostics-export"]');
      return button && !button.disabled;
    });
    const reportExcelPending = page.waitForEvent('download');
    await page.getByTestId('cj-sim-diagnostics-export').click();
    const reportExcelDownload = await reportExcelPending;
    const reportWorkbook = XLSX.read(fs.readFileSync(await reportExcelDownload.path()), { type: 'buffer' });
    const contractRows = XLSX.utils.sheet_to_json(reportWorkbook.Sheets['Contratti SIM CJ'], { header: 1, defval: '' });
    const contractHeaderIndex = contractRows.findIndex(row => row[0] === 'ID CJ');
    assert.notEqual(contractHeaderIndex, -1, 'Reportistica Excel must contain the CJ contracts sheet');
    const exportedCustomerKeys = contractRows.slice(contractHeaderIndex + 1)
      .filter(row => row[0])
      .map(row => row[5]);
    assert.deepEqual(exportedCustomerKeys, [marioKey], 'Reportistica Excel must include only the filtered customer');
    assert.ok(!exportedCustomerKeys.includes(luigiKey), 'the filtered-out customer must not enter the Reportistica export');
    await page.getByTestId('button-report-tab-dettaglio').click();

    await page.getByTestId('button-reset-filters').click();
    await page.getByTestId('button-report-attribution-origine').click();
    await page.getByTestId('select-filter-pdv-destinazione').click();
    await page.getByTestId(`option-select-filter-pdv-destinazione-${CJ_NO_DESTINATION_FILTER_VALUE}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId(`row-report-${marioOrigin}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`row-report-${marioDestination}`).count(), 0, 'missing destination must not use the origin as a fallback');
    assert.equal(await page.getByTestId(`row-report-${luigiDestination}`).count(), 0, 'missing destination filter must hide rows with real destinations');
    await assertNoMobileOverflow('Reportistica with missing destination selected');

    await page.getByTestId('button-reset-filters').click();
    await page.getByTestId('select-filter-pdv-origine').click();
    await page.getByTestId(`option-select-filter-pdv-origine-${marioOrigin}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId(`row-report-${marioOrigin}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`row-report-${luigiOrigin}`).count(), 0, 'origin filter must independently hide rows from another origin');
    await assertNoMobileOverflow('Reportistica with origin selected');

    await page.getByTestId('button-reset-filters').click();
    await page.getByTestId('input-filter-ragione-sociale').fill(`telecom ${token.toLowerCase()}`);
    await page.getByTestId(`row-report-${marioOrigin}`).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId(`row-report-${luigiDestination}`).count(), 0, 'company filter must independently hide the other company');
    await assertNoMobileOverflow('Reportistica with company selected');

    // Le tre selezioni condivise non devono restringere lo storico Coorti; i
    // filtri locali della vista restano disponibili anche su schermo stretto.
    await page.getByTestId('select-filter-pdv-origine').click();
    await page.getByTestId(`option-select-filter-pdv-origine-${marioOrigin}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId('select-filter-pdv-destinazione').click();
    await page.getByTestId(`option-select-filter-pdv-destinazione-${marioDestination}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId('report-tab-coorti').click();
    const cohortReport = page.getByTestId('cohort-report');
    await cohortReport.waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(await page.getByTestId('select-filter-pdv-origine').count(), 0, 'shared origin filter stays local to Schede and standard reports');
    assert.equal(await page.getByTestId('select-filter-pdv-destinazione').count(), 0, 'shared destination filter stays local to Schede and standard reports');
    assert.equal(await page.getByTestId('input-filter-ragione-sociale').count(), 0, 'shared company filter stays local to Schede and standard reports');
    await cohortReport.getByTestId('cohort-advanced-details').locator('summary').click();
    const cohortShop = page.getByText('PDV SIM iniziale', { exact: true }).locator('..').getByRole('combobox');
    await cohortShop.scrollIntoViewIfNeeded();
    assert.ok(await cohortShop.isVisible(), 'Coorti keeps its own local shop filter');
    await cohortShop.click();
    await page.getByRole('option', { name: 'Tutti i negozi' }).click();
    await cohortReport.getByTestId('button-cohort-attribution-destinazione').click();
    await cohortShop.click();
    await page.getByRole('option', { name: 'Senza destinazione' }).waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await cohortReport.getByTestId('button-cohort-attribution-origine').click();
    const cohortClients = cohortReport.getByTestId('cohort-clients-panel');
    await cohortClients.getByText(marioCompany, { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await cohortClients.getByText(luigiCompany, { exact: true }).waitFor({ state: 'visible', timeout: 10000 });
    await assertNoMobileOverflow('Coorti with local filters');

    // L'operatore vede solo destinazioni delle proprie vendite anche nelle facet.
    await setRole(pool, session.profileId, 'operatore', [MARIO_ADDETTO]);
    await page.goto(`${BASE}/customer-journey`, { waitUntil: 'networkidle' });
    await page.getByTestId('tab-report').click();
    await page.getByTestId('button-report-tab-dettaglio').click();
    await page.getByTestId('button-report-attribution-destinazione').click();
    await page.getByTestId('select-filter-pdv-destinazione').click();
    await page.getByTestId(`option-select-filter-pdv-destinazione-${marioDestination}`).waitFor({ state: 'visible' });
    assert.equal(
      await page.getByTestId(`option-select-filter-pdv-destinazione-${luigiDestination}`).count(),
      0,
      'operator destination facets must not expose destinations from another addetto',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 11: una sola journey con vendite in due negozi. La SIM
// trigger e la pista che genera il gettone base sono in A; la SIM successiva e
// la relativa coppia smartphone eleggibile sono in B. La destinazione manuale
// resta un dato distinto e non deve influenzare l'attribuzione per negozio.
// ---------------------------------------------------------------------------
test('scenario 11: multi-store journey attribution can switch between sale origin and effective destination', async () => {
  const pool = await newPool();
  const session = await signup({
    prefix: 'cj_gettone_ui',
    fullName: 'CJ Gettone UI Test',
    organizationName: uniq('CJGettoneUI'),
  });
  const browser = await launchBrowser();
  try {
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    const triggerSaleId = `multi-store-trigger-${crypto.randomBytes(4).toString('hex')}`;
    const extraSaleId = `multi-store-extra-${crypto.randomBytes(4).toString('hex')}`;
    const triggerDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const extraDate = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    const extraIccid = `890000000000${crypto.randomInt(10_000_000, 99_999_999)}`;
    const journeyId = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFMULTISTORE').toUpperCase(),
      nome: 'Cliente Multi Negozio',
      openedAt: triggerDate,
      triggerSaleId,
      items: [
        {
          driver: 'mobile',
          state: 'inserito',
          pdvOrigine: MULTISTORE_PDV_A,
          pdvDestinazione: MULTISTORE_MANUAL_DESTINATION,
          dataInserimento: triggerDate,
          bisuiteSaleId: triggerSaleId,
          iccid: '89000000000000000011',
          cjTriggerMobile: true,
        },
        {
          driver: 'energia',
          state: 'inserito',
          pdvOrigine: MULTISTORE_PDV_A,
          pdvDestinazione: MULTISTORE_MANUAL_DESTINATION,
          dataInserimento: triggerDate,
        },
        {
          driver: 'mobile',
          state: 'inserito',
          pdvOrigine: MULTISTORE_PDV_B,
          pdvDestinazione: MULTISTORE_MANUAL_DESTINATION,
          dataInserimento: extraDate,
          bisuiteSaleId: extraSaleId,
          iccid: extraIccid,
        },
        {
          driver: 'telefono',
          state: 'inserito',
          pdvOrigine: MULTISTORE_PDV_B,
          pdvDestinazione: MULTISTORE_MANUAL_DESTINATION,
          dataInserimento: extraDate,
          bisuiteSaleId: extraSaleId,
          iccid: extraIccid,
          categoria: 'TELEFONIA',
          tipologia: 'SMARTPHONE',
        },
      ],
    });
    await attachSaleDestination(pool, session.orgId, journeyId, 'mobile', 'DESTINAZIONE EFFETTIVA A', 0, triggerSaleId);
    await attachSaleDestination(pool, session.orgId, journeyId, 'mobile', 'DESTINAZIONE EFFETTIVA B', 1, extraSaleId);

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);
    await page.getByTestId('button-gettone-dim-negozio').click();

    const rowA = page.getByTestId(`row-gettone-${MULTISTORE_PDV_A}`);
    const rowB = page.getByTestId(`row-gettone-${MULTISTORE_PDV_B}`);
    await rowA.waitFor({ state: 'visible', timeout: 15000 });
    await rowB.waitFor({ state: 'visible', timeout: 15000 });

    // Il KPI globale conta una sola journey/cliente, pur mostrando due SIM e
    // due righe nei gruppi negozio. La coppia apre un solo ramo premio extra.
    assert.equal((await page.getByTestId('text-gettone-clienti').innerText()).trim(), '1');
    assert.equal((await page.getByTestId('text-gettone-sim').innerText()).trim(), '2');
    assert.equal((await page.getByTestId('text-gettone-rami-sim').innerText()).trim(), '2');
    assert.match(await page.getByTestId('text-gettone-fatturato').innerText(), /40\s*€/);

    // Riepilogo: A riceve solo il gettone base; B la SIM successiva e l'extra.
    assert.equal((await page.getByTestId(`text-gettone-sim-${MULTISTORE_PDV_A}`).innerText()).trim(), '1');
    assert.equal((await page.getByTestId(`text-gettone-sim-${MULTISTORE_PDV_B}`).innerText()).trim(), '1');
    assert.equal((await page.getByTestId(`text-gettone-clienti-${MULTISTORE_PDV_A}`).innerText()).trim(), '1');
    assert.equal((await page.getByTestId(`text-gettone-clienti-${MULTISTORE_PDV_B}`).innerText()).trim(), '1');
    const summaryA = await page.getByTestId(`text-gettone-fatturato-${MULTISTORE_PDV_A}`).innerText();
    const summaryB = await page.getByTestId(`text-gettone-fatturato-${MULTISTORE_PDV_B}`).innerText();
    assert.match(summaryA, /Base\s+20\s*€/);
    assert.match(summaryA, /extra\s+—\s*\(0\)/i);
    assert.match(summaryB, /Base\s+—\s*·\s*extra\s+20\s*€/i);
    assert.match(summaryB, /\(1\)/);
    assert.equal(
      await page.getByTestId(`row-gettone-${MULTISTORE_MANUAL_DESTINATION}`).count(),
      0,
      'the manual destination is not used as the store grouping key',
    );

    await page.getByTestId('button-gettone-attribution-destinazione').click();
    const destinationA = page.getByTestId('row-gettone-DESTINAZIONE EFFETTIVA A');
    const destinationB = page.getByTestId('row-gettone-DESTINAZIONE EFFETTIVA B');
    await destinationA.waitFor({ state: 'visible', timeout: 10000 });
    await destinationB.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await page.getByTestId('text-gettone-clienti').innerText()).trim(), '1');
    assert.equal((await page.getByTestId('text-gettone-clienti-DESTINAZIONE EFFETTIVA A').innerText()).trim(), '1');
    assert.equal((await page.getByTestId('text-gettone-clienti-DESTINAZIONE EFFETTIVA B').innerText()).trim(), '1');

    // In vista Destinazione, anche le righe e i dettagli seguono la vendita
    // effettiva: base sulla destinazione della SIM iniziale, extra sulla
    // destinazione della coppia successiva.
    await destinationA.click();
    const detailA = page.getByTestId('row-gettone-detail-DESTINAZIONE EFFETTIVA A');
    await detailA.waitFor({ state: 'visible', timeout: 10000 });
    const journeyRowA = detailA.getByTestId(`row-gettone-sim-${journeyId}`);
    await journeyRowA.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await journeyRowA.locator('td').nth(1).innerText()).trim(), '1');
    assert.match(await journeyRowA.innerText(), /Base\s+20\s*€\s*·\s*extra\s+—/i);
    await destinationA.click();
    await detailA.waitFor({ state: 'detached', timeout: 10000 });

    await destinationB.click();
    const detailB = page.getByTestId('row-gettone-detail-DESTINAZIONE EFFETTIVA B');
    await detailB.waitFor({ state: 'visible', timeout: 10000 });
    const journeyRowB = detailB.getByTestId(`row-gettone-sim-${journeyId}`);
    await journeyRowB.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await journeyRowB.locator('td').nth(1).innerText()).trim(), '1');
    assert.match(await journeyRowB.innerText(), /Base\s+—\s*·\s*extra\s+20\s*€/i);

    // La destinazione manuale è stata persistita a parte per entrambi i PDV
    // origine e non viene sostituita né aggregata al posto dell'origine.
    const storedOriginsAndDestinations = await pool.query(
      `SELECT DISTINCT pdv_origine, pdv_destinazione
         FROM customer_journey_items WHERE journey_id = $1`,
      [journeyId],
    );
    assert.equal(storedOriginsAndDestinations.rows.length, 2);
    assert.ok(storedOriginsAndDestinations.rows.every(
      item => item.pdv_destinazione === MULTISTORE_MANUAL_DESTINATION,
    ));
    assert.deepEqual(
      new Set(storedOriginsAndDestinations.rows.map(item => item.pdv_origine)),
      new Set([MULTISTORE_PDV_A, MULTISTORE_PDV_B]),
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 12 (Task #703): ordinamento cliccabile sulle colonne, nuova colonna
// Saturazione e tab dedicato Saturazione (quadranti + grafico + classifica).
// ---------------------------------------------------------------------------
test('scenario 12: gettone column sorting, Saturazione column, and Saturazione tab work end-to-end', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Gettone Sort Sat', organizationName: uniq('CJGettoneSortSat') });
  const browser = await launchBrowser();
  try {
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
    // 3 addetti con combinazioni diverse di volume (SIM/clienti) vs saturazione:
    // - ALFA (PDV ALFA): 1 cliente, 4 piste => base 100€, pot 120€ => 83,3% (Alta efficienza)
    // - BETA (PDV BETA): 2 clienti, entrambi 0 piste => base 0€, pot 240€ => 0% (Grande opportunità)
    // - GAMMA (PDV GAMMA): 2 clienti, 4 piste (100€) + 2 piste (30€) => base 130€, pot 240€ => 54,2% (Top performer)
    const ALFA_ADD = `ALFA ADD ${tag}`;
    const BETA_ADD = `BETA ADD ${tag}`;
    const GAMMA_ADD = `GAMMA ADD ${tag}`;
    const ALFA_PDV = `PDV ALFA ${tag}`;
    const BETA_PDV = `PDV BETA ${tag}`;
    const GAMMA_PDV = `PDV GAMMA ${tag}`;
    const SOLO_EXTRA_PDV = `PDV SOLO EXTRA ${tag}`;

    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFALFA').toUpperCase(),
      nome: 'Cliente Alfa',
      addetto: ALFA_ADD,
      pdv: ALFA_PDV,
      pdvOrigine: ALFA_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'fisso', state: 'inserito' },
        { driver: 'energia', state: 'inserito' },
        { driver: 'assicurazioni', state: 'inserito' },
        { driver: 'protecta', state: 'inserito' },
      ],
    });
    for (let i = 1; i <= 2; i++) {
      await seedJourney(pool, session.orgId, {
        customerKey: uniq(`CFBETA${i}`).toUpperCase(),
        nome: `Cliente Beta ${i}`,
        addetto: BETA_ADD,
        pdv: BETA_PDV,
        pdvOrigine: BETA_PDV,
        items: [{ driver: 'mobile', state: 'inserito' }],
      });
    }
    const extraSaleId = crypto.randomInt(100000, 900000);
    const extraIccid = `8939000000${crypto.randomInt(10000000, 99999999)}`;
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFGAMMA1').toUpperCase(),
      nome: 'Cliente Gamma 1',
      addetto: GAMMA_ADD,
      pdv: GAMMA_PDV,
      pdvOrigine: GAMMA_PDV,
      items: [
        { driver: 'mobile', state: 'inserito', pdvOrigine: GAMMA_PDV },
        { driver: 'fisso', state: 'inserito', pdvOrigine: GAMMA_PDV },
        { driver: 'energia', state: 'inserito', pdvOrigine: GAMMA_PDV },
        { driver: 'assicurazioni', state: 'inserito', pdvOrigine: GAMMA_PDV },
        { driver: 'protecta', state: 'inserito', pdvOrigine: GAMMA_PDV },
        { driver: 'mobile', state: 'inserito', pdvOrigine: SOLO_EXTRA_PDV, bisuiteSaleId: extraSaleId, iccid: extraIccid },
        { driver: 'telefono', state: 'inserito', pdvOrigine: SOLO_EXTRA_PDV, bisuiteSaleId: extraSaleId, iccid: extraIccid, categoria: 'TELEFONIA', tipologia: 'SMARTPHONE' },
      ],
    });
    await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFGAMMA2').toUpperCase(),
      nome: 'Cliente Gamma 2',
      addetto: GAMMA_ADD,
      pdv: GAMMA_PDV,
      pdvOrigine: GAMMA_PDV,
      items: [
        { driver: 'mobile', state: 'inserito' },
        { driver: 'fisso', state: 'inserito' },
        { driver: 'energia', state: 'inserito' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    const rowLocator = page.locator('[data-testid^="row-gettone-"]:not([data-testid^="row-gettone-detail-"]):not([data-testid^="row-gettone-sim-"])');
    await page.getByTestId(`row-gettone-${GAMMA_ADD}`).waitFor({ state: 'visible', timeout: 15000 });

    const visibleRowKeys = async () => rowLocator.evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-testid')?.replace(/^row-gettone-/, '') ?? ''),
    );

    // Default: Stimato decrescente => GAMMA (150€), ALFA (100€), BETA (0€).
    assert.deepEqual(await visibleRowKeys(), [GAMMA_ADD, ALFA_ADD, BETA_ADD]);

    // Colonna Saturazione: percentuale + riferimento compatto base/totale.
    const alfaSatText = await page.getByTestId(`text-gettone-saturazione-${ALFA_ADD}`).innerText();
    assert.match(alfaSatText, /83,3%/);
    assert.match(alfaSatText, /100\s*€\s*\/\s*120\s*€/);
    const betaSatText = await page.getByTestId(`text-gettone-saturazione-${BETA_ADD}`).innerText();
    assert.match(betaSatText, /0%/);
    assert.match(betaSatText, /0\s*€\s*\/\s*240\s*€/);

    // Ordina per Addetto (label): primo click => asc (ALFA, BETA, GAMMA), secondo => desc.
    await page.getByTestId('button-gettone-sort-label').click();
    assert.deepEqual(await visibleRowKeys(), [ALFA_ADD, BETA_ADD, GAMMA_ADD]);
    await page.getByTestId('button-gettone-sort-label').click();
    assert.deepEqual(await visibleRowKeys(), [GAMMA_ADD, BETA_ADD, ALFA_ADD]);

    // Ordina per Saturazione: primo click => desc (ALFA 83,3%, GAMMA 54,2%, BETA 0%), secondo => asc.
    await page.getByTestId('button-gettone-sort-saturazionePotenzialePct').click();
    assert.deepEqual(await visibleRowKeys(), [ALFA_ADD, GAMMA_ADD, BETA_ADD]);
    await page.getByTestId('button-gettone-sort-saturazionePotenzialePct').click();
    assert.deepEqual(await visibleRowKeys(), [BETA_ADD, GAMMA_ADD, ALFA_ADD]);

    // Dimensione Negozio: il negozio senza aperture base (SOLO_EXTRA_PDV) mostra "—" e resta in fondo.
    await page.getByTestId('button-gettone-dim-negozio').click();
    await page.getByTestId(`row-gettone-${SOLO_EXTRA_PDV}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await page.getByTestId(`text-gettone-saturazione-${SOLO_EXTRA_PDV}`).innerText()).trim(),
      '—',
      'store without base openings displays — for saturation',
    );
    const pdvOrderAsc = await visibleRowKeys();
    assert.equal(pdvOrderAsc[pdvOrderAsc.length - 1], SOLO_EXTRA_PDV, 'null saturation stays at bottom in asc sort');

    // Tab dedicato Saturazione
    await page.getByTestId('button-gettone-dim-saturazione').click();
    await page.getByTestId('gettone-saturation-view').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('card-saturation-scatter').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('chart-saturation-scatter').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId('card-saturation-ranking').waitFor({ state: 'visible', timeout: 10000 });

    // Badge profilo attesi per Addetti (medie: pot 200€, sat 45,8%):
    // GAMMA (240€, 54,2%) => Top performer
    // ALFA (120€, 83,3%) => Alta efficienza
    // BETA (240€, 0%) => Grande opportunità
    assert.equal(
      (await page.getByTestId(`badge-saturation-quadrant-${GAMMA_ADD}`).innerText()).trim(),
      'Top performer',
    );
    assert.equal(
      (await page.getByTestId(`badge-saturation-quadrant-${ALFA_ADD}`).innerText()).trim(),
      'Alta efficienza',
    );
    assert.equal(
      (await page.getByTestId(`badge-saturation-quadrant-${BETA_ADD}`).innerText()).trim(),
      'Grande opportunità',
    );
    await page.getByTestId(`bar-saturation-${ALFA_ADD}`).waitFor({ state: 'visible' });

    // Ordinamento nella tabella classifica del tab Saturazione
    const satRows = page.locator('[data-testid^="row-saturation-"]');
    const satOrder = async () => satRows.evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-testid')?.replace(/^row-saturation-/, '') ?? ''),
    );
    assert.deepEqual(await satOrder(), [ALFA_ADD, GAMMA_ADD, BETA_ADD], 'default ranking order is saturation desc');
    await page.getByTestId('button-saturation-sort-fatturato').click();
    assert.deepEqual(await satOrder(), [GAMMA_ADD, ALFA_ADD, BETA_ADD], 'clicking Stimato re-sorts ranking');

    // Filtro per quadrante: clicca Grande opportunità => resta solo BETA
    await page.getByTestId('card-saturation-quadrant-grande_opportunita').click();
    assert.deepEqual(await satOrder(), [BETA_ADD]);
    await page.getByTestId('button-saturation-clear-quadrant').click();
    assert.equal((await satOrder()).length, 3);

    // Switch a Negozi nel tab Saturazione: compare selettore Origine / Destinazione
    await page.getByTestId('button-saturation-entity-negozio').click();
    await page.getByTestId('saturation-pdv-attribution').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-saturation-${SOLO_EXTRA_PDV}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await page.getByTestId(`badge-saturation-quadrant-${SOLO_EXTRA_PDV}`).innerText()).trim(),
      'Senza aperture base',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 13 (Task #706): espansione dettaglio clienti dalla classifica del
// tab Saturazione (Addetti + Negozi con attribuzione Origine/Destinazione +
// link apertura scheda cliente).
// ---------------------------------------------------------------------------
test('scenario 13: Saturation tab ranking expands customer drill-down for Addetti and Negozi (Origine/Destinazione) and opens journey card', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Saturation Drilldown', organizationName: uniq('CJSatDrill') });
  const browser = await launchBrowser();
  try {
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
    const ADD_A = `ADD SAT A ${tag}`;
    const ADD_B = `ADD SAT B ${tag}`;
    const PDV_ORIGINE = `PDV ORIG ${tag}`;
    const PDV_DEST = `PDV DEST ${tag}`;
    const PDV_B = `PDV B ${tag}`;

    // Cliente A: 2 piste attive (40%), venduto su PDV_ORIGINE ma destinato a PDV_DEST.
    const jA = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFSATA').toUpperCase(),
      nome: 'Cliente Sat Alfa',
      addetto: ADD_A,
      pdv: PDV_ORIGINE,
      pdvOrigine: PDV_ORIGINE,
      items: [
        { driver: 'mobile', state: 'inserito', pdvOrigine: PDV_ORIGINE, pdvDestinazione: PDV_DEST, cjTriggerMobile: true },
        { driver: 'fisso', state: 'inserito', pdvOrigine: PDV_ORIGINE, pdvDestinazione: PDV_DEST },
        { driver: 'energia', state: 'inserito', pdvOrigine: PDV_ORIGINE, pdvDestinazione: PDV_DEST },
      ],
    });
    await attachSaleDestination(pool, session.orgId, jA, 'mobile', PDV_DEST);
    await attachSaleDestination(pool, session.orgId, jA, 'fisso', PDV_DEST);
    await attachSaleDestination(pool, session.orgId, jA, 'energia', PDV_DEST);
    // Cliente B: 0 piste attive (0%), solo SIM su PDV_B.
    const jB = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFSATB').toUpperCase(),
      nome: 'Cliente Sat Beta',
      addetto: ADD_B,
      pdv: PDV_B,
      pdvOrigine: PDV_B,
      items: [
        { driver: 'mobile', state: 'inserito', pdvOrigine: PDV_B },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    await page.getByTestId('button-gettone-dim-saturazione').click();
    await page.getByTestId('gettone-saturation-view').waitFor({ state: 'visible', timeout: 10000 });

    // 1) Vista Addetti: il dettaglio non è aperto prima del click.
    assert.equal(await page.getByTestId(`detail-saturation-${ADD_A}`).count(), 0);

    // Click sulla riga ADD_A => espande il dettaglio clienti con piste attive, % saturazione e link scheda.
    await page.getByTestId(`row-saturation-${ADD_A}`).click();
    const addDetail = page.getByTestId(`detail-saturation-${ADD_A}`);
    await addDetail.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await addDetail.getByTestId(`text-saturation-sim-cliente-${jA}`).innerText()).trim(),
      'Cliente Sat Alfa',
    );
    assert.equal(
      (await addDetail.getByTestId(`text-saturation-sim-piste-${jA}`).innerText()).trim(),
      '2/5',
    );
    assert.equal(
      (await addDetail.getByTestId(`text-saturation-sim-saturazione-${jA}`).innerText()).trim(),
      '40%',
    );

    // Click sul link cliente => apre la scheda Customer Journey.
    await addDetail.getByTestId(`button-saturation-open-${jA}`).click();
    await page.getByTestId('button-back').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByText('Cliente Sat Alfa').first().waitFor({ state: 'visible', timeout: 10000 });

    // Torna all'Analisi gettoni (rimane sul tab Saturazione).
    await page.getByTestId('button-back').click();
    await page.getByTestId('gettone-saturation-view').waitFor({ state: 'visible', timeout: 10000 });

    // Espandi e richiudi ADD_B.
    await page.getByTestId(`row-saturation-${ADD_B}`).click();
    const addBDetail = page.getByTestId(`detail-saturation-${ADD_B}`);
    await addBDetail.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await addBDetail.getByTestId(`text-saturation-sim-piste-${jB}`).innerText()).trim(),
      '0/5',
    );
    assert.equal(
      (await addBDetail.getByTestId(`text-saturation-sim-saturazione-${jB}`).innerText()).trim(),
      '0%',
    );
    await page.getByTestId(`row-saturation-${ADD_B}`).click();
    assert.equal(await page.getByTestId(`detail-saturation-${ADD_B}`).count(), 0);

    // 2) Vista Negozi — attribuzione Origine: Cliente Sat Alfa compare sotto PDV_ORIGINE,
    // preceduto dalla classifica addetti del negozio.
    await page.getByTestId('button-saturation-entity-negozio').click();
    await page.getByTestId('saturation-pdv-attribution').waitFor({ state: 'visible', timeout: 10000 });
    await page.getByTestId(`row-saturation-${PDV_ORIGINE}`).click();
    const origDetail = page.getByTestId(`detail-saturation-${PDV_ORIGINE}`);
    await origDetail.waitFor({ state: 'visible', timeout: 10000 });
    const addettiBox = origDetail.getByTestId(`detail-saturation-pdv-addetti-${PDV_ORIGINE}`);
    await addettiBox.waitFor({ state: 'visible', timeout: 10000 });
    await addettiBox.getByTestId(`pdv-addetto-saturation-row-${PDV_ORIGINE}-${ADD_A}`).waitFor({ state: 'visible', timeout: 10000 });
    const addettiBeforeClients = await origDetail.evaluate((root, { pdv, jId }) => {
      const a = root.querySelector(`[data-testid="detail-saturation-pdv-addetti-${pdv}"]`);
      const c = root.querySelector(`[data-testid="detail-saturation-sim-${jId}"]`);
      return !!(a && c && (a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING));
    }, { pdv: PDV_ORIGINE, jId: jA });
    assert.equal(addettiBeforeClients, true, 'addetti ranking must appear before the clients table in store view');
    assert.equal(
      (await origDetail.getByTestId(`text-saturation-sim-cliente-${jA}`).innerText()).trim(),
      'Cliente Sat Alfa',
    );
    assert.equal(
      (await origDetail.getByTestId(`text-saturation-sim-piste-${jA}`).innerText()).trim(),
      '2/5',
    );

    // 3) Attribuzione Destinazione: Cliente Sat Alfa e il suo addetto si spostano sotto PDV_DEST.
    await page.getByTestId('button-saturation-attribution-destinazione').click();
    await page.getByTestId(`row-saturation-${PDV_DEST}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await page.getByTestId(`row-saturation-${PDV_ORIGINE}`).count(), 0);
    await page.getByTestId(`row-saturation-${PDV_DEST}`).click();
    const destDetail = page.getByTestId(`detail-saturation-${PDV_DEST}`);
    await destDetail.waitFor({ state: 'visible', timeout: 10000 });
    await destDetail.getByTestId(`pdv-addetto-saturation-row-${PDV_DEST}-${ADD_A}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await destDetail.getByTestId(`text-saturation-sim-cliente-${jA}`).innerText()).trim(),
      'Cliente Sat Alfa',
    );
    assert.equal(
      (await destDetail.getByTestId(`text-saturation-sim-saturazione-${jA}`).innerText()).trim(),
      '40%',
    );

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// SCENARIO 14 (Task #712): saturazione cliente completo sotto filtri Negozio /
// Addetto + accredito per addetto di SIM aggiuntive e coppie extra (+20 €),
// sotto-dettaglio addetti del negozio, audit contratti ed export Excel.
// ---------------------------------------------------------------------------
test('scenario 14: full-customer saturation survives store/operator filters and extra SIM+smartphone pairs credit the selling operator', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'cj_gettone_ui', fullName: 'CJ Task 712', organizationName: uniq('CJTask712') });
  const browser = await launchBrowser();
  try {
    await setCjTriggerDate(pool, session.orgId, '2026-01-01');
    const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
    const PDV_A = `PDV APERTURA ${tag}`;
    const PDV_B = `PDV CROSSSELL ${tag}`;
    const ADD_1 = `ADDETTO UNO ${tag}`;
    const ADD_2 = `ADDETTO DUE ${tag}`;

    // Cliente 1: SIM T0 in PDV_A / ADD_1; cross-sell Energia + Fisso (2 piste => 30 €, 40% saturazione)
    // venduti in PDV_B / ADD_2 nella finestra T0–T5.
    const jCross = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFCROSS').toUpperCase(),
      nome: 'Cliente CrossSell',
      addetto: ADD_1,
      pdv: PDV_A,
      pdvOrigine: PDV_A,
      items: [
        { driver: 'mobile', state: 'inserito', pdvOrigine: PDV_A, addetto: ADD_1, cjTriggerMobile: true },
        { driver: 'energia', state: 'inserito', pdvOrigine: PDV_B, addetto: ADD_2, importo: '50.00' },
        { driver: 'fisso', state: 'inserito', pdvOrigine: PDV_B, addetto: ADD_2, importo: '30.00' },
      ],
    });

    // Cliente 2: SIM T0 in PDV_A / ADD_1 (0 piste base); seconda SIM + smartphone extra (+20 €)
    // venduti da ADD_2 nello stesso PDV_A.
    const extraSaleId = crypto.randomInt(100000, 900000);
    const extraIccid = `8939000000${crypto.randomInt(10000000, 99999999)}`;
    const jExtra = await seedJourney(pool, session.orgId, {
      customerKey: uniq('CFEXTRA').toUpperCase(),
      nome: 'Cliente CoppiaExtra',
      addetto: ADD_1,
      pdv: PDV_A,
      pdvOrigine: PDV_A,
      items: [
        { driver: 'mobile', state: 'inserito', pdvOrigine: PDV_A, addetto: ADD_1, cjTriggerMobile: true },
        { driver: 'mobile', state: 'inserito', pdvOrigine: PDV_A, addetto: ADD_2, bisuiteSaleId: extraSaleId, iccid: extraIccid },
        { driver: 'telefono', state: 'inserito', pdvOrigine: PDV_A, addetto: ADD_2, bisuiteSaleId: extraSaleId, iccid: extraIccid, categoria: 'TELEFONIA', tipologia: 'SMARTPHONE' },
      ],
    });

    const context = await newAuthedContext(browser, session);
    const page = await openAnalisiByAddetto(context);

    // 1) Vista Addetto senza filtri: ADD_1 ha le 2 aperture base (2 SIM, base 30 €, extra 0 €),
    // ADD_2 ha la 2ª SIM + coppia extra (1 SIM, base 0 €, extra 20 €, saturazione "—").
    await page.getByTestId(`row-gettone-${ADD_1}`).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTestId(`row-gettone-${ADD_2}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await page.getByTestId(`text-gettone-sim-${ADD_1}`).innerText()).trim(), '2');
    assert.match(await page.getByTestId(`text-gettone-fatturato-${ADD_1}`).innerText(), /30\s*€/);
    assert.match(await page.getByTestId(`text-gettone-fatturato-${ADD_1}`).innerText(), /extra\s+—|extra\s+0/i);
    assert.equal((await page.getByTestId(`text-gettone-sim-${ADD_2}`).innerText()).trim(), '1');
    assert.match(await page.getByTestId(`text-gettone-fatturato-${ADD_2}`).innerText(), /20\s*€/);
    assert.match(await page.getByTestId(`text-gettone-fatturato-${ADD_2}`).innerText(), /extra\s+20\s*€\s*\(1\)/i);
    assert.equal((await page.getByTestId(`text-gettone-saturazione-${ADD_2}`).innerText()).trim(), '—');

    // Totali globali deduplicati: 3 SIM, 2 clienti unici, 3 rami SIM (2 iniziali + 1 extra), 50 € stimato.
    assert.equal((await page.getByTestId('text-gettone-sim').innerText()).trim(), '3');
    assert.equal((await page.getByTestId('text-gettone-clienti').innerText()).trim(), '2');
    assert.equal((await page.getByTestId('text-gettone-rami-sim').innerText()).trim(), '3');
    assert.match(await page.getByTestId('text-gettone-fatturato').innerText(), /50\s*€/);

    // Export Excel in vista Addetto riflette l'accredito su ADD_2 e la saturazione completa di ADD_1.
    const [xlsxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('button-export-gettone-excel').click(),
    ]);
    const xlsxPath = await xlsxDownload.path();
    const wb = XLSX.read(fs.readFileSync(xlsxPath), { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets['Analisi gettoni'], { header: 1 });
    const add1Row = rows.find((r) => r[0] === ADD_1);
    const add2Row = rows.find((r) => r[0] === ADD_2);
    assert.ok(add1Row && add2Row, 'both operators must appear in Excel export');
    assert.equal(add1Row[1], 2);
    assert.equal(add1Row[4], 30);
    assert.equal(add1Row[5], 0);
    assert.equal(add2Row[1], 1);
    assert.equal(add2Row[4], 0);
    assert.equal(add2Row[5], 20);
    assert.equal(add2Row[11], 'Senza aperture base');

    // 2) Filtro per Addetto = ADD_1: sparisce ADD_2 (nessuna riga spuria), ma il cross-sell
    // di Cliente CrossSell (Energia + Fisso venduti da ADD_2 in PDV_B) resta intatto (2/5, 40%, 30 €)!
    await page.getByTestId('select-filter-operatore').click();
    await page.getByTestId(`option-operatore-${ADD_1}`).click();
    await page.getByTestId(`row-gettone-${ADD_2}`).waitFor({ state: 'detached', timeout: 10000 });
    await page.getByTestId(`row-gettone-${ADD_1}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await page.getByTestId(`text-gettone-fatturato-${ADD_1}`).innerText(), /30\s*€/);
    await page.getByTestId(`row-gettone-${ADD_1}`).click();
    const add1Detail = page.getByTestId(`row-gettone-detail-${ADD_1}`);
    await add1Detail.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(
      (await add1Detail.getByTestId(`text-gettone-sim-saturazione-${jCross}`).innerText()).trim(),
      '40%',
      'cross-sell sold by ADD_2/PDV_B must remain intact when filtering by ADD_1',
    );
    await page.getByTestId(`row-gettone-${ADD_1}`).click();

    // 3) Filtro per Addetto = ADD_2: compare SOLO ADD_2 con la coppia extra (+20 €), nessuna riga spuria per ADD_1.
    await page.getByTestId('select-filter-operatore').click();
    await page.getByTestId(`option-operatore-${ADD_2}`).click();
    await page.getByTestId(`row-gettone-${ADD_1}`).waitFor({ state: 'detached', timeout: 10000 });
    await page.getByTestId(`row-gettone-${ADD_2}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await page.getByTestId(`text-gettone-sim-${ADD_2}`).innerText()).trim(), '1');
    assert.match(await page.getByTestId(`text-gettone-fatturato-${ADD_2}`).innerText(), /20\s*€/);
    await page.getByTestId(`row-gettone-${ADD_2}`).click();
    const add2Detail = page.getByTestId(`row-gettone-detail-${ADD_2}`);
    await add2Detail.waitFor({ state: 'visible', timeout: 10000 });
    await add2Detail.getByTestId(`row-gettone-sim-${jExtra}`).waitFor({ state: 'visible', timeout: 10000 });

    // 4) Azzera filtri, filtra per Negozio = PDV_A in vista Negozio:
    // solo PDV_A compare, il cross-sell di PDV_B resta intatto e il dialogo audit lo riconcilia!
    await page.getByTestId('button-reset-filters').click();
    await page.getByTestId('button-gettone-dim-negozio').click();
    await page.getByTestId('select-filter-negozio').click();
    await page.getByTestId(`option-select-filter-negozio-${PDV_A}`).click();
    await page.keyboard.press('Escape');
    await page.getByTestId(`row-gettone-${PDV_A}`).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await page.getByTestId(`row-gettone-${PDV_B}`).count(), 0, 'no spurious PDV_B row');
    assert.equal((await page.getByTestId(`text-gettone-sim-${PDV_A}`).innerText()).trim(), '3');
    assert.match(await page.getByTestId(`text-gettone-fatturato-${PDV_A}`).innerText(), /50\s*€/);

    await page.getByTestId('button-gettone-open-estimated-detail').click();
    const auditDialog = page.getByTestId('dialog-gettone-detail');
    await auditDialog.waitFor({ state: 'visible', timeout: 10000 });
    const auditText = await auditDialog.innerText();
    assert.ok(auditText.includes('Energia: 1 contratti'), 'audit must include cross-sell Energia from PDV_B');
    assert.ok(auditText.includes('Fisso: 1 contratti'), 'audit must include cross-sell Fisso from PDV_B');
    await page.keyboard.press('Escape');
    await auditDialog.waitFor({ state: 'detached' });

    // 5) Tab Saturazione → Negozi → espandi PDV_A: sotto-dettaglio addetti mostra sia ADD_1 (30 €) sia ADD_2 (20 €).
    await page.getByTestId('button-gettone-dim-saturazione').click();
    await page.getByTestId('button-saturation-entity-negozio').click();
    await page.getByTestId(`row-saturation-${PDV_A}`).click();
    const satDetail = page.getByTestId(`detail-saturation-${PDV_A}`);
    await satDetail.waitFor({ state: 'visible', timeout: 10000 });
    const pdvAdd1 = satDetail.getByTestId(`pdv-addetto-saturation-row-${PDV_A}-${ADD_1}`);
    const pdvAdd2 = satDetail.getByTestId(`pdv-addetto-saturation-row-${PDV_A}-${ADD_2}`);
    await pdvAdd1.waitFor({ state: 'visible', timeout: 10000 });
    await pdvAdd2.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await pdvAdd1.innerText(), /30\s*€/);
    assert.match(await pdvAdd2.innerText(), /20\s*€/);

    await page.close();
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await cleanupOrg(pool, session);
    await pool.end().catch(() => {});
  }
});
