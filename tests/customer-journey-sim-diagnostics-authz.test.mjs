import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE, signup, newPool, cleanupOrg, jsonReq, setRole } from "./helpers/uiTest.mjs";

test("mobile diagnostic endpoint is org/operator isolated and does not reconcile stale sales", async () => {
  const pool = await newPool();
  const a = await signup({ prefix: "cj_sim_diagnostic_a" });
  const b = await signup({ prefix: "cj_sim_diagnostic_b" });
  try {
    for (const [org, id, addetto] of [[a.orgId, 1, "MARIO"], [a.orgId, 2, "LUIGI"], [b.orgId, 3, "MARIO"]]) {
      await pool.query(`INSERT INTO bisuite_sales (organization_id, bisuite_id, data_vendita, nome_addetto, stato, raw_data)
        VALUES ($1,$2,'2026-07-02',$3,'ANNULLATA',$4::jsonb)`, [org, id, addetto, JSON.stringify({
        addetto: { nominativo: addetto }, attivita: { nominativo: "Negozio" },
        cliente: { codiceFiscale: `CF${id}`, nome: "Cliente" },
        articoli: [{ id, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM" },
          { id: 100 + id, categoria: { nome: "ACCESSORI" } }],
      })]);
    }
    const read = () => jsonReq(`${BASE}/api/customer-journeys/report-mobile-sources?detail=1`, { headers: { Cookie: a.cookieHeader } });
    const admin = await read();
    assert.equal(admin.status, 200);
    assert.deepEqual(admin.body.details.map(d => d.source.bisuiteId).sort(), [1, 2]);
    assert.ok(admin.body.details.every(d => d.source.cancelled && !("rawData" in d.source)));
    assert.equal(admin.body.counts.cancelled, 2);
    await setRole(pool, a.profileId, "operatore", []);
    assert.equal((await read()).body.sourceTotal, 0);
    assert.deepEqual((await read()).body.details, []);
    await setRole(pool, a.profileId, "operatore", [" mario "]);
    assert.deepEqual((await read()).body.details.map(d => d.source.bisuiteId), [1]);
    await pool.query("UPDATE profiles SET moduli_consentiti=ARRAY[]::text[] WHERE id=$1", [a.profileId]);
    assert.equal((await read()).status, 403, "diagnostics must respect per-user module permissions");
    assert.equal((await pool.query("SELECT count(*)::int n FROM customer_journeys WHERE organization_id=$1", [a.orgId])).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int n FROM organization_config WHERE organization_id=$1", [a.orgId])).rows[0].n, 0);
    const unauth = await jsonReq(`${BASE}/api/customer-journeys/report-mobile-sources`);
    assert.equal(unauth.status, 401);
  } finally {
    await cleanupOrg(pool, a); await cleanupOrg(pool, b); await pool.end();
  }
});

test("historical dataset: bounded period reads, exact summaries and stable pages without reconciliation", async () => {
  const pool = await newPool();
  const a = await signup({ prefix: "cj_sim_history" });
  const { storage } = await import("../server/storage.ts");
  const { pool: storagePool } = await import("../server/db.ts");
  try {
    // Twenty thousand historical sales, including large non-mobile payloads.
    await pool.query(`INSERT INTO bisuite_sales (organization_id,bisuite_id,data_vendita,raw_data)
      SELECT $1,n,'2020-01-01'::timestamp + (n % 1800) * interval '1 day',
        jsonb_build_object('articoli',jsonb_build_array(
          jsonb_build_object('id',n,'categoria',jsonb_build_object('nome','UNTIED'),'descrizione',repeat('x',1000))))
      FROM generate_series(1,20000) n`, [a.orgId]);
    // 605 sales × 2 mobile articles exercise >1 DB batch and duplicate article IDs across sales.
    await pool.query(`INSERT INTO bisuite_sales (organization_id,bisuite_id,data_vendita,nome_cliente,nome_addetto,stato,raw_data)
      SELECT $1,20000+n,CASE WHEN n=605 THEN '2026-07-31 23:59:59.999'::timestamp ELSE '2026-07-01' END,
        'Cliente','MARIO','INSERITA',jsonb_build_object(
          'cliente',jsonb_build_object('codiceFiscale','CF'||n),
          'articoli',jsonb_build_array(
            jsonb_build_object('id',1,'categoria',jsonb_build_object('nome',' untied '),'tipologia',jsonb_build_object('nome','VOCE')),
            jsonb_build_object('id',2,'categoria',jsonb_build_object('nome','TIED IVA'),'tipologia',jsonb_build_object('nome','DATI')),
            jsonb_build_object('id',3,'categoria',jsonb_build_object('nome','ACCESSORI'),'descrizione',repeat('y',1000))))
      FROM generate_series(1,605) n`, [a.orgId]);
    await pool.query(`INSERT INTO bisuite_sales (organization_id,bisuite_id,data_vendita,raw_data)
      VALUES ($1,30001,'2026-08-01','{"articoli":[{"id":1,"categoria":{"nome":"UNTIED"}}]}'),
        ($1,30002,NULL,'{"articoli":[{"id":1,"categoria":{"nome":"UNTIED"}}]}'),
        ($1,30003,'2026-07-02','{"articoli":[{"id":1,"categoria":{"nome":"ACCESSORI"}}]}')`, [a.orgId]);
    // One linked CJ SIM: insertion is July, activation June (must not replace insertion date).
    const { rows: [sale] } = await pool.query("SELECT id FROM bisuite_sales WHERE organization_id=$1 AND bisuite_id=20001", [a.orgId]);
    const { rows: [journey] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id,customer_key,nome,opened_at) VALUES ($1,'CF1','Cliente','2026-06-01') RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id,journey_id,driver,bisuite_sale_id,bisuite_article_id,categoria,tipologia,addetto,state,data_inserimento,data_attivazione)
      VALUES ($1,$2,'mobile',$3,1,'UNTIED','VOCE','MARIO','inserito','2026-07-01','2026-06-01')`, [a.orgId, journey.id, sale.id]);
    await pool.query(`INSERT INTO organization_config (organization_id,config)
      VALUES ($1,'{"customerJourneyTriggerDate":"2026-01-01"}')`, [a.orgId]);

    // Observe actual storage query results, not only the HTTP payload filtered afterwards.
    const originalQuery = storagePool.query;
    const sizes = [];
    storagePool.query = function (...args) {
      const result = originalQuery.apply(this, args);
      return result.then(r => { sizes.push(r.rows.length); return r; });
    };
    const batches = [];
    try {
      for await (const batch of storage.getCustomerJourneyMobileSourceBatches(a.orgId, null, "2026-07-01", "2026-07-31")) batches.push(batch);
    } finally {
      storagePool.query = originalQuery;
    }
    assert.deepEqual(sizes, [500, 105], "DB must materialize period/mobile sales only, in bounded batches");
    assert.equal(batches.flat().length, 1210);
    assert.ok(batches.flat().every(s => s.insertedAt.startsWith("2026-07") && s.articleId !== 3));
    const reconcile = storage.reconcileCustomerJourneysIfStale;
    storage.reconcileCustomerJourneysIfStale = () => { throw new Error("Unexpected diagnostic reconciliation"); };
    try {
      assert.equal((await storage.getCustomerJourneyReportRows(a.orgId, null, true)).length, 1);
    } finally { storage.reconcileCustomerJourneysIfStale = reconcile; }

    const read = (params = {}) => jsonReq(`${BASE}/api/customer-journeys/report-mobile-sources?${new URLSearchParams({
      from: "2026-07-01", to: "2026-07-31", ...params,
    })}`, { headers: { Cookie: a.cookieHeader } });
    const summary = await read();
    assert.equal(summary.status, 200);
    assert.equal(summary.body.sourceTotal, 1210);
    assert.equal(summary.body.counts.admitted, 1);
    assert.equal(summary.body.counts.data, 605);
    assert.equal(summary.body.counts.unlinked, 604);
    assert.match(summary.body.version, /^[a-f0-9]{64}$/);
    assert.equal(summary.body.diagnostics.period, 1);
    assert.equal(summary.body.diagnostics.sourceTotal, summary.body.sourceTotal);
    assert.deepEqual(summary.body.diagnostics.counts, summary.body.counts);
    assert.deepEqual(summary.body.details, [], "summary must not download source articles");
    const details = [];
    const started = performance.now();
    for (let page = 0; page < Math.ceil(1210 / 50); page++) {
      const result = await read({ detail: "1", page: String(page), version: summary.body.version });
      assert.equal(result.status, 200);
      assert.equal(result.body.version, summary.body.version);
      assert.deepEqual(result.body.counts, summary.body.counts);
      assert.equal(result.body.sourceTotal, summary.body.sourceTotal);
      assert.ok(result.body.details.length <= 50);
      details.push(...result.body.details);
    }
    console.log(`Historical diagnostic: 20,608 sales; 1,210 period articles; 25 pages in ${Math.round(performance.now() - started)}ms`);
    assert.equal(new Set(details.map(d => `${d.source.saleId}:${d.source.articleId}`)).size, 1210);
    const counted = { ...summary.body.counts };
    Object.keys(counted).forEach(k => counted[k] = 0);
    details.forEach(d => counted[d.reason]++);
    assert.deepEqual(counted, summary.body.counts);
    assert.deepEqual((await read({ detail: "1", page: "0" })).body.details, details.slice(0, 50));
    // Compare identical direct-storage requests, and verify warm reads do not
    // rebuild report rows or revisit source batches. No browser or production writes.
    const perfFilters = { typeFilter: "tutti", pdvFilter: [], addettoFilter: "tutti", stateFilter: "tutti", search: "" };
    const coldStart = performance.now();
    for (let page = 0; page < 25; page++) {
      storage.cjSimDiagnosticCache.clear();
      const result = await storage.getCustomerJourneySimDiagnosticPage(a.orgId, null, perfFilters, "2026-07-01", "2026-07-31", page, true);
      assert.equal(result.version, summary.body.version);
      assert.deepEqual(JSON.parse(JSON.stringify(result.details)), details.slice(page * 50, (page + 1) * 50));
    }
    const coldMs = performance.now() - coldStart;
    const originalReport = storage.getCustomerJourneyReportRows;
    const originalSources = storage.getCustomerJourneyMobileSourceBatches;
    storage.getCustomerJourneyReportRows = () => { throw new Error("Warm page rebuilt report"); };
    storage.getCustomerJourneyMobileSourceBatches = () => { throw new Error("Warm page revisited batches"); };
    const warmStart = performance.now();
    try {
      for (let page = 0; page < 25; page++) {
        const result = await storage.getCustomerJourneySimDiagnosticPage(a.orgId, null, perfFilters, "2026-07-01", "2026-07-31", page, true);
        assert.equal(result.version, summary.body.version);
        assert.deepEqual(result.details, details.slice(page * 50, (page + 1) * 50));
      }
    } finally {
      storage.getCustomerJourneyReportRows = originalReport;
      storage.getCustomerJourneyMobileSourceBatches = originalSources;
    }
    console.log(`Diagnostic context benchmark: 25 cold pages ${Math.round(coldMs)}ms; 25 validated warm pages ${Math.round(performance.now() - warmStart)}ms`);
    // A larger period exercises the CPU/JSON cost of thousands of SIM articles.
    await pool.query(`INSERT INTO bisuite_sales (organization_id,bisuite_id,data_vendita,nome_addetto,raw_data)
      SELECT $1,50000+n,'2026-08-02','MARIO',jsonb_build_object(
        'cliente',jsonb_build_object('codiceFiscale','LARGE'||n),
        'articoli',jsonb_build_array(
          jsonb_build_object('id',1,'categoria',jsonb_build_object('nome','UNTIED')),
          jsonb_build_object('id',2,'categoria',jsonb_build_object('nome','UNTIED'))))
      FROM generate_series(1,2500) n`, [a.orgId]);
    const largeRead = page => storage.getCustomerJourneySimDiagnosticPage(
      a.orgId, null, perfFilters, "2026-08-01", "2026-08-31", page, true);
    const largeColdStart = performance.now();
    let largeBaseline;
    for (let page = 0; page < 10; page++) {
      storage.cjSimDiagnosticCache.clear();
      largeBaseline = await largeRead(page);
      assert.equal(largeBaseline.sourceTotal, 5001);
    }
    const largeColdMs = performance.now() - largeColdStart;
    storage.getCustomerJourneyReportRows = () => { throw new Error("Large warm page rebuilt report"); };
    storage.getCustomerJourneyMobileSourceBatches = () => { throw new Error("Large warm page revisited batches"); };
    const largeWarmStart = performance.now();
    try {
      for (let page = 0; page < 10; page++) {
        const result = await largeRead(page);
        assert.equal(result.version, largeBaseline.version);
        assert.deepEqual(result.counts, largeBaseline.counts);
        assert.equal(result.details.length, 50);
      }
    } finally {
      storage.getCustomerJourneyReportRows = originalReport;
      storage.getCustomerJourneyMobileSourceBatches = originalSources;
    }
    console.log(`Large diagnostic benchmark: 5,001 period articles; 10 cold pages ${Math.round(largeColdMs)}ms; 10 validated warm pages ${Math.round(performance.now() - largeWarmStart)}ms`);
    for (const filters of [
      { typeFilter: "azienda" }, { pdvFilter: ["Altro"] }, { addettoFilter: "LUIGI" },
      { stateFilter: "pagato" }, { search: "inesistente" },
    ]) {
      const result = await read({ filters: JSON.stringify({
        typeFilter: "tutti", pdvFilter: [], addettoFilter: "tutti", stateFilter: "tutti", search: "", ...filters,
      }) });
      assert.equal(result.body.sourceTotal, 0);
    }
    for (const params of [{ from: "2026-02-30" }, { to: "2026-06-30" }, { page: "-1" }, { page: "1.5" }, { filters: "null" }])
      assert.equal((await read(params)).status, 400);
    await setRole(pool, a.profileId, "operatore", []);
    assert.equal((await read({ detail: "1" })).body.sourceTotal, 0);
    await setRole(pool, a.profileId, "operatore", [" mario "]);
    assert.equal((await read()).body.sourceTotal, 1210);
    assert.equal((await pool.query("SELECT count(*)::int n FROM customer_journeys WHERE organization_id=$1", [a.orgId])).rows[0].n, 1);
    assert.equal((await pool.query("SELECT count(*)::int n FROM customer_journey_items WHERE organization_id=$1", [a.orgId])).rows[0].n, 1);
    await setRole(pool, a.profileId, "admin", []);
    const stalePage = async version => {
      const result = await read({ detail: "1", page: "1", version });
      assert.equal(result.status, 409);
      assert.equal(result.body.code, "CJ_DIAGNOSTICS_CHANGED");
      assert.equal(result.body.details, undefined, "never deliver mixed-version rows");
      assert.equal(result.body.counts, undefined, "never deliver a newer summary with an older page");
    };
    // Insertion before the first row shifts every offset; it must not silently duplicate page one.
    await pool.query(`INSERT INTO bisuite_sales (id,organization_id,bisuite_id,data_vendita,nome_addetto,raw_data)
      VALUES ('00000000-0000-0000-0000-000000000001',$1,40001,'2026-07-02','MARIO',
        '{"articoli":[{"id":1,"categoria":{"nome":"UNTIED"},"tipologia":{"nome":"VOCE"}}]}')`, [a.orgId]);
    await stalePage(summary.body.version);
    let fresh = (await read()).body;
    assert.equal(fresh.sourceTotal, 1211);
    // Deletion after page one must not silently omit the shifted row on page two.
    await pool.query("DELETE FROM bisuite_sales WHERE organization_id=$1 AND bisuite_id=40001", [a.orgId]);
    await stalePage(fresh.version);
    fresh = (await read()).body;
    assert.equal(fresh.version, summary.body.version, "content version is stable when the exact context is restored");
    // An edit with unchanged totals still invalidates the diagnostic context.
    await pool.query(`UPDATE bisuite_sales SET nome_cliente='Cliente rinominato'
      WHERE organization_id=$1 AND bisuite_id=20002`, [a.orgId]);
    await stalePage(fresh.version);
    fresh = (await read()).body;
    await pool.query(`UPDATE customer_journey_items SET economic_state='pagato',economic_state_manual=true
      WHERE organization_id=$1`, [a.orgId]);
    await stalePage(fresh.version);
    fresh = (await read()).body;
    assert.equal(fresh.diagnostics.outcomes.manualPositive, 1);
    // These direct SQL mutations deliberately do NOT update updated_at.
    await pool.query(`UPDATE customer_journeys SET nome='Nome aggiornato' WHERE id=$1`, [journey.id]);
    await stalePage(fresh.version);
    fresh = (await read()).body;
    const item = (await pool.query(`DELETE FROM customer_journey_items WHERE organization_id=$1 RETURNING *`, [a.orgId])).rows[0];
    await stalePage(fresh.version);
    fresh = (await read()).body;
    await pool.query(`INSERT INTO customer_journey_items
      (id,organization_id,journey_id,driver,bisuite_sale_id,bisuite_article_id,categoria,tipologia,addetto,state,data_inserimento,data_attivazione)
      VALUES ($1,$2,$3,'mobile',$4,1,'UNTIED','VOCE','MARIO','inserito','2026-07-01','2026-06-01')`,
      [item.id, a.orgId, journey.id, sale.id]);
    await stalePage(fresh.version);
    fresh = (await read()).body;
    await pool.query(`UPDATE bisuite_sales SET raw_data=jsonb_set(raw_data,'{articoli,0,descrizione}','"SIM aggiornata"')
      WHERE organization_id=$1 AND bisuite_id=20002`, [a.orgId]);
    await stalePage(fresh.version);
    fresh = (await read()).body;
    await pool.query(`UPDATE organization_config SET config=jsonb_set(config,'{customerJourneyTriggerDate}','"2026-08-01"')
      WHERE organization_id=$1`, [a.orgId]);
    await stalePage(fresh.version);
    fresh = (await read()).body;
    assert.equal(fresh.diagnostics.clients, 0);
    assert.equal((await read({ version: "bad" })).status, 400);
    await setRole(pool, a.profileId, "operatore", []);
    await stalePage(fresh.version);

    // A sync committing BETWEEN database batches cannot contaminate even a single response.
    const f = { typeFilter: "tutti", pdvFilter: [], addettoFilter: "tutti", stateFilter: "tutti", search: "" };
    const baseline = await storage.getCustomerJourneySimDiagnosticPage(a.orgId, null, f, "2026-07-01", "2026-07-31", 0, false);
    storage.cjSimDiagnosticCache.clear(); // Exercise the cache-miss multi-batch snapshot path.
    const originalBatches = storage.getCustomerJourneyMobileSourceBatches;
    const originalReconcile = storage.reconcileCustomerJourneysIfStale;
    let mutated = false;
    storage.reconcileCustomerJourneysIfStale = () => { throw new Error("Unexpected diagnostic reconciliation"); };
    storage.getCustomerJourneyMobileSourceBatches = async function* (...args) {
      for await (const batch of originalBatches.apply(this, args)) {
        yield batch;
        if (!mutated) {
          mutated = true;
          await pool.query(`DELETE FROM bisuite_sales WHERE id=(
            SELECT id FROM bisuite_sales WHERE organization_id=$1 AND data_vendita BETWEEN '2026-07-01' AND '2026-07-31 23:59:59.999'
            ORDER BY id DESC LIMIT 1)`, [a.orgId]);
        }
      }
    };
    try {
      const duringSync = await storage.getCustomerJourneySimDiagnosticPage(a.orgId, null, f, "2026-07-01", "2026-07-31", 24, true);
      assert.ok(mutated);
      assert.equal(duringSync.version, baseline.version);
      assert.equal(duringSync.sourceTotal, baseline.sourceTotal);
      assert.deepEqual(duringSync.counts, baseline.counts);
      assert.equal(duringSync.details.length, 10);
    } finally {
      storage.getCustomerJourneyMobileSourceBatches = originalBatches;
      storage.reconcileCustomerJourneysIfStale = originalReconcile;
    }
    const afterSync = await storage.getCustomerJourneySimDiagnosticPage(a.orgId, null, f, "2026-07-01", "2026-07-31", 24, true);
    assert.notEqual(afterSync.version, baseline.version);
    assert.equal(afterSync.sourceTotal, baseline.sourceTotal - 2);
    // Warm hit: a commit after token validation belongs to the NEXT request,
    // just as with the multi-batch miss above.
    const originalToken = storage.getCjSimDiagnosticToken;
    storage.getCjSimDiagnosticToken = async function (...args) {
      const token = await originalToken.apply(this, args);
      await pool.query(`UPDATE customer_journey_items SET drms_outcome_state='stornato' WHERE organization_id=$1`, [a.orgId]);
      return token;
    };
    try {
      const warmDuringSync = await storage.getCustomerJourneySimDiagnosticPage(a.orgId, null, f, "2026-07-01", "2026-07-31", 24, true);
      assert.equal(warmDuringSync.version, afterSync.version);
      assert.deepEqual(warmDuringSync.details, JSON.parse(JSON.stringify(afterSync.details)));
    } finally { storage.getCjSimDiagnosticToken = originalToken; }
    const warmAfterSync = await storage.getCustomerJourneySimDiagnosticPage(a.orgId, null, f, "2026-07-01", "2026-07-31", 24, true);
    assert.notEqual(warmAfterSync.version, afterSync.version);
  } finally {
    await cleanupOrg(pool, a);
    await pool.end();
    await storagePool.end();
  }
});

test("report-mobile-sources preserves full customer T0-T5 cross-sell gettoni under PDV and addetto filters", async () => {
  const pool = await newPool();
  const a = await signup({ prefix: "cj_sim_multistore" });
  try {
    await pool.query(`INSERT INTO organization_config (organization_id, config)
      VALUES ($1, '{"customerJourneyTriggerDate":"2026-01-01"}')`, [a.orgId]);

    // Multi-store / multi-addetto customer:
    // - T0 (2026-07-05): SIM + initial smartphone (presumed paid) in Negozio A / Addetto 1
    // - T2 (2026-09-10): Fisso (explicit pagato) in Negozio B / Addetto 2
    // - T5 (2026-12-15): Energia (explicit riaccreditato) in Negozio B / Addetto 2
    // - T6 (2027-01-10): Assicurazioni (pagato, outside T0-T5 window) in Negozio B / Addetto 2
    const { rows: [saleMulti] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 101, '2026-07-05', 'Cliente Multi', 'Addetto 1', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio A" },
      addetto: { nominativo: "Addetto 1" },
      cliente: { codiceFiscale: "CF_MULTI", nome: "Cliente Multi" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone T0" },
      ],
    })]);
    const { rows: [journeyMulti] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_MULTI', 'privato', 'Cliente Multi', '2026-07-05')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce',
         'Negozio A', 'Addetto 1', '8939000000000000001', true, 'inserito', NULL, NULL, '2026-07-05', '2026-07-05'),
        ($1, $2, 'telefono', $3, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone T0',
         'Negozio A', 'Addetto 1', '8939000000000000001', false, 'inserito', NULL, NULL, '2026-07-05', '2026-07-05'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-09-10', '2026-09-10'),
        ($1, $2, 'energia', NULL, NULL, 'ENERGIA', 'LUCE', 'Luce casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'riaccreditato', 'riaccreditato', '2026-12-15', '2026-12-15'),
        ($1, $2, 'assicurazioni', NULL, NULL, 'ASSICURAZIONI', 'PROTECTION', 'Polizza T6 fuori finestra',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2027-01-10', '2027-01-10')`,
      [a.orgId, journeyMulti.id, saleMulti.id]);

    // Unrelated customer solely in Negozio B / Addetto 2 (must be excluded when filtering for Negozio A or Addetto 1).
    const { rows: [saleOther] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 102, '2026-07-10', 'Cliente Altro', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_OTHER", nome: "Cliente Altro" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce" },
      ],
    })]);
    const { rows: [journeyOther] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_OTHER', 'privato', 'Cliente Altro', '2026-07-10')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce',
         'Negozio B', 'Addetto 2', '8939000000000000002', true, 'inserito', NULL, NULL, '2026-07-10', '2026-07-10'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-08-01', '2026-08-01')`,
      [a.orgId, journeyOther.id, saleOther.id]);

    const read = (filterOverrides = {}) => jsonReq(`${BASE}/api/customer-journeys/report-mobile-sources?${new URLSearchParams({
      from: "2026-07-01",
      to: "2026-07-31",
      filters: JSON.stringify({
        typeFilter: "tutti",
        pdvFilter: [],
        addettoFilter: "tutti",
        stateFilter: "tutti",
        search: "",
        ...filterOverrides,
      }),
    })}`, { headers: { Cookie: a.cookieHeader } });

    // Baseline unfiltered: both customers included (Multi: 30 explicit / 40 with presumed; Altro: 20 / 20).
    const unfiltered = await read();
    assert.equal(unfiltered.status, 200);
    assert.equal(unfiltered.body.diagnostics.clients, 2);
    assert.equal(unfiltered.body.diagnostics.confirmedTotal, 50);
    assert.equal(unfiltered.body.diagnostics.includingPresumedTotal, 60);
    assert.equal(unfiltered.body.diagnostics.confirmed.length, 2);

    // Filtered by Negozio A, by pdvOrigine Negozio A, and by Addetto 1:
    // CF_OTHER is excluded, while CF_MULTI retains its full T0-T5 cross-sell gettoni from Negozio B / Addetto 2
    // (2 explicit piste = 30 EUR; +1 presumed initial smartphone = 3 piste = 40 EUR; T6 assicurazioni excluded).
    for (const [label, override] of [
      ["pdvFilter=Negozio A", { pdvFilter: ["Negozio A"] }],
      ["pdvOrigineFilter=Negozio A", { pdvOrigineFilter: ["Negozio A"] }],
      ["addettoFilter=Addetto 1", { addettoFilter: "Addetto 1" }],
    ]) {
      const res = await read(override);
      assert.equal(res.status, 200, label);
      assert.equal(res.body.sourceTotal, 1, `${label}: only Negozio A / Addetto 1 SIM source`);
      assert.equal(res.body.counts.admitted, 1, `${label}: SIM admitted`);
      const d = res.body.diagnostics;
      assert.equal(d.clients, 1, `${label}: only Cliente Multi selected`);
      assert.equal(d.period, 1, label);
      assert.equal(d.discrepancy, 0, label);
      assert.equal(d.confirmedTotal, 30, `${label}: explicit T0-T5 cross-sell (fisso + energia) preserved`);
      assert.equal(d.includingPresumedTotal, 40, `${label}: explicit + presumed T0 smartphone preserved, T6 excluded`);
      assert.equal(d.confirmed.length, 1, label);
      assert.deepEqual(d.confirmed[0], {
        journeyId: journeyMulti.id,
        cliente: "Cliente Multi",
        real: 30,
        includingPresumed: 40,
        base: 40,
        extra: 0,
        extraCoppie: 0,
        baseExplicit: 30,
        extraExplicit: 0,
        presumed: 10,
        manualConfirmed: 0,
      }, label);
    }
  } finally {
    await cleanupOrg(pool, a);
    await pool.end();
  }
});

