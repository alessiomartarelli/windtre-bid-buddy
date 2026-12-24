import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BASE, jsonReq, signup, cleanupOrg, newPool, setRole, launchBrowser, newAuthedContext } from './helpers/uiTest.mjs';

// Elenco Vendite BiSuite dal Data Warehouse (Task #729):
// parità con /api/bisuite-sales su totali/stato/PDV/RS, perimetro operatore e
// organizzazione, proiezione leggera e dettaglio completo solo all'apertura.

const TODAY = new Date().toISOString().slice(0, 10);
let nextId = 729_000_000 + Math.floor(Math.random() * 1_000_000);

async function insertSale(pool, orgId, { pos, addetto, totale, stato = 'FINALIZZATA' }) {
  const raw = {
    pagamento: { contanti: totale },
    attivita: { codiceOperatoreWind: pos, nominativo: `Negozio ${pos}` },
    attivitaDestinazione: { codiceOperatoreWind: 'DEST1', nominativo: 'Negozio Dest' },
    cliente: { nominativo: 'Cliente DW', codiceFiscale: 'CFDW', email: 'solo-dettaglio@example.com' },
    articoli: [{
      categoria: { nome: 'UNTIED' },
      tipologia: { nome: 'OFFERTA' },
      descrizione: 'Offerta mobile',
      marca: 'MarcaSoloDettaglio',
      dettaglio: { prezzo: totale },
    }],
  };
  const r = await pool.query(
    `INSERT INTO bisuite_sales
       (organization_id, bisuite_id, data_vendita, codice_pos, nome_negozio, ragione_sociale,
        nome_addetto, nome_cliente, totale, stato, raw_data)
     VALUES ($1,$2,$3,$4,$5,'Alfa Srl',$6,'Cliente DW',$7,$8,$9::jsonb) RETURNING id`,
    [orgId, nextId++, `${TODAY} 10:00:00`, pos, `Negozio ${pos}`, addetto, totale, stato, JSON.stringify(raw)],
  );
  return r.rows[0].id;
}

const summary = (body) => body.sales
  .map((s) => [s.bisuiteId, s.codicePos, s.ragioneSociale, s.nomeAddetto, s.stato, Number(s.totale)])
  .sort((a, b) => a[0] - b[0]);

test('Vendite BiSuite legge elenco dal DW e il grezzo solo su richiesta', async () => {
  const pool = await newPool();
  const session = await signup({ prefix: 'vendite_dw' });
  const other = await signup({ prefix: 'vendite_dw_other' });
  let browser;
  try {
    const mine = await insertSale(pool, session.orgId, { pos: 'P1', addetto: 'Mario Rossi', totale: '10.50' });
    const theirs = await insertSale(pool, session.orgId, { pos: 'P2', addetto: 'Luca Verdi', totale: '20.00' });
    await insertSale(pool, session.orgId, { pos: 'P1', addetto: 'Mario Rossi', totale: '5.00', stato: 'ANNULLATA' });

    const get = (path, who = session) => jsonReq(`${BASE}${path}`, { headers: { Cookie: who.cookieHeader } });
    const range = `from=${TODAY}&to=${TODAY}`;
    const both = async (query) => {
      const [dw, raw] = await Promise.all([get(`/api/bisuite-dw/sales?${query}`), get(`/api/bisuite-sales?${query}`)]);
      assert.equal(dw.status, 200, JSON.stringify(dw.body));
      assert.equal(raw.status, 200);
      assert.deepEqual(summary(dw.body), summary(raw.body), query);
      assert.deepEqual(dw.body.pdvDirectory, raw.body.pdvDirectory);
      return dw.body;
    };

    assert.equal((await both(range)).count, 2);
    const all = await both(`${range}&includeAnnullate=true`);
    assert.equal(all.count, 3);
    await both(`${range}&includeAnnullate=true&pdvView=destinazione`);
    const light = JSON.stringify(all);
    assert.ok(!light.includes('MarcaSoloDettaglio') && !light.includes('solo-dettaglio@'), 'proiezione leggera');

    // Una vendita ri-scaricata con DW non aggiornato viene riallineata.
    await pool.query(`UPDATE bisuite_sales SET totale = '11.50', fetched_at = now() + interval '1 second' WHERE id = $1`, [mine]);
    assert.ok((await both(range)).sales.some((s) => s.totale === '11.50'));

    // Perimetro organizzazione.
    assert.equal((await get(`/api/bisuite-dw/sales?${range}&organization_id=${session.orgId}`, other)).status, 403);
    assert.equal((await get(`/api/bisuite-sales/${mine}`, other)).status, 403);

    // Perimetro operatore.
    await setRole(pool, session.profileId, 'operatore', ['mario rossi']);
    assert.equal((await both(`${range}&includeAnnullate=true`)).count, 2);
    assert.equal((await get(`/api/bisuite-sales/${theirs}`)).status, 403);
    await setRole(pool, session.profileId, 'operatore', []);
    assert.equal((await both(range)).count, 0);
    await setRole(pool, session.profileId, 'admin', []);

    // UI: nessun grezzo finché non si apre una vendita.
    browser = await launchBrowser();
    const context = await newAuthedContext(browser, session);
    const page = await context.newPage();
    const calls = [];
    page.on('request', (r) => {
      const { pathname } = new URL(r.url());
      if (pathname.includes('/api/bisuite-')) calls.push(pathname);
    });
    await page.goto(`${BASE}/vendite-bisuite`, { waitUntil: 'domcontentloaded' });
    const bisuiteId = (await pool.query('SELECT bisuite_id FROM bisuite_sales WHERE id = $1', [mine])).rows[0].bisuite_id;
    const row = page.getByTestId(`row-sale-${bisuiteId}`);
    await row.waitFor();
    assert.ok(calls.includes('/api/bisuite-dw/sales'));
    assert.ok(!calls.some((p) => p === '/api/bisuite-sales' || p.startsWith('/api/bisuite-sales/')), calls.join());
    await row.click();
    await page.getByRole('dialog').getByText('(MarcaSoloDettaglio)').waitFor();
    await page.getByRole('dialog').getByText('solo-dettaglio@example.com').waitFor();
    assert.ok(calls.includes(`/api/bisuite-sales/${mine}`));
  } finally {
    await browser?.close();
    await cleanupOrg(pool, session);
    await cleanupOrg(pool, other);
    await pool.end();
  }
});