test("report-mobile-sources preserves extra T1-T5 smartphone pair (+20 EUR) under PDV and addetto filters", async () => {
  const pool = await newPool();
  const a = await signup({ prefix: "cj_sim_extra_pair" });
  try {
    await pool.query(`INSERT INTO organization_config (organization_id, config)
      VALUES ($1, '{"customerJourneyTriggerDate":"2026-01-01"}')`, [a.orgId]);

    // Customer opened at T0 in Negozio A / Addetto 1 with an additional SIM + smartphone pair (+20 EUR)
    // sold and explicitly paid at T1 in Negozio B / Addetto 2, plus explicit base cross-sell in T2/T5
    // and an out-of-window T6 SIM + smartphone pair that must be excluded.
    const { rows: [saleT0] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 201, '2026-07-05', 'Cliente Extra', 'Addetto 1', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio A" },
      addetto: { nominativo: "Addetto 1" },
      cliente: { codiceFiscale: "CF_EXTRA", nome: "Cliente Extra" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T0" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone T0" },
      ],
    })]);
    const { rows: [saleExtra] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 202, '2026-08-15', 'Cliente Extra', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_EXTRA", nome: "Cliente Extra" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T1" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone extra T1" },
      ],
    })]);
    const { rows: [saleT6] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 203, '2027-01-12', 'Cliente Extra', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_EXTRA", nome: "Cliente Extra" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T6" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone T6 fuori finestra" },
      ],
    })]);
    const { rows: [journeyExtra] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_EXTRA', 'privato', 'Cliente Extra', '2026-07-05')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce T0',
         'Negozio A', 'Addetto 1', '8939000000000000101', true, 'inserito', NULL, NULL, '2026-07-05', '2026-07-05'),
        ($1, $2, 'telefono', $3, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone T0',
         'Negozio A', 'Addetto 1', '8939000000000000101', false, 'inserito', NULL, NULL, '2026-07-05', '2026-07-05'),
        ($1, $2, 'mobile', $4, 1, 'UNTIED', 'VOCE', 'SIM voce T1',
         'Negozio B', 'Addetto 2', '8939000000000000102', false, 'inserito', 'pagato', 'pagato', '2026-08-15', '2026-08-15'),
        ($1, $2, 'telefono', $4, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone extra T1',
         'Negozio B', 'Addetto 2', '8939000000000000102', false, 'inserito', 'pagato', 'pagato', '2026-08-15', '2026-08-15'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-09-10', '2026-09-10'),
        ($1, $2, 'energia', NULL, NULL, 'ENERGIA', 'LUCE', 'Luce casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'riaccreditato', 'riaccreditato', '2026-12-15', '2026-12-15'),
        ($1, $2, 'mobile', $5, 1, 'UNTIED', 'VOCE', 'SIM voce T6',
         'Negozio B', 'Addetto 2', '8939000000000000103', false, 'inserito', 'pagato', 'pagato', '2027-01-12', '2027-01-12'),
        ($1, $2, 'telefono', $5, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone T6 fuori finestra',
         'Negozio B', 'Addetto 2', '8939000000000000103', false, 'inserito', 'pagato', 'pagato', '2027-01-12', '2027-01-12')`,
      [a.orgId, journeyExtra.id, saleT0.id, saleExtra.id, saleT6.id]);

    // Unrelated customer solely in Negozio B / Addetto 2 (excluded under Negozio A / Addetto 1, included under Negozio B / Addetto 2).
    const { rows: [saleOnlyB] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 204, '2026-07-10', 'Cliente Solo B', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_ONLY_B", nome: "Cliente Solo B" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce" },
      ],
    })]);
    const { rows: [journeyOnlyB] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_ONLY_B', 'privato', 'Cliente Solo B', '2026-07-10')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce',
         'Negozio B', 'Addetto 2', '8939000000000000201', true, 'inserito', NULL, NULL, '2026-07-10', '2026-07-10'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-08-01', '2026-08-01')`,
      [a.orgId, journeyOnlyB.id, saleOnlyB.id]);

    const read = (filterOverrides = {}) => jsonReq(`${BASE}/api/customer-journeys/report-mobile-sources?${new URLSearchParams({
      from: "2026-07-01",
      to: "2026-07-31",
      filters: JSON.stringify({
        typeFilter: "tutti",
        pdvFilter: [],
        addettoFilter: "tutti",
        stateFilter: "tutti",
        search: "",
        ...filterOverrides,
      }),
    })}`, { headers: { Cookie: a.cookieHeader } });

    const expectedExtraRow = {
      journeyId: journeyExtra.id,
      cliente: "Cliente Extra",
      real: 50,
      includingPresumed: 60,
      base: 40,
      extra: 20,
      extraCoppie: 1,
      baseExplicit: 30,
      extraExplicit: 20,
      presumed: 10,
      manualConfirmed: 0,
    };
    const expectedOnlyBRow = {
      journeyId: journeyOnlyB.id,
      cliente: "Cliente Solo B",
      real: 20,
      includingPresumed: 20,
      base: 20,
      extra: 0,
      extraCoppie: 0,
      baseExplicit: 20,
      extraExplicit: 0,
      presumed: 0,
      manualConfirmed: 0,
    };

    // Baseline unfiltered: CF_EXTRA (50 explicit / 60 with presumed, 1 extra pair) + CF_ONLY_B (20 / 20).
    const unfiltered = await read();
    assert.equal(unfiltered.status, 200);
    assert.equal(unfiltered.body.diagnostics.clients, 2);
    assert.equal(unfiltered.body.diagnostics.confirmedTotal, 70);
    assert.equal(unfiltered.body.diagnostics.includingPresumedTotal, 80);
    const unfilteredExtra = unfiltered.body.diagnostics.confirmed.find(c => c.journeyId === journeyExtra.id);
    assert.deepEqual(unfilteredExtra, expectedExtraRow);

    // Filtered by Negozio A / Addetto 1: CF_ONLY_B is excluded, while CF_EXTRA keeps its +20 EUR extra pair
    // sold in Negozio B / Addetto 2 (T6 pair remains excluded).
    for (const [label, override] of [
      ["pdvFilter=Negozio A", { pdvFilter: ["Negozio A"] }],
      ["pdvOrigineFilter=Negozio A", { pdvOrigineFilter: ["Negozio A"] }],
      ["addettoFilter=Addetto 1", { addettoFilter: "Addetto 1" }],
    ]) {
      const res = await read(override);
      assert.equal(res.status, 200, label);
      assert.equal(res.body.sourceTotal, 1, `${label}: only Negozio A / Addetto 1 July SIM source`);
      assert.equal(res.body.counts.admitted, 1, `${label}: SIM admitted`);
      const d = res.body.diagnostics;
      assert.equal(d.clients, 1, `${label}: only Cliente Extra selected`);
      assert.equal(d.period, 1, label);
      assert.equal(d.discrepancy, 0, label);
      assert.equal(d.confirmedTotal, 50, `${label}: 30 base explicit + 20 extra pair explicit`);
      assert.equal(d.includingPresumedTotal, 60, `${label}: 40 base incl. presumed + 20 extra pair`);
      assert.equal(d.confirmed.length, 1, label);
      assert.deepEqual(d.confirmed[0], expectedExtraRow, label);
    }

    // Filtered by Negozio B / Addetto 2: CF_EXTRA is selected via its T1 extra SIM + smartphone pair
    // alongside CF_ONLY_B, preserving extraCoppie, extraExplicit, confirmedTotal and includingPresumedTotal.
    for (const [label, override] of [
      ["pdvFilter=Negozio B", { pdvFilter: ["Negozio B"] }],
      ["pdvOrigineFilter=Negozio B", { pdvOrigineFilter: ["Negozio B"] }],
      ["addettoFilter=Addetto 2", { addettoFilter: "Addetto 2" }],
    ]) {
      const res = await read(override);
      assert.equal(res.status, 200, label);
      assert.equal(res.body.sourceTotal, 1, `${label}: only Cliente Solo B July SIM source in period`);
      assert.equal(res.body.counts.admitted, 1, `${label}: July SIM admitted`);
      const d = res.body.diagnostics;
      assert.equal(d.clients, 2, `${label}: both Cliente Extra (via T1 pair) and Cliente Solo B selected`);
      assert.equal(d.period, 1, label);
      assert.equal(d.later, 1, `${label}: Cliente Extra August T1 SIM counted as later`);
      assert.equal(d.discrepancy, 0, label);
      assert.equal(d.confirmedTotal, 70, `${label}: 50 Cliente Extra + 20 Cliente Solo B`);
      assert.equal(d.includingPresumedTotal, 80, `${label}: 60 Cliente Extra + 20 Cliente Solo B`);
      assert.equal(d.confirmed.length, 2, label);
      assert.deepEqual(d.confirmed.find(c => c.journeyId === journeyExtra.id), expectedExtraRow, label);
      assert.deepEqual(d.confirmed.find(c => c.journeyId === journeyOnlyB.id), expectedOnlyBRow, label);
    }
  } finally {
    await cleanupOrg(pool, a);
    await pool.end();
  }
});

test("report-mobile-sources enforces SQL operator addettiFilter on extra T1-T5 smartphone pairs (+20 EUR)", async () => {
  const pool = await newPool();
  const a = await signup({ prefix: "cj_sim_op_extra_pair" });
  try {
    await pool.query(`INSERT INTO organization_config (organization_id, config)
      VALUES ($1, '{"customerJourneyTriggerDate":"2026-01-01"}')`, [a.orgId]);

    // Multi-addetto customer: opened at T0 by Addetto 1 (Negozio A) with an initial smartphone,
    // plus an explicit extra SIM + smartphone pair (+20 EUR) and cross-sell tracks sold in T1-T5
    // by Addetto 2 (Negozio B), plus an out-of-window T6 pair by Addetto 2.
    const { rows: [saleT0] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 301, '2026-07-05', 'Cliente Multi Operatore', 'Addetto 1', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio A" },
      addetto: { nominativo: "Addetto 1" },
      cliente: { codiceFiscale: "CF_OP_EXTRA", nome: "Cliente Multi Operatore" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T0" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone T0" },
      ],
    })]);
    const { rows: [saleExtra] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 302, '2026-08-15', 'Cliente Multi Operatore', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_OP_EXTRA", nome: "Cliente Multi Operatore" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T1" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone extra T1" },
      ],
    })]);
    const { rows: [saleT6] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 303, '2027-01-12', 'Cliente Multi Operatore', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_OP_EXTRA", nome: "Cliente Multi Operatore" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T6" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone T6 fuori finestra" },
      ],
    })]);
    const { rows: [journeyExtra] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_OP_EXTRA', 'privato', 'Cliente Multi Operatore', '2026-07-05')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce T0',
         'Negozio A', 'Addetto 1', '8939000000000000301', true, 'inserito', NULL, NULL, '2026-07-05', '2026-07-05'),
        ($1, $2, 'telefono', $3, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone T0',
         'Negozio A', 'Addetto 1', '8939000000000000301', false, 'inserito', NULL, NULL, '2026-07-05', '2026-07-05'),
        ($1, $2, 'mobile', $4, 1, 'UNTIED', 'VOCE', 'SIM voce T1',
         'Negozio B', 'Addetto 2', '8939000000000000302', false, 'inserito', 'pagato', 'pagato', '2026-08-15', '2026-08-15'),
        ($1, $2, 'telefono', $4, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone extra T1',
         'Negozio B', 'Addetto 2', '8939000000000000302', false, 'inserito', 'pagato', 'pagato', '2026-08-15', '2026-08-15'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-09-10', '2026-09-10'),
        ($1, $2, 'energia', NULL, NULL, 'ENERGIA', 'LUCE', 'Luce casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'riaccreditato', 'riaccreditato', '2026-12-15', '2026-12-15'),
        ($1, $2, 'mobile', $5, 1, 'UNTIED', 'VOCE', 'SIM voce T6',
         'Negozio B', 'Addetto 2', '8939000000000000303', false, 'inserito', 'pagato', 'pagato', '2027-01-12', '2027-01-12'),
        ($1, $2, 'telefono', $5, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone T6 fuori finestra',
         'Negozio B', 'Addetto 2', '8939000000000000303', false, 'inserito', 'pagato', 'pagato', '2027-01-12', '2027-01-12')`,
      [a.orgId, journeyExtra.id, saleT0.id, saleExtra.id, saleT6.id]);

    // Second customer owned solely by Addetto 2 (Negozio B) in July.
    const { rows: [saleOnlyB] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 304, '2026-07-10', 'Cliente Solo Addetto 2', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_OP_ONLY_B", nome: "Cliente Solo Addetto 2" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce" },
      ],
    })]);
    const { rows: [journeyOnlyB] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_OP_ONLY_B', 'privato', 'Cliente Solo Addetto 2', '2026-07-10')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce',
         'Negozio B', 'Addetto 2', '8939000000000000401', true, 'inserito', NULL, NULL, '2026-07-10', '2026-07-10'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-08-01', '2026-08-01')`,
      [a.orgId, journeyOnlyB.id, saleOnlyB.id]);

    const read = (from, to, filterOverrides = {}) => jsonReq(`${BASE}/api/customer-journeys/report-mobile-sources?${new URLSearchParams({
      from,
      to,
      filters: JSON.stringify({
        typeFilter: "tutti",
        pdvFilter: [],
        addettoFilter: "tutti",
        stateFilter: "tutti",
        search: "",
        ...filterOverrides,
      }),
    })}`, { headers: { Cookie: a.cookieHeader } });

    // Admin baseline (also warms diagnostic cache before switching to operator roles).
    const adminJuly = await read("2026-07-01", "2026-07-31");
    assert.equal(adminJuly.status, 200);
    assert.equal(adminJuly.body.diagnostics.clients, 2);
    assert.equal(adminJuly.body.diagnostics.confirmedTotal, 70);
    assert.equal(adminJuly.body.diagnostics.includingPresumedTotal, 80);

    // Operator restricted to Addetto 1: SQL addettiFilter excludes Addetto 2's T1 extra smartphone pair (+20 EUR),
    // T2 fisso, T5 energia, T6 pair, and Cliente Solo Addetto 2.
    await setRole(pool, a.profileId, "operatore", [" addetto 1 "]);
    const expectedAddetto1Row = {
      journeyId: journeyExtra.id,
      cliente: "Cliente Multi Operatore",
      real: 0,
      includingPresumed: 20,
      base: 20,
      extra: 0,
      extraCoppie: 0,
      baseExplicit: 0,
      extraExplicit: 0,
      presumed: 20,
      manualConfirmed: 0,
    };
    for (const [label, from, to] of [
      ["Addetto 1 July", "2026-07-01", "2026-07-31"],
      ["Addetto 1 July-Aug", "2026-07-01", "2026-08-31"],
    ]) {
      const res = await read(from, to);
      assert.equal(res.status, 200, label);
      assert.equal(res.body.sourceTotal, 1, `${label}: only Addetto 1 T0 SIM source`);
      assert.equal(res.body.counts.admitted, 1, label);
      const d = res.body.diagnostics;
      assert.equal(d.clients, 1, `${label}: only Cliente Multi Operatore visible`);
      assert.equal(d.period, 1, label);
      assert.equal(d.later, 0, `${label}: Addetto 2 August SIM must not appear as later`);
      assert.equal(d.discrepancy, 0, label);
      assert.equal(d.confirmedTotal, 0, `${label}: Addetto 2 extra pair and tracks must not enter confirmedTotal`);
      assert.equal(d.includingPresumedTotal, 20, `${label}: only Addetto 1 presumed T0 smartphone`);
      assert.equal(d.confirmed.length, 1, label);
      assert.deepEqual(d.confirmed[0], expectedAddetto1Row, label);
    }
    // UI filter cannot widen an operator's SQL perimeter to another addetto or PDV.
    const op1Spoof = await read("2026-07-01", "2026-08-31", { addettoFilter: "Addetto 2", pdvFilter: ["Negozio B"] });
    assert.equal(op1Spoof.status, 200);
    assert.equal(op1Spoof.body.sourceTotal, 0);
    assert.equal(op1Spoof.body.diagnostics.clients, 0);
    assert.equal(op1Spoof.body.diagnostics.confirmedTotal, 0);
    assert.equal(op1Spoof.body.diagnostics.includingPresumedTotal, 0);

    // Operator restricted to Addetto 2: SQL addettiFilter exposes only Addetto 2's items.
    // - In July, Addetto 1's T0 SIM on Cliente Multi Operatore is hidden, so only Cliente Solo Addetto 2 is in cohort.
    // - In August / July-August, Cliente Multi Operatore keeps Addetto 2's T1 extra pair (+20 EUR) and T2/T5 tracks,
    //   while excluding Addetto 1's T0 presumed smartphone (includingPresumed 50, not 60) and the out-of-window T6 pair.
    await setRole(pool, a.profileId, "operatore", ["Addetto 2"]);
    const expectedAddetto2ExtraRow = {
      journeyId: journeyExtra.id,
      cliente: "Cliente Multi Operatore",
      real: 50,
      includingPresumed: 50,
      base: 30,
      extra: 20,
      extraCoppie: 1,
      baseExplicit: 30,
      extraExplicit: 20,
      presumed: 0,
      manualConfirmed: 0,
    };
    const expectedAddetto2OnlyBRow = {
      journeyId: journeyOnlyB.id,
      cliente: "Cliente Solo Addetto 2",
      real: 20,
      includingPresumed: 20,
      base: 20,
      extra: 0,
      extraCoppie: 0,
      baseExplicit: 20,
      extraExplicit: 0,
      presumed: 0,
      manualConfirmed: 0,
    };

    const op2July = await read("2026-07-01", "2026-07-31");
    assert.equal(op2July.status, 200);
    assert.equal(op2July.body.sourceTotal, 1);
    assert.equal(op2July.body.counts.admitted, 1);
    assert.equal(op2July.body.diagnostics.clients, 1);
    assert.equal(op2July.body.diagnostics.confirmedTotal, 20);
    assert.equal(op2July.body.diagnostics.includingPresumedTotal, 20);
    assert.deepEqual(op2July.body.diagnostics.confirmed, [expectedAddetto2OnlyBRow]);

    const op2Aug = await read("2026-08-01", "2026-08-31");
    assert.equal(op2Aug.status, 200);
    assert.equal(op2Aug.body.sourceTotal, 1);
    assert.equal(op2Aug.body.counts.admitted, 1);
    assert.equal(op2Aug.body.diagnostics.clients, 1);
    assert.equal(op2Aug.body.diagnostics.period, 1);
    assert.equal(op2Aug.body.diagnostics.later, 0);
    assert.equal(op2Aug.body.diagnostics.discrepancy, 0);
    assert.equal(op2Aug.body.diagnostics.confirmedTotal, 50);
    assert.equal(op2Aug.body.diagnostics.includingPresumedTotal, 50);
    assert.deepEqual(op2Aug.body.diagnostics.confirmed, [expectedAddetto2ExtraRow]);

    const op2JulAug = await read("2026-07-01", "2026-08-31");
    assert.equal(op2JulAug.status, 200);
    assert.equal(op2JulAug.body.sourceTotal, 2);
    assert.equal(op2JulAug.body.counts.admitted, 2);
    assert.equal(op2JulAug.body.diagnostics.clients, 2);
    assert.equal(op2JulAug.body.diagnostics.confirmedTotal, 70);
    assert.equal(op2JulAug.body.diagnostics.includingPresumedTotal, 70);
    assert.equal(op2JulAug.body.diagnostics.confirmed.length, 2);
    assert.deepEqual(op2JulAug.body.diagnostics.confirmed.find(c => c.journeyId === journeyExtra.id), expectedAddetto2ExtraRow);
    assert.deepEqual(op2JulAug.body.diagnostics.confirmed.find(c => c.journeyId === journeyOnlyB.id), expectedAddetto2OnlyBRow);

    const op2Spoof = await read("2026-07-01", "2026-08-31", { addettoFilter: "Addetto 1", pdvFilter: ["Negozio A"] });
    assert.equal(op2Spoof.status, 200);
    assert.equal(op2Spoof.body.sourceTotal, 0);
    assert.equal(op2Spoof.body.diagnostics.clients, 0);
    assert.equal(op2Spoof.body.diagnostics.confirmedTotal, 0);
    assert.equal(op2Spoof.body.diagnostics.includingPresumedTotal, 0);

    // Operator with empty bisuite_addetti sees no rows and zero totals (never falls back to whole tenant).
    await setRole(pool, a.profileId, "operatore", []);
    const opEmpty = await read("2026-07-01", "2026-08-31");
    assert.equal(opEmpty.status, 200);
    assert.equal(opEmpty.body.sourceTotal, 0);
    assert.equal(opEmpty.body.diagnostics.clients, 0);
    assert.equal(opEmpty.body.diagnostics.confirmedTotal, 0);
    assert.equal(opEmpty.body.diagnostics.includingPresumedTotal, 0);
    assert.deepEqual(opEmpty.body.diagnostics.confirmed, []);
  } finally {
    await cleanupOrg(pool, a);
    await pool.end();
  }
});

test("report-mobile-sources keeps presumed extra T1-T5 smartphone pair (+20 EUR) out of confirmedTotal under PDV and addetto filters", async () => {
  const pool = await newPool();
  const a = await signup({ prefix: "cj_sim_extra_presumed" });
  try {
    await pool.query(`INSERT INTO organization_config (organization_id, config)
      VALUES ($1, '{"customerJourneyTriggerDate":"2026-01-01"}')`, [a.orgId]);

    // Customer opened at T0 in Negozio A / Addetto 1 with an extra SIM + smartphone pair at T1
    // in Negozio B / Addetto 2 where the extra SIM is explicitly paid ('pagato') but the extra
    // smartphone has empty economic_state (NULL -> liquidato presunto +20 EUR), plus explicit
    // base cross-sell (fisso + energia = 30 EUR) and an out-of-window T6 presumed pair.
    const { rows: [saleT0] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 301, '2026-07-05', 'Cliente Extra Presunto', 'Addetto 1', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio A" },
      addetto: { nominativo: "Addetto 1" },
      cliente: { codiceFiscale: "CF_EXTRA_PRES", nome: "Cliente Extra Presunto" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T0" },
      ],
    })]);
    const { rows: [saleExtra] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 302, '2026-08-15', 'Cliente Extra Presunto', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_EXTRA_PRES", nome: "Cliente Extra Presunto" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T1" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone extra T1 presunto" },
      ],
    })]);
    const { rows: [saleT6] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 303, '2027-01-12', 'Cliente Extra Presunto', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_EXTRA_PRES", nome: "Cliente Extra Presunto" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce T6" },
        { id: 2, categoria: { nome: "TELEFONIA" }, tipologia: { nome: "SMARTPHONE" }, descrizione: "Smartphone T6 fuori finestra" },
      ],
    })]);
    const { rows: [journeyPresumed] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_EXTRA_PRES', 'privato', 'Cliente Extra Presunto', '2026-07-05')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce T0',
         'Negozio A', 'Addetto 1', '8939000000000000301', true, 'inserito', NULL, NULL, '2026-07-05', '2026-07-05'),
        ($1, $2, 'mobile', $4, 1, 'UNTIED', 'VOCE', 'SIM voce T1',
         'Negozio B', 'Addetto 2', '8939000000000000302', false, 'inserito', 'pagato', 'pagato', '2026-08-15', '2026-08-15'),
        ($1, $2, 'telefono', $4, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone extra T1 presunto',
         'Negozio B', 'Addetto 2', '8939000000000000302', false, 'inserito', NULL, NULL, '2026-08-15', '2026-08-15'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-09-10', '2026-09-10'),
        ($1, $2, 'energia', NULL, NULL, 'ENERGIA', 'LUCE', 'Luce casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'riaccreditato', 'riaccreditato', '2026-12-15', '2026-12-15'),
        ($1, $2, 'mobile', $5, 1, 'UNTIED', 'VOCE', 'SIM voce T6',
         'Negozio B', 'Addetto 2', '8939000000000000303', false, 'inserito', 'pagato', 'pagato', '2027-01-12', '2027-01-12'),
        ($1, $2, 'telefono', $5, 2, 'TELEFONIA', 'SMARTPHONE', 'Smartphone T6 fuori finestra',
         'Negozio B', 'Addetto 2', '8939000000000000303', false, 'inserito', NULL, NULL, '2027-01-12', '2027-01-12')`,
      [a.orgId, journeyPresumed.id, saleT0.id, saleExtra.id, saleT6.id]);

    // Unrelated customer solely in Negozio B / Addetto 2.
    const { rows: [saleOnlyB] } = await pool.query(`INSERT INTO bisuite_sales
      (organization_id, bisuite_id, data_vendita, nome_cliente, nome_addetto, stato, raw_data)
      VALUES ($1, 304, '2026-07-10', 'Cliente Solo B', 'Addetto 2', 'INSERITA', $2::jsonb)
      RETURNING id`, [a.orgId, JSON.stringify({
      attivita: { nominativo: "Negozio B" },
      addetto: { nominativo: "Addetto 2" },
      cliente: { codiceFiscale: "CF_ONLY_B_PRES", nome: "Cliente Solo B" },
      articoli: [
        { id: 1, categoria: { nome: "UNTIED" }, tipologia: { nome: "VOCE" }, descrizione: "SIM voce" },
      ],
    })]);
    const { rows: [journeyOnlyB] } = await pool.query(`INSERT INTO customer_journeys
      (organization_id, customer_key, customer_type, nome, opened_at)
      VALUES ($1, 'CF_ONLY_B_PRES', 'privato', 'Cliente Solo B', '2026-07-10')
      RETURNING id`, [a.orgId]);
    await pool.query(`INSERT INTO customer_journey_items
      (organization_id, journey_id, driver, bisuite_sale_id, bisuite_article_id, categoria, tipologia, descrizione,
       pdv_origine, addetto, iccid, cj_trigger_mobile, state, economic_state, drms_outcome_state, data_inserimento, data_attivazione)
      VALUES
        ($1, $2, 'mobile', $3, 1, 'UNTIED', 'VOCE', 'SIM voce',
         'Negozio B', 'Addetto 2', '8939000000000000401', true, 'inserito', NULL, NULL, '2026-07-10', '2026-07-10'),
        ($1, $2, 'fisso', NULL, NULL, 'FISSO', 'FTTH', 'Fibra casa',
         'Negozio B', 'Addetto 2', NULL, false, 'inserito', 'pagato', 'pagato', '2026-08-01', '2026-08-01')`,
      [a.orgId, journeyOnlyB.id, saleOnlyB.id]);

    const read = (filterOverrides = {}) => jsonReq(`${BASE}/api/customer-journeys/report-mobile-sources?${new URLSearchParams({
      from: "2026-07-01",
      to: "2026-07-31",
      filters: JSON.stringify({
        typeFilter: "tutti",
        pdvFilter: [],
        addettoFilter: "tutti",
        stateFilter: "tutti",
        search: "",
        ...filterOverrides,
      }),
    })}`, { headers: { Cookie: a.cookieHeader } });

    const expectedPresumedRow = {
      journeyId: journeyPresumed.id,
      cliente: "Cliente Extra Presunto",
      real: 30,
      includingPresumed: 50,
      base: 30,
      extra: 20,
      extraCoppie: 1,
      baseExplicit: 30,
      extraExplicit: 0,
      presumed: 20,
      manualConfirmed: 0,
    };
    const expectedOnlyBRow = {
      journeyId: journeyOnlyB.id,
      cliente: "Cliente Solo B",
      real: 20,
      includingPresumed: 20,
      base: 20,
      extra: 0,
      extraCoppie: 0,
      baseExplicit: 20,
      extraExplicit: 0,
      presumed: 0,
      manualConfirmed: 0,
    };

    // Baseline unfiltered: presumed +20 EUR extra pair excluded from confirmedTotal (50), included in includingPresumedTotal (70).
    const unfiltered = await read();
    assert.equal(unfiltered.status, 200);
    assert.equal(unfiltered.body.diagnostics.clients, 2);
    assert.equal(unfiltered.body.diagnostics.confirmedTotal, 50);
    assert.equal(unfiltered.body.diagnostics.includingPresumedTotal, 70);
    assert.deepEqual(
      unfiltered.body.diagnostics.confirmed.find(c => c.journeyId === journeyPresumed.id),
      expectedPresumedRow,
    );

    // Filtered by Negozio A / Addetto 1: CF_ONLY_B_PRES excluded; CF_EXTRA_PRES keeps extraCoppie=1,
    // extraExplicit=0, presumed=20, confirmedTotal=30 (no inflation) and includingPresumedTotal=50.
    for (const [label, override] of [
      ["pdvFilter=Negozio A", { pdvFilter: ["Negozio A"] }],
      ["pdvOrigineFilter=Negozio A", { pdvOrigineFilter: ["Negozio A"] }],
      ["addettoFilter=Addetto 1", { addettoFilter: "Addetto 1" }],
    ]) {
      const res = await read(override);
      assert.equal(res.status, 200, label);
      assert.equal(res.body.sourceTotal, 1, `${label}: only Negozio A / Addetto 1 July SIM source`);
      assert.equal(res.body.counts.admitted, 1, `${label}: SIM admitted`);
      const d = res.body.diagnostics;
      assert.equal(d.clients, 1, `${label}: only Cliente Extra Presunto selected`);
      assert.equal(d.period, 1, label);
      assert.equal(d.discrepancy, 0, label);
      assert.equal(d.confirmedTotal, 30, `${label}: confirmedTotal excludes presumed +20 EUR extra pair`);
      assert.equal(d.includingPresumedTotal, 50, `${label}: includingPresumedTotal includes presumed +20 EUR extra pair`);
      assert.equal(d.confirmed.length, 1, label);
      assert.deepEqual(d.confirmed[0], expectedPresumedRow, label);
    }

    // Filtered by Negozio B / Addetto 2: CF_EXTRA_PRES selected via its T1 pair alongside CF_ONLY_B_PRES,
    // preserving separation between confirmedTotal (50) and includingPresumedTotal (70).
    for (const [label, override] of [
      ["pdvFilter=Negozio B", { pdvFilter: ["Negozio B"] }],
      ["pdvOrigineFilter=Negozio B", { pdvOrigineFilter: ["Negozio B"] }],
      ["addettoFilter=Addetto 2", { addettoFilter: "Addetto 2" }],
    ]) {
      const res = await read(override);
      assert.equal(res.status, 200, label);
      assert.equal(res.body.sourceTotal, 1, `${label}: only Cliente Solo B July SIM source in period`);
      assert.equal(res.body.counts.admitted, 1, `${label}: July SIM admitted`);
      const d = res.body.diagnostics;
      assert.equal(d.clients, 2, `${label}: both Cliente Extra Presunto (via T1 pair) and Cliente Solo B selected`);
      assert.equal(d.period, 1, label);
      assert.equal(d.later, 1, `${label}: Cliente Extra Presunto August T1 SIM counted as later`);
      assert.equal(d.discrepancy, 0, label);
      assert.equal(d.confirmedTotal, 50, `${label}: 30 Cliente Extra Presunto + 20 Cliente Solo B (no presumed inflation)`);
      assert.equal(d.includingPresumedTotal, 70, `${label}: 50 Cliente Extra Presunto + 20 Cliente Solo B`);
      assert.equal(d.confirmed.length, 2, label);
      assert.deepEqual(d.confirmed.find(c => c.journeyId === journeyPresumed.id), expectedPresumedRow, label);
      assert.deepEqual(d.confirmed.find(c => c.journeyId === journeyOnlyB.id), expectedOnlyBRow, label);
    }
  } finally {
    await cleanupOrg(pool, a);
    await pool.end();
  }
});
