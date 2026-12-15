import { test } from 'node:test';
import assert from 'node:assert/strict';

// Test suite Customer Journey reportistica + filtri condivisi (Task #189).
// Logica pura di `shared/customerJourney.ts`: NON serve né dev server né DB,
// il modulo TS è caricato via loader `tsx`.
//
// Copre i due target del task:
//   - `aggregateReport`: aggregazione item-level lungo una dimensione
//     (negozio / addetto / cliente). clienti = journey distinte (Set su
//     journeyId), contratti = numero item, attivati = item in stato attivo
//     (isCjItemActive), valore = somma importi, ordinamento per valore↓.
//   - `matchesCjFilters` + `cjSearchMatches`: il filtraggio condiviso fra
//     "Schede clienti" e "Reportistica". Lo stesso predicato deve agire in
//     modo identico su una journey (array di facet PDV/addetti/stati) e su una
//     riga report (singolo PDV/addetto/stato wrappato in array).

const {
  aggregateReport,
  matchesCjFilters,
  matchesCjDriverFilter, isCjEconomicPresumedPaid, economicStateDisplayLabel, CJ_PRESUMED_PAID_LABEL,
  nextCjDriverFilterMode,
  isCjDriverFilterActive,
  cjSearchMatches,
  cjJourneySearchHay,
  isCjItemActive,
  CJ_GETTONE_TABLE,
  CJ_MAX_PISTE,
  gettoneForPiste,
  gettoneIncremento,
  buildGettoneJourneys,
  buildGettoneAuditDetails,
  filterGettoneByDate,
  filterGettoneByInsertDate,
  filterGettoneJourneysByFilters,
  getCjAllowedPdvKeys,
  getCjAllowedAddettoKeys,
  aggregateGettone,
  aggregateGettoneByPdv,
  aggregateGettoneByAddetto,
  aggregateGettoneAddettiByPdv,
  gettoneTotals,
  sortGettoneGroups,
  classifySaturationQuadrants,
  CJ_SATURATION_QUADRANT_META,
  crossSellPercentuali,
  simSaturationPct,
  gettoneDetailByKey,
  gettoneDetailByPdv,
  gettoneDetailByAddetto,
  classifyDriverPhase,
  summarizeDriversWithPhase,
  monthOfIso,
  CJ_NO_DESTINATION_FILTER_VALUE,
  cjReportPdv,
} = await import('../shared/customerJourney.ts');

test('business search finds company and contact without changing the title or other filters', () => {
  const journey = {
    ragioneSociale: 'Azienda Esempio', nominativo: 'LUCA VERDI',
    nome: 'Luca', cognome: 'Verdi', customerKey: 'TEST-BUSINESS',
    telefono: '0000000000', codiceCliente: 'CLIENTE-TEST',
  };
  const title = journey.ragioneSociale;
  const value = {
    customerType: 'azienda', pdvs: ['Negozio test'], addetti: ['Addetto test'],
    states: ['inserito'], searchHay: cjJourneySearchHay(journey, title),
  };
  const filters = {
    typeFilter: 'tutti', pdvFilter: [], addettoFilter: 'tutti',
    stateFilter: 'tutti', search: '',
  };
  for (const search of ['azienda esempio', ' LUCA VERDI ', 'verdi', 'TEST-BUSINESS', '0000000000', 'CLIENTE-TEST']) {
    assert.equal(matchesCjFilters(value, { ...filters, search }), true, search);
  }
  assert.equal(matchesCjFilters(value, { ...filters, search: 'altro referente' }), false);
  assert.equal(matchesCjFilters(value, { ...filters, search: 'luca', typeFilter: 'privato' }), false);
  assert.equal(matchesCjFilters(value, { ...filters, search: 'luca', pdvFilter: ['Altro negozio'] }), false);
  assert.equal(matchesCjFilters(value, { ...filters, search: 'luca', addettoFilter: 'Altro addetto' }), false);
  assert.equal(matchesCjFilters(value, { ...filters, search: 'luca', stateFilter: 'ko' }), false);
  assert.equal(journey.ragioneSociale, title);
});

test('journey search handles separate contact fields, individuals and missing optional data', () => {
  const journey = {
    ragioneSociale: null, nominativo: null, nome: 'Anna', cognome: 'Rossi',
    customerKey: 'TEST-PRIVATE', telefono: null, codiceCliente: null,
  };
  const hay = cjJourneySearchHay(journey, 'Anna Rossi');
  assert.equal(cjSearchMatches(hay, 'anna rossi'), true);
  assert.equal(cjSearchMatches(hay, 'rossi'), true);
  assert.equal(cjSearchMatches(hay, 'test-private'), true);
  assert.equal(cjSearchMatches(hay, ''), true);
  assert.equal(hay.includes('null'), false);
  assert.equal(hay.includes('undefined'), false);
  assert.equal(cjSearchMatches(cjJourneySearchHay({
    ...journey, ragioneSociale: 'Altra azienda', nome: null, cognome: null,
  }, 'Altra azienda'), 'anna'), false);
});

// Helper: costruisce una riga report con default sensati.
function row(over = {}) {
  return {
    journeyId: 'j1',
    customerKey: 'k1',
    customerType: 'privato',
    cliente: 'Mario Rossi',
    pdv: 'PDV Roma',
    pdvOrigine: over.pdv ?? 'PDV Roma',
    pdvDestinazione: null,
    addetto: 'Anna',
    state: 'attivato',
    driver: 'mobile',
    valore: 10,
    bisuiteSaleId: 'synthetic-initial',
    bisuiteArticleId: over.driver === 'telefono' ? 2 : 1,
    iccid: '89000000000000000001',
    categoria: over.driver === 'telefono' ? 'TELEFONIA' : 'UNTIED',
    tipologia: over.driver === 'telefono' ? 'SMARTPHONE' : 'RICARICABILE',
    eventDate: over.openedAt ?? '2026-07-05T00:00:00.000Z',
    ...over,
  };
}

const byPdv = (r) => ({ key: r.pdv || '—', label: r.pdv || 'Senza negozio' });
const byAddetto = (r) => ({ key: r.addetto || '—', label: r.addetto || 'Senza addetto' });
const byCliente = (r) => ({ key: r.journeyId, label: r.cliente || r.customerKey });

// ===========================================================================
// isCjItemActive: contratto degli stati "attivi" (coppia operativo +
// economico) su cui si basa il conteggio `attivati`. Blocca regressioni se
// qualcuno tocca la regola.
// ===========================================================================
test('isCjItemActive: KO operativo e annullato/stornato economico NON attivi, il resto sì', () => {
  for (const s of ['inserito', 'in_lavorazione', 'attivato']) {
    assert.equal(isCjItemActive({ state: s, economicState: null }), true, `${s} deve contare come attivo`);
    assert.equal(isCjItemActive({ state: s, economicState: 'pagato' }), true, `${s}+pagato attivo`);
    assert.equal(isCjItemActive({ state: s, economicState: 'riaccreditato' }), true, `${s}+riaccreditato attivo`);
    assert.equal(isCjItemActive({ state: s, economicState: 'annullato' }), false, `${s}+annullato NON attivo`);
    assert.equal(isCjItemActive({ state: s, economicState: 'stornato' }), false, `${s}+stornato NON attivo`);
  }
  assert.equal(isCjItemActive({ state: 'ko', economicState: 'pagato' }), false, 'ko NON deve contare come attivo');
  // Retro-compatibilità: valori economici legacy nel campo `state`.
  for (const s of ['pagato', 'riaccreditato']) assert.equal(isCjItemActive({ state: s }), true);
  for (const s of ['annullato', 'stornato']) assert.equal(isCjItemActive({ state: s }), false);
});

// ===========================================================================
// aggregateReport — conteggi per dimensione NEGOZIO.
// Due journey distinte nello stesso PDV con stati misti: clienti = 2 (Set),
// contratti = 3 item, attivati = 2 (uno ko escluso), nessun campo valore.
// ===========================================================================
test('aggregateReport: per negozio, clienti=journey distinte, contratti=item', () => {
  const rows = [
    row({ journeyId: 'j1', pdv: 'PDV Roma', state: 'attivato', valore: 10 }),
    row({ journeyId: 'j1', pdv: 'PDV Roma', state: 'ko', valore: 5 }),
    row({ journeyId: 'j2', pdv: 'PDV Roma', state: 'pagato', valore: 20 }),
  ];
  const g = aggregateReport(rows, byPdv);
  assert.equal(g.length, 1, 'un solo negozio');
  assert.equal(g[0].key, 'PDV Roma');
  assert.equal(g[0].clienti, 2, 'due journey distinte (j1, j2)');
  assert.equal(g[0].contratti, 3, 'tre item totali');
  assert.equal(g[0].attivati, 2, 'ko escluso dal conteggio attivati');
  assert.equal('valore' in g[0], false, 'il gruppo non espone più il campo valore');
});

// ===========================================================================
// aggregateReport — clienti conta journey DISTINTE, non item.
// Stessa journey con 3 item => clienti = 1.
// ===========================================================================
test('aggregateReport: clienti = journey distinte anche con più item', () => {
  const rows = [
    row({ journeyId: 'j1', driver: 'mobile' }),
    row({ journeyId: 'j1', driver: 'fisso' }),
    row({ journeyId: 'j1', driver: 'energia' }),
  ];
  const g = aggregateReport(rows, byPdv);
  assert.equal(g[0].clienti, 1, 'una sola journey distinta');
  assert.equal(g[0].contratti, 3, 'tre contratti/item');
});

// ===========================================================================
// aggregateReport — raggruppa per ADDETTO e ordina per contratti decrescenti
// (indipendentemente dal campo valore sulle righe in ingresso).
// ===========================================================================
test('aggregateReport: per addetto, ordinato per contratti decrescenti', () => {
  const rows = [
    row({ journeyId: 'j1', addetto: 'Anna', valore: 500 }),
    row({ journeyId: 'j2', addetto: 'Bruno', valore: 5 }),
    row({ journeyId: 'j2', addetto: 'Bruno', valore: 5 }),
    row({ journeyId: 'j3', addetto: 'Bruno', valore: 5 }),
    row({ journeyId: 'j4', addetto: 'Carla', valore: 10 }),
    row({ journeyId: 'j4', addetto: 'Carla', valore: 10 }),
  ];
  const g = aggregateReport(rows, byAddetto);
  assert.deepEqual(g.map((x) => x.label), ['Bruno', 'Carla', 'Anna']);
  assert.deepEqual(g.map((x) => x.contratti), [3, 2, 1]);
});

// ===========================================================================
// aggregateReport — tie-break: a parità di contratti ordina per attivati↓,
// poi per label (it).
// ===========================================================================
test('aggregateReport: tie-break su attivati poi label', () => {
  const rows = [
    // Beta: 2 contratti, 1 attivo
    row({ journeyId: 'b1', addetto: 'Beta', state: 'attivato' }),
    row({ journeyId: 'b1', addetto: 'Beta', state: 'ko' }),
    // Alfa: 2 contratti, 2 attivi => prima di Beta (più attivi)
    row({ journeyId: 'a1', addetto: 'Alfa', state: 'attivato' }),
    row({ journeyId: 'a2', addetto: 'Alfa', state: 'pagato' }),
    // Gamma: 2 contratti, 1 attivo => stessi contratti+attivi di Beta => label
    row({ journeyId: 'g1', addetto: 'Gamma', state: 'attivato' }),
    row({ journeyId: 'g1', addetto: 'Gamma', state: 'ko' }),
  ];
  const g = aggregateReport(rows, byAddetto);
  // tutti 2 contratti. Alfa ha 2 attivi => primo. Beta e Gamma 1 attivo,
  // ordinati per label: Beta < Gamma.
  assert.deepEqual(g.map((x) => x.label), ['Alfa', 'Beta', 'Gamma']);
});

// ===========================================================================
// aggregateReport — dimensione CLIENTE: usa journeyId come key, fallback label
// su customerKey quando cliente è vuoto. Input vuoto => array vuoto.
// ===========================================================================
test('aggregateReport: per cliente con fallback label e input vuoto', () => {
  assert.deepEqual(aggregateReport([], byCliente), []);
  const rows = [
    row({ journeyId: 'j1', cliente: '', customerKey: 'PIVA123' }),
    row({ journeyId: 'j1', cliente: '', customerKey: 'PIVA123' }),
  ];
  const g = aggregateReport(rows, byCliente);
  assert.equal(g.length, 1);
  assert.equal(g[0].key, 'j1');
  assert.equal(g[0].label, 'PIVA123', 'fallback su customerKey quando cliente vuoto');
  assert.equal(g[0].clienti, 1);
  assert.equal(g[0].contratti, 2);
});

// ===========================================================================
// cjSearchMatches — ricerca case-insensitive, vuota => sempre match.
// ===========================================================================
test('cjSearchMatches: case-insensitive, vuoto/whitespace = match', () => {
  assert.equal(cjSearchMatches('Mario Rossi', ''), true);
  assert.equal(cjSearchMatches('Mario Rossi', '   '), true);
  assert.equal(cjSearchMatches('Mario Rossi', 'mario'), true);
  assert.equal(cjSearchMatches('Mario Rossi', 'ROSSI'), true);
  assert.equal(cjSearchMatches('Mario Rossi', 'verdi'), false);
  assert.equal(cjSearchMatches('', 'mario'), false);
});

// ===========================================================================
// matchesCjFilters — "tutti" = nessun vincolo, tutto passa.
// ===========================================================================
test('matchesCjFilters: filtri "tutti" lasciano passare tutto', () => {
  const all = { typeFilter: 'tutti', pdvFilter: [], addettoFilter: 'tutti', stateFilter: 'tutti', search: '' };
  const v = { customerType: 'privato', pdvs: ['PDV Roma'], addetti: ['Anna'], states: ['attivato'], searchHay: 'Mario' };
  assert.equal(matchesCjFilters(v, all), true);
});

// ===========================================================================
// matchesCjFilters — ogni faccetta filtra in modo indipendente.
// ===========================================================================
test('matchesCjFilters: tipo / negozio / addetto / stato filtrano', () => {
  const base = { typeFilter: 'tutti', pdvFilter: [], addettoFilter: 'tutti', stateFilter: 'tutti', search: '' };
  const v = { customerType: 'privato', pdvs: ['PDV Roma'], addetti: ['Anna'], states: ['attivato'], searchHay: 'Mario' };

  assert.equal(matchesCjFilters(v, { ...base, typeFilter: 'azienda' }), false);
  assert.equal(matchesCjFilters(v, { ...base, typeFilter: 'privato' }), true);

  assert.equal(matchesCjFilters(v, { ...base, pdvFilter: ['PDV Milano'] }), false);
  assert.equal(matchesCjFilters(v, { ...base, pdvFilter: ['PDV Roma'] }), true);

  assert.equal(matchesCjFilters(v, { ...base, addettoFilter: 'Bruno' }), false);
  assert.equal(matchesCjFilters(v, { ...base, addettoFilter: 'Anna' }), true);

  assert.equal(matchesCjFilters(v, { ...base, stateFilter: 'ko' }), false);
  assert.equal(matchesCjFilters(v, { ...base, stateFilter: 'attivato' }), true);
});

// ===========================================================================
// matchesCjFilters — combinazione di più filtri (AND).
// ===========================================================================
test('matchesCjFilters: i filtri si combinano in AND', () => {
  const v = { customerType: 'azienda', pdvs: ['PDV Roma'], addetti: ['Anna'], states: ['pagato'], searchHay: 'Acme SRL' };
  const f = { typeFilter: 'azienda', pdvFilter: ['PDV Roma'], addettoFilter: 'Anna', stateFilter: 'pagato', search: 'acme' };
  assert.equal(matchesCjFilters(v, f), true);
  // un solo mismatch (stato) => escluso
  assert.equal(matchesCjFilters(v, { ...f, stateFilter: 'attivato' }), false);
  // mismatch sulla ricerca => escluso
  assert.equal(matchesCjFilters(v, { ...f, search: 'altro' }), false);
});

// ===========================================================================
// matchesCjFilters — journey multi-facet: una journey con più PDV/addetti/stati
// matcha se uno qualunque dei suoi valori coincide (includes sull'array).
// ===========================================================================
test('matchesCjFilters: journey multi-facet matcha per includes', () => {
  const base = { typeFilter: 'tutti', pdvFilter: [], addettoFilter: 'tutti', stateFilter: 'tutti', search: '' };
  const j = {
    customerType: 'privato',
    pdvs: ['PDV Roma', 'PDV Milano'],
    addetti: ['Anna', 'Bruno'],
    states: ['attivato', 'ko'],
    searchHay: 'Mario Rossi',
  };
  assert.equal(matchesCjFilters(j, { ...base, pdvFilter: ['PDV Milano'] }), true);
  assert.equal(matchesCjFilters(j, { ...base, addettoFilter: 'Bruno' }), true);
  assert.equal(matchesCjFilters(j, { ...base, stateFilter: 'ko' }), true);
  assert.equal(matchesCjFilters(j, { ...base, pdvFilter: ['PDV Napoli'] }), false);
});

// ===========================================================================
// matchesCjFilters — multi-selezione PDV (Task #466): più negozi selezionati
// sono in OR ("uno qualsiasi dei scelti"), azzerare la selezione ([]) torna a
// "tutti".
// ===========================================================================
test('matchesCjFilters: multi-PDV in OR e ritorno a "tutti" con []', () => {
  const base = { typeFilter: 'tutti', pdvFilter: [], addettoFilter: 'tutti', stateFilter: 'tutti', search: '' };
  const roma = { customerType: 'privato', pdvs: ['PDV Roma'], addetti: ['Anna'], states: ['attivato'], searchHay: 'Mario' };
  const milano = { customerType: 'privato', pdvs: ['PDV Milano'], addetti: ['Bruno'], states: ['ko'], searchHay: 'Luigi' };
  const napoli = { customerType: 'privato', pdvs: ['PDV Napoli'], addetti: ['Carla'], states: ['inserito'], searchHay: 'Anna' };

  // due PDV selezionati: passano entrambi (OR), il terzo no
  const due = { ...base, pdvFilter: ['PDV Roma', 'PDV Milano'] };
  assert.equal(matchesCjFilters(roma, due), true);
  assert.equal(matchesCjFilters(milano, due), true);
  assert.equal(matchesCjFilters(napoli, due), false);

  // ritorno a "tutti": selezione vuota lascia passare tutto
  assert.equal(matchesCjFilters(roma, base), true);
  assert.equal(matchesCjFilters(milano, base), true);
  assert.equal(matchesCjFilters(napoli, base), true);
});

// ===========================================================================
// matchesCjFilters — facet vuoti (riga senza PDV/addetto/stato) NON matchano
// un filtro specifico, ma passano se il filtro è "tutti".
// ===========================================================================
test('matchesCjFilters: facet vuoti esclusi da filtro specifico', () => {
  const empty = { customerType: 'privato', pdvs: [], addetti: [], states: [], searchHay: '' };
  assert.equal(matchesCjFilters(empty, { typeFilter: 'tutti', pdvFilter: ['PDV Roma'], addettoFilter: 'tutti', stateFilter: 'tutti', search: '' }), false);
  assert.equal(matchesCjFilters(empty, { typeFilter: 'tutti', pdvFilter: [], addettoFilter: 'tutti', stateFilter: 'tutti', search: '' }), true);
});

test('matchesCjFilters: origine, destinazione senza fallback e ragione sociale sono indipendenti', () => {
  const base = {
    typeFilter: 'tutti', pdvFilter: [], addettoFilter: 'tutti',
    stateFilter: 'tutti', search: '',
  };
  const noDestination = {
    customerType: 'azienda',
    pdvs: ['PDV Origine'],
    pdvOrigini: ['PDV Origine'],
    pdvDestinazioni: [CJ_NO_DESTINATION_FILTER_VALUE],
    ragioneSociale: 'Gamma Energia Srl',
    addetti: ['Anna'], states: ['inserito'], searchHay: 'Gamma Energia Srl',
  };

  assert.equal(matchesCjFilters(noDestination, {
    ...base,
    pdvOrigineFilter: ['PDV Origine'],
    pdvDestinazioneFilter: [CJ_NO_DESTINATION_FILTER_VALUE],
    ragioneSocialeFilter: 'ENERGIA',
  }), true, 'origin and partial case-insensitive company-name filters match');
  assert.equal(matchesCjFilters(noDestination, {
    ...base, pdvDestinazioneFilter: ['PDV Origine'],
  }), false, 'the origin must never be treated as the destination');
  assert.equal(matchesCjFilters(noDestination, {
    ...base, pdvOrigineFilter: ['PDV Destinazione'],
  }), false, 'destination values must not leak into the origin facet');
  assert.equal(matchesCjFilters(noDestination, {
    ...base, ragioneSocialeFilter: 'altra società',
  }), false, 'the dedicated company filter must match only ragione sociale');
});

test('report rows keep missing destination distinct from real destinations under company search', () => {
  const rows = [
    {
      id: 'no-destination', customerType: 'azienda', pdv: 'PDV Origine',
      pdvOrigine: 'PDV Origine', pdvDestinazioneEffettiva: null, pdvDestinazione: 'Manuale PDV',
      ragioneSociale: 'Gamma Energia Srl', addetto: 'Anna', state: 'inserito',
      economicState: null, cliente: 'Gamma', customerKey: 'GAMMA-1',
    },
    {
      id: 'real-destination', customerType: 'azienda', pdv: 'PDV Origine',
      pdvOrigine: 'PDV Origine', pdvDestinazioneEffettiva: 'PDV Destinazione', pdvDestinazione: 'Manuale PDV',
      ragioneSociale: 'Gamma Energia Srl', addetto: 'Anna', state: 'inserito',
      economicState: null, cliente: 'Gamma', customerKey: 'GAMMA-2',
    },
    {
      id: 'other-company', customerType: 'azienda', pdv: 'PDV Origine',
      pdvOrigine: 'PDV Origine', pdvDestinazioneEffettiva: null, pdvDestinazione: null,
      ragioneSociale: 'Altra Società', addetto: 'Anna', state: 'inserito',
      economicState: null, cliente: 'Altro', customerKey: 'ALTRO-1',
    },
  ];
  const base = {
    typeFilter: 'tutti', pdvFilter: [], pdvOrigineFilter: ['PDV Origine'],
    addettoFilter: 'tutti', stateFilter: 'tutti', search: '',
    ragioneSocialeFilter: 'eNeRgIa',
  };
  const filterReportRows = (filters) => rows.filter((r) => {
    const destination = (r.pdvDestinazioneEffettiva ?? '').trim();
    return matchesCjFilters({
      customerType: r.customerType,
      pdvs: r.pdv ? [r.pdv] : [],
      pdvOrigini: r.pdvOrigine ? [r.pdvOrigine] : [],
      pdvDestinazioni: [destination || CJ_NO_DESTINATION_FILTER_VALUE],
      ragioneSociale: r.ragioneSociale,
      addetti: [r.addetto],
      states: [r.state],
      searchHay: [r.cliente, r.ragioneSociale, r.customerKey, r.addetto, r.pdvOrigine, r.pdvDestinazioneEffettiva].filter(Boolean).join(' '),
    }, filters);
  });

  assert.deepEqual(
    filterReportRows({ ...base, pdvDestinazioneFilter: [CJ_NO_DESTINATION_FILTER_VALUE] }).map(r => r.id),
    ['no-destination'],
    'the no-destination bucket must not fall back to the shared origin PDV',
  );
  assert.deepEqual(
    filterReportRows({ ...base, pdvDestinazioneFilter: ['PDV Destinazione'] }).map(r => r.id),
    ['real-destination'],
    'a real destination remains a separate match while company search stays partial and case-insensitive',
  );
});

// ===========================================================================
// COERENZA SCHEDE vs REPORT — stesso filtro, stessa decisione.
// Una journey con 2 item (Roma+attivato, Milano+ko) e le sue 2 righe report.
// Filtrando per pdv=Milano: la journey passa (ha Milano fra i suoi PDV), ma a
// livello report solo la riga di Milano passa. È il comportamento atteso del
// filtraggio condiviso: stessa logica, granularità diversa.
// ===========================================================================
test('coerenza schede/report: stesso predicato, granularità journey vs item', () => {
  const filter = { typeFilter: 'tutti', pdvFilter: ['PDV Milano'], addettoFilter: 'tutti', stateFilter: 'tutti', search: '' };

  // vista schede: la journey aggrega entrambi i PDV
  const journeyView = {
    customerType: 'privato',
    pdvs: ['PDV Roma', 'PDV Milano'],
    addetti: ['Anna'],
    states: ['attivato', 'ko'],
    searchHay: 'Mario Rossi',
  };
  assert.equal(matchesCjFilters(journeyView, filter), true, 'la scheda passa se uno dei suoi PDV combacia');

  // vista report: due righe item-level, una sola combacia
  const reportRows = [
    { customerType: 'privato', pdvs: ['PDV Roma'], addetti: ['Anna'], states: ['attivato'], searchHay: 'Mario Rossi' },
    { customerType: 'privato', pdvs: ['PDV Milano'], addetti: ['Anna'], states: ['ko'], searchHay: 'Mario Rossi' },
  ];
  const passed = reportRows.filter((r) => matchesCjFilters(r, filter));
  assert.equal(passed.length, 1, 'solo la riga del PDV filtrato passa');
  assert.deepEqual(passed[0].pdvs, ['PDV Milano']);
});

// ===========================================================================
// ANALISI GETTONI E FATTURATO CROSS-SELL (Task #192)
// Logica pura `shared/customerJourney.ts`: dal numero di piste NON-mobile
// attive in una journey ricava il gettone (tabella a scaglioni), aggrega per
// negozio/addetto e calcola il potenziale non espresso alla saturazione scelta.
// ===========================================================================

// --- gettoneForPiste: tabella a scaglioni + clamp/round ---
test('gettoneForPiste: tabella a scaglioni 0..5 con clamp e round', () => {
  assert.deepEqual(CJ_GETTONE_TABLE, [0, 20, 30, 40, 100, 120]);
  assert.equal(CJ_MAX_PISTE, 5);
  assert.equal(gettoneForPiste(0), 0);
  assert.equal(gettoneForPiste(1), 20);
  assert.equal(gettoneForPiste(2), 30);
  assert.equal(gettoneForPiste(3), 40);
  assert.equal(gettoneForPiste(4), 100);
  assert.equal(gettoneForPiste(5), 120);
  // clamp oltre il massimo e sotto zero
  assert.equal(gettoneForPiste(9), 120);
  assert.equal(gettoneForPiste(-3), 0);
  // round dei decimali
  assert.equal(gettoneForPiste(2.4), 30);
  assert.equal(gettoneForPiste(2.6), 40);
  // valore non finito => 0
  assert.equal(gettoneForPiste(NaN), 0);
});

// --- buildGettoneJourneys: piste = driver NON-mobile distinti attivi ---
test('buildGettoneJourneys: conta driver non-mobile distinti attivi', () => {
  const rows = [
    // journey con mobile (non conta) + fisso attivo + energia attivo => 2 piste
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', pdv: 'Roma', addetto: 'Anna', openedAt: '2026-07-05T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', pdv: 'Roma', addetto: 'Anna', openedAt: '2026-07-05T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'energia', state: 'pagato', pdv: 'Roma', addetto: 'Anna', openedAt: '2026-07-05T00:00:00.000Z' }),
    // energia duplicata (gas+luce) => conta una sola volta
    row({ journeyId: 'j1', driver: 'energia', state: 'inserito', pdv: 'Roma', addetto: 'Anna', openedAt: '2026-07-05T00:00:00.000Z' }),
  ];
  const js = buildGettoneJourneys(rows);
  assert.equal(js.length, 1);
  assert.equal(js[0].pisteAttive, 2, 'fisso + energia (energia non duplica)');
  assert.equal(js[0].fatturato, 30, '2 piste => 30€');
  assert.equal(js[0].potenzialePieno, 90, '120 - 30');
  assert.equal(js[0].pdv, 'Roma');
  assert.equal(js[0].addetto, 'Anna');
  assert.equal(js[0].openedAt, '2026-07-05T00:00:00.000Z');
});

// --- buildGettoneJourneys: stati KO non contano come pista attiva ---
test('buildGettoneJourneys: piste in stato non-attivo non contano', () => {
  const rows = [
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'ko' }),
    row({ journeyId: 'j1', driver: 'energia', state: 'annullato' }),
    row({ journeyId: 'j1', driver: 'telefono', state: 'stornato' }),
  ];
  const js = buildGettoneJourneys(rows);
  assert.equal(js[0].pisteAttive, 0, 'tutte le piste cross-sell sono KO/annullate/stornate');
  assert.equal(js[0].fatturato, 0);
  assert.equal(js[0].potenzialePieno, 120, 'journey solo-mobile: pieno potenziale residuo');
});

// --- buildGettoneJourneys: attribuzione pdv/addetto dalla SIM mobile ---
test('buildGettoneJourneys: pdv/addetto dalla mobile, fallback su qualunque item', () => {
  // mobile con pdv/addetto valorizzati: prevalgono
  const withMobile = buildGettoneJourneys([
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', pdv: 'Milano', addetto: 'Bruno' }),
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', pdv: 'Roma', addetto: 'Anna' }),
  ]);
  assert.equal(withMobile[0].pdv, 'Roma', 'pdv della mobile');
  assert.equal(withMobile[0].addetto, 'Anna', 'addetto della mobile');

  // mobile attiva senza pdv/addetto: fallback su qualunque item valorizzato
  const noMobilePdv = buildGettoneJourneys([
    row({ journeyId: 'j2', driver: 'mobile', state: 'attivato', pdv: '', addetto: '' }),
    row({ journeyId: 'j2', driver: 'fisso', state: 'attivato', pdv: 'Napoli', addetto: 'Carla' }),
  ]);
  assert.equal(noMobilePdv[0].pdv, 'Napoli');
  assert.equal(noMobilePdv[0].addetto, 'Carla');
});

// --- buildGettoneJourneys: attribuzione dalla SIM trigger, non da una SIM successiva ---
test('buildGettoneJourneys: usa negozio e addetto della SIM trigger, indipendentemente dall ordine', () => {
  const a = row({
    journeyId: 'j1', driver: 'mobile', state: 'attivato',
    pdv: 'Roma', addetto: 'Bob', cjTriggerMobile: true,
    bisuiteSaleId: 'sale-opening', bisuiteId: 100,
  });
  const b = row({
    journeyId: 'j1', driver: 'mobile', state: 'attivato',
    pdv: 'Milano', addetto: 'Anna', cjTriggerMobile: false,
    bisuiteSaleId: 'sale-later', bisuiteId: 200,
    eventDate: '2026-08-05T00:00:00.000Z',
  });
  const r1 = buildGettoneJourneys([a, b])[0];
  const r2 = buildGettoneJourneys([b, a])[0];
  assert.equal(r1.pdv, 'Roma');
  assert.equal(r1.addetto, 'Bob');
  assert.deepEqual({ pdv: r1.pdv, addetto: r1.addetto }, { pdv: r2.pdv, addetto: r2.addetto });
});

test('riepilogo per negozio: trigger, SIM extra e premio seguono la vendita d origine, non la destinazione manuale', () => {
  const t0 = '2026-07-15T00:00:00.000Z';
  const initialMobile = row({
    journeyId: 'j-store-split', openedAt: t0, triggerBisuiteId: 100,
    driver: 'mobile', state: 'attivato', cjTriggerMobile: true,
    bisuiteId: 100, bisuiteSaleId: 'sale-opening', eventDate: t0,
    iccid: '89000000000000000001', pdv: 'Destinazione iniziale',
    pdvOrigine: 'Negozio apertura', pdvDestinazione: 'Destinazione iniziale',
  });
  const initialPhone = row({
    journeyId: 'j-store-split', openedAt: t0, triggerBisuiteId: 100,
    driver: 'telefono', state: 'attivato', economicState: 'pagato',
    bisuiteId: 100, bisuiteSaleId: 'sale-opening', eventDate: t0,
    iccid: '89000000000000000001', pdv: 'Destinazione iniziale',
    pdvOrigine: 'Negozio apertura', pdvDestinazione: 'Destinazione iniziale',
  });
  const extraMobile = row({
    journeyId: 'j-store-split', openedAt: t0, triggerBisuiteId: 100,
    driver: 'mobile', state: 'attivato', cjTriggerMobile: false,
    bisuiteId: 200, bisuiteSaleId: 'sale-extra', eventDate: '2026-08-12T00:00:00.000Z',
    iccid: '89000000000000000002', pdv: 'Destinazione extra',
    pdvOrigine: 'Negozio extra', pdvDestinazione: 'Destinazione extra',
  });
  const extraPhone = row({
    journeyId: 'j-store-split', openedAt: t0, triggerBisuiteId: 100,
    driver: 'telefono', state: 'attivato', economicState: 'pagato',
    bisuiteId: 200, bisuiteSaleId: 'sale-extra', eventDate: '2026-08-12T00:00:00.000Z',
    iccid: '89000000000000000002', pdv: 'Destinazione extra',
    pdvOrigine: 'Negozio extra', pdvDestinazione: 'Destinazione extra',
  });
  const journey = buildGettoneJourneys([initialMobile, initialPhone, extraMobile, extraPhone]);
  assert.equal(journey.length, 1, 'resta una journey per cliente');
  assert.equal(journey[0].pdv, 'Negozio apertura', 'il negozio della SIM trigger resta quello di apertura');
  assert.equal(journey[0].simAttive, 2);
  assert.equal(journey[0].extraCoppie, 1, 'l eleggibilità/deduplicazione della coppia resta invariata');

  const groups = aggregateGettoneByPdv(journey, 100);
  const opening = groups.find(g => g.key === 'Negozio apertura');
  const extra = groups.find(g => g.key === 'Negozio extra');
  assert.ok(opening);
  assert.ok(extra);
  assert.equal(opening.simAttivate, 1);
  assert.equal(opening.gettoneBase, 20);
  assert.equal(opening.extraStimato, 0);
  assert.equal(opening.ramiSimAperti, 1);
  assert.equal(extra.simAttivate, 1);
  assert.equal(extra.gettoneBase, 0);
  assert.equal(extra.extraCoppie, 1);
  assert.equal(extra.extraStimato, 20);
  assert.equal(extra.fatturato, 20);
  assert.equal(extra.ramiSimAperti, 1);

  const totals = gettoneTotals(journey, 100);
  assert.equal(totals.clienti, 1, 'il totale globale resta deduplicato per journey');
  assert.equal(totals.simAttivate, 2);
  assert.equal(totals.extraStimato, 20);
  assert.equal(totals.fatturato, 40);
  const detail = gettoneDetailByPdv(journey).get('Negozio extra');
  assert.equal(detail.length, 1);
  assert.equal(detail[0].journeyId, 'j-store-split');
  assert.equal(detail[0].gettoneBase, 0);
  assert.equal(detail[0].extraStimato, 20);
});

test('attribuzione per destinazione usa solo la vendita e deduplica i totali globali', () => {
  const rows = [
    row({
      journeyId: 'j-split', driver: 'mobile', state: 'attivato', cjTriggerMobile: true,
      pdvOrigine: 'Origine A', pdvDestinazione: 'Manuale CJ',
      pdvDestinazioneEffettiva: 'Destinazione A', bisuiteSaleId: 'sale-a',
    }),
    row({
      journeyId: 'j-split', driver: 'energia', state: 'attivato',
      pdvOrigine: 'Origine A', pdvDestinazione: 'Manuale CJ',
      pdvDestinazioneEffettiva: 'Destinazione A', bisuiteSaleId: 'sale-a',
    }),
    row({
      journeyId: 'j-split', driver: 'mobile', state: 'attivato',
      pdvOrigine: 'Origine B', pdvDestinazione: 'Manuale CJ',
      pdvDestinazioneEffettiva: 'Destinazione B', bisuiteSaleId: 'sale-b',
      eventDate: '2026-08-12T00:00:00.000Z',
    }),
    row({
      journeyId: 'j-split', driver: 'telefono', state: 'attivato',
      pdvOrigine: 'Origine B', pdvDestinazione: 'Manuale CJ',
      pdvDestinazioneEffettiva: 'Destinazione B', bisuiteSaleId: 'sale-b',
      iccid: '89000000000000000002',
    }),
    row({
      journeyId: 'j-no-dest', driver: 'mobile', state: 'attivato', cjTriggerMobile: true,
      pdvOrigine: 'Origine C', pdvDestinazione: 'Destinazione manuale',
      pdvDestinazioneEffettiva: null,
    }),
    row({
      journeyId: 'j-no-dest', driver: 'energia', state: 'attivato',
      pdvOrigine: 'Origine C', pdvDestinazione: 'Destinazione manuale',
      pdvDestinazioneEffettiva: null,
    }),
  ];
  assert.equal(cjReportPdv(rows[0]), 'Origine A', 'origine resta il default');
  assert.equal(cjReportPdv(rows[0], 'destinazione'), 'Destinazione A');
  assert.equal(cjReportPdv(rows[4], 'destinazione'), CJ_NO_DESTINATION_FILTER_VALUE,
    'manual destination is not a fallback for missing source destination');

  const journeys = buildGettoneJourneys(rows, 'destinazione');
  const groups = aggregateGettoneByPdv(journeys, 100);
  const byKey = new Map(groups.map(group => [group.key, group]));
  assert.equal(byKey.get('Destinazione A').clienti, 1);
  assert.equal(byKey.get('Destinazione B').clienti, 1,
    'the multi-store journey may appear in each relevant store subtotal');
  assert.equal(byKey.get(CJ_NO_DESTINATION_FILTER_VALUE).label, 'Senza destinazione');
  assert.equal(byKey.get(CJ_NO_DESTINATION_FILTER_VALUE).clienti, 1);
  const totals = gettoneTotals(journeys, 100);
  assert.equal(totals.clienti, 2, 'global client totals count each journey once');
  assert.equal(totals.simAttivate, 3);
});

// --- buildGettoneJourneys: finestra T0 — i contratti dei mesi precedenti
// all'attivazione della SIM (T0) NON contano per il gettone (Task #215). ---
test('buildGettoneJourneys: piste prima del mese di T0 non contano', () => {
  // SIM mobile (T0) a luglio 2026. Un fisso a GIUGNO (prima di T0) non deve
  // contare; energia a luglio e telefono ad agosto contano => 2 piste = 30€
  // (non 40€ come sarebbe contando anche il fisso pre-T0).
  const rows = [
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', openedAt: '2026-07-05T00:00:00.000Z', eventDate: '2026-07-05T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', openedAt: '2026-07-05T00:00:00.000Z', eventDate: '2026-06-20T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'energia', state: 'attivato', openedAt: '2026-07-05T00:00:00.000Z', eventDate: '2026-07-10T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'telefono', state: 'attivato', openedAt: '2026-07-05T00:00:00.000Z', eventDate: '2026-08-01T00:00:00.000Z' }),
  ];
  const js = buildGettoneJourneys(rows);
  assert.equal(js.length, 1);
  assert.equal(js[0].pisteAttive, 2, 'fisso di giugno escluso, energia+telefono contano');
  assert.equal(js[0].fatturato, 30, '2 piste => 30€ (non 40)');
});

// --- buildGettoneJourneys: stesso mese di T0 conta (estremo incluso) ---
test('buildGettoneJourneys: contratto nello stesso mese di T0 conta', () => {
  const rows = [
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', openedAt: '2026-07-20T00:00:00.000Z', eventDate: '2026-07-20T00:00:00.000Z' }),
    // fisso a inizio luglio, PRIMA della SIM ma stesso mese => conta (finestra
    // a granularità mese, estremo incluso).
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', openedAt: '2026-07-20T00:00:00.000Z', eventDate: '2026-07-03T00:00:00.000Z' }),
  ];
  const js = buildGettoneJourneys(rows);
  assert.equal(js[0].pisteAttive, 1, 'fisso stesso mese di T0 conta');
});

// --- buildGettoneJourneys: T0 da min(mobile) se openedAt assente ---
test('buildGettoneJourneys: senza openedAt, T0 = mese della prima mobile', () => {
  const rows = [
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', openedAt: null, eventDate: '2026-07-15T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', openedAt: null, eventDate: '2026-06-01T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'energia', state: 'attivato', openedAt: null, eventDate: '2026-08-01T00:00:00.000Z' }),
  ];
  const js = buildGettoneJourneys(rows);
  assert.equal(js[0].pisteAttive, 1, 'fisso pre-luglio escluso, solo energia conta');
});

// --- buildGettoneJourneys: eventDate assente => nessuna penalità (conta) ---
test('buildGettoneJourneys: eventDate nullo non penalizza la pista', () => {
  const rows = [
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', openedAt: '2026-07-05T00:00:00.000Z', eventDate: '2026-07-05T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', openedAt: '2026-07-05T00:00:00.000Z', eventDate: null }),
  ];
  const js = buildGettoneJourneys(rows);
  assert.equal(js[0].pisteAttive, 1, 'pista senza data conta comunque');
});

// --- filterGettoneByDate: bordi vicino alla mezzanotte (UTC) ---
test('filterGettoneByDate: confronto per data UTC sui bordi mezzanotte', () => {
  const js = buildGettoneJourneys([
    // 22:00 UTC del 31/07 (in Europe/Rome è già 01/08): la data UTC resta 31/07
    row({ journeyId: 'a', driver: 'mobile', state: 'attivato', openedAt: '2026-07-31T22:00:00.000Z' }),
    // mezzanotte UTC del 01/08: fuori dal range luglio
    row({ journeyId: 'b', driver: 'mobile', state: 'attivato', openedAt: '2026-08-01T00:00:00.000Z' }),
  ]);
  const lug = filterGettoneByDate(js, '2026-07-01', '2026-07-31');
  assert.deepEqual(lug.map((j) => j.journeyId), ['a'], 'solo la a (data UTC 2026-07-31) rientra in luglio');
});

// --- filterGettoneByDate: estremi inclusi, senza range passano tutte ---
test('filterGettoneByDate: filtra per coorte data attivazione (estremi inclusi)', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'a', driver: 'mobile', state: 'attivato', openedAt: '2026-07-01T08:00:00.000Z' }),
    row({ journeyId: 'b', driver: 'mobile', state: 'attivato', openedAt: '2026-07-15T23:30:00.000Z' }),
    row({ journeyId: 'c', driver: 'mobile', state: 'attivato', openedAt: '2026-08-02T00:00:00.000Z' }),
  ]);
  // range luglio
  const lug = filterGettoneByDate(js, '2026-07-01', '2026-07-31');
  assert.deepEqual(lug.map((j) => j.journeyId).sort(), ['a', 'b']);
  // solo "from"
  const dal15 = filterGettoneByDate(js, '2026-07-15', null);
  assert.deepEqual(dal15.map((j) => j.journeyId).sort(), ['b', 'c']);
  // solo "to"
  const fino1 = filterGettoneByDate(js, null, '2026-07-01');
  assert.deepEqual(fino1.map((j) => j.journeyId), ['a']);
  // nessun range => tutte
  assert.equal(filterGettoneByDate(js, '', '').length, 3);
});

// --- filterGettoneByDate: journey senza openedAt solo senza range ---
test('filterGettoneByDate: journey senza openedAt passa solo senza limiti', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'x', driver: 'mobile', state: 'attivato', openedAt: null }),
  ]);
  assert.equal(filterGettoneByDate(js, null, null).length, 1, 'senza range: passa');
  assert.equal(filterGettoneByDate(js, '2026-07-01', null).length, 0, 'con range: esclusa');
});

// --- buildGettoneJourneys: insertedAt = SIM mobile attiva più vecchia ---
test('buildGettoneJourneys: insertedAt è la SIM mobile attiva più vecchia', () => {
  const js = buildGettoneJourneys([
    // due SIM mobile attive con inserimento diverso => tiene la più vecchia
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', insertedAt: '2026-07-20T00:00:00.000Z' }),
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', insertedAt: '2026-07-05T00:00:00.000Z' }),
    // SIM ko: non concorre a insertedAt anche se più vecchia
    row({ journeyId: 'j1', driver: 'mobile', state: 'ko', insertedAt: '2026-06-01T00:00:00.000Z' }),
  ]);
  assert.equal(js[0].insertedAt, '2026-07-05T00:00:00.000Z');
});

test('buildGettoneJourneys: insertedAt null se nessuna SIM porta la data', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato' }),
  ]);
  assert.equal(js[0].insertedAt, null);
});

// --- filterGettoneByInsertDate: coorte per data INSERIMENTO (estremi inclusi) ---
test('filterGettoneByInsertDate: filtra per data inserimento (estremi inclusi)', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'a', driver: 'mobile', state: 'attivato', insertedAt: '2026-07-01T08:00:00.000Z' }),
    row({ journeyId: 'b', driver: 'mobile', state: 'attivato', insertedAt: '2026-07-15T23:30:00.000Z' }),
    row({ journeyId: 'c', driver: 'mobile', state: 'attivato', insertedAt: '2026-08-02T00:00:00.000Z' }),
  ]);
  const lug = filterGettoneByInsertDate(js, '2026-07-01', '2026-07-31');
  assert.deepEqual(lug.map((j) => j.journeyId).sort(), ['a', 'b']);
  const dal15 = filterGettoneByInsertDate(js, '2026-07-15', null);
  assert.deepEqual(dal15.map((j) => j.journeyId).sort(), ['b', 'c']);
  const fino1 = filterGettoneByInsertDate(js, null, '2026-07-01');
  assert.deepEqual(fino1.map((j) => j.journeyId), ['a']);
  assert.equal(filterGettoneByInsertDate(js, '', '').length, 3);
});

test('filterGettoneByInsertDate: journey senza insertedAt passa solo senza limiti', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'x', driver: 'mobile', state: 'attivato' }),
  ]);
  assert.equal(js[0].insertedAt, null);
  assert.equal(filterGettoneByInsertDate(js, null, null).length, 1, 'senza range: passa');
  assert.equal(filterGettoneByInsertDate(js, '2026-07-01', null).length, 0, 'con range: esclusa');
});

// --- aggregateGettone: somma fatturato + potenziale alla saturazione ---
test('aggregateGettone: per negozio, fatturato e potenziale a saturazione', () => {
  const js = buildGettoneJourneys([
    // Roma: journey con 1 pista attiva => 20€, potenziale pieno 100
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', pdv: 'Roma' }),
    // Roma: journey solo-mobile => 0€, potenziale pieno 120
    row({ journeyId: 'j2', driver: 'mobile', state: 'attivato', pdv: 'Roma' }),
    // Milano: journey con 3 piste => 40€, potenziale pieno 80
    row({ journeyId: 'j3', driver: 'mobile', state: 'attivato', pdv: 'Milano' }),
    row({ journeyId: 'j3', driver: 'fisso', state: 'attivato', pdv: 'Milano' }),
    row({ journeyId: 'j3', driver: 'energia', state: 'attivato', pdv: 'Milano' }),
    row({ journeyId: 'j3', driver: 'telefono', state: 'attivato', pdv: 'Milano' }),
  ]);
  const byPdvG = (j) => ({ key: j.pdv || '—', label: j.pdv || 'Senza negozio' });
  const g = aggregateGettone(js, byPdvG, 100);
  // ordinato per fatturato↓: Milano (40) prima di Roma (20)
  assert.deepEqual(g.map((x) => x.label), ['Milano', 'Roma']);
  const milano = g.find((x) => x.label === 'Milano');
  assert.equal(milano.clienti, 1);
  assert.equal(milano.simAttivate, 1);
  assert.equal(milano.conProdotti, 1);
  assert.equal(milano.fatturato, 40);
  assert.equal(milano.potenziale, 80, 'saturazione 100% => pieno residuo');
  const roma = g.find((x) => x.label === 'Roma');
  assert.equal(roma.clienti, 2, 'due journey nello stesso PDV');
  assert.equal(roma.simAttivate, 2, 'due SIM attive nello stesso PDV');
  assert.equal(roma.conProdotti, 1, 'solo una journey ha piste cross-sell');
  assert.equal(roma.fatturato, 20);
  assert.equal(roma.potenziale, 220, '(100 + 120) * 100%');
});

// --- aggregateGettone: la saturazione scala solo il potenziale ---
test('aggregateGettone: saturazione scala il potenziale, non il fatturato', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', addetto: 'Anna' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', addetto: 'Anna' }),
  ]);
  const byAddettoG = (j) => ({ key: j.addetto || '—', label: j.addetto || 'Senza addetto' });
  const g50 = aggregateGettone(js, byAddettoG, 50);
  assert.equal(g50[0].fatturato, 20, 'fatturato invariato dalla saturazione');
  assert.equal(g50[0].potenziale, 50, '100 * 50%');
  // clamp della saturazione fuori range
  const gOver = aggregateGettone(js, byAddettoG, 999);
  assert.equal(gOver[0].potenziale, 100, 'saturazione clampata a 100%');
});

// ===========================================================================
// SIMULATORE SCENARI GETTONE (Task #229)
// `gettoneIncremento` + il parametro `addProducts` di aggregateGettone /
// gettoneTotals: simulano "il X% dei clienti attiva +N prodotti". Il default
// `addProducts = CJ_MAX_PISTE` deve riprodurre il comportamento storico
// (potenziale pieno residuo fino alla saturazione completa).
// ===========================================================================

// --- gettoneIncremento: incremento di gettone per +N piste con cap/clamp ---
test('gettoneIncremento: +N piste con cap a CJ_MAX_PISTE e mai negativo', () => {
  // 1 pista attiva (20€). +1 => 2 piste = 30€ => incremento 10.
  assert.equal(gettoneIncremento(1, 20, 1), 10);
  // 1 pista, +2 => 3 piste = 40€ => incremento 20.
  assert.equal(gettoneIncremento(1, 20, 2), 20);
  // 1 pista, +5 (cap a 5) => 5 piste = 120€ => incremento 100 (= potenziale pieno).
  assert.equal(gettoneIncremento(1, 20, 5), 100);
  // 3 piste (40€), +5 cap a 5 => 120€ => incremento 80.
  assert.equal(gettoneIncremento(3, 40, 5), 80);
  // journey già a saturazione: nessun incremento possibile.
  assert.equal(gettoneIncremento(5, 120, 3), 0);
  // addProducts 0 => nessun incremento.
  assert.equal(gettoneIncremento(2, 30, 0), 0);
  // addProducts non finito => default CJ_MAX_PISTE (saturazione completa).
  assert.equal(gettoneIncremento(1, 20, NaN), 100);
  // addProducts oltre il massimo => clamp a CJ_MAX_PISTE.
  assert.equal(gettoneIncremento(0, 0, 99), 120);
});

// --- aggregateGettone: scenario "+N prodotti" scala il potenziale ---
test('aggregateGettone: scenario +N prodotti per il X% dei clienti', () => {
  const js = buildGettoneJourneys([
    // Anna: 1 pista attiva => 20€ maturato.
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', addetto: 'Anna' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', addetto: 'Anna' }),
  ]);
  const byAddettoG = (j) => ({ key: j.addetto || '—', label: j.addetto || 'Senza addetto' });
  // 100% dei clienti con +1: incremento pieno = 10 (1->2 piste).
  assert.equal(aggregateGettone(js, byAddettoG, 100, 1)[0].potenziale, 10);
  // 50% dei clienti con +1 => 10 * 50% = 5.
  assert.equal(aggregateGettone(js, byAddettoG, 50, 1)[0].potenziale, 5);
  // 100% con +5 => potenziale pieno residuo (100), come lo storico default.
  assert.equal(aggregateGettone(js, byAddettoG, 100, 5)[0].potenziale, 100);
  // default (addProducts omesso) == +5: backward-compat.
  assert.equal(
    aggregateGettone(js, byAddettoG, 100)[0].potenziale,
    aggregateGettone(js, byAddettoG, 100, 5)[0].potenziale,
    'default addProducts = saturazione completa',
  );
  // 0% dei clienti => nessun potenziale anche con +5.
  assert.equal(aggregateGettone(js, byAddettoG, 0, 5)[0].potenziale, 0);
});

// --- aggregateGettone: +N clampa a saturazione per chi è già avanti ---
test('aggregateGettone: +N somma per gruppo con cap a saturazione per cliente', () => {
  const js = buildGettoneJourneys([
    // Roma j1: 1 pista (20€). +2 => 3 piste = 40€ => +20.
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato', pdv: 'Roma' }),
    // Roma j2: 4 piste (100€). +2 cap a 5 => 120€ => +20.
    row({ journeyId: 'j2', driver: 'mobile', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j2', driver: 'fisso', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j2', driver: 'energia', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j2', driver: 'telefono', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j2', driver: 'assicurazione', state: 'attivato', pdv: 'Roma' }),
  ]);
  const byPdvG = (j) => ({ key: j.pdv || '—', label: j.pdv || 'Senza negozio' });
  // incremento totale Roma con +2 al 100% = 20 (j1) + 20 (j2 cap) = 40.
  assert.equal(aggregateGettone(js, byPdvG, 100, 2)[0].potenziale, 40);
  // fatturato maturato invariato dallo scenario.
  assert.equal(aggregateGettone(js, byPdvG, 100, 2)[0].fatturato, 120, '20 (j1) + 100 (j2)');
});

// --- gettoneTotals: scenario +N + cohort vuota ---
test('gettoneTotals: scenario +N prodotti e input vuoto', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato' }),
    row({ journeyId: 'j2', driver: 'mobile', state: 'attivato' }),
  ]);
  // j1: 1 pista (20€) +1 => +10. j2: 0 piste (0€) +1 => 20€ => +20. Tot 30.
  assert.equal(gettoneTotals(js, 100, 1).potenziale, 30);
  // 50% => 15.
  assert.equal(gettoneTotals(js, 50, 1).potenziale, 15);
  // default == +5: backward-compat (220 come i test storici).
  assert.equal(gettoneTotals(js, 100).potenziale, 220);
  assert.equal(gettoneTotals(js, 100, 5).potenziale, 220);
  // cohort vuota => potenziale 0 a prescindere dallo scenario.
  assert.equal(gettoneTotals([], 100, 3).potenziale, 0);
});

// --- gettoneTotals: totali con saturazione ---
test('gettoneTotals: totali sim/clienti/conProdotti/fatturato/potenziale', () => {
  const js = buildGettoneJourneys([
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato' }),
    row({ journeyId: 'j2', driver: 'mobile', state: 'attivato' }),
  ]);
  const t = gettoneTotals(js, 100);
  assert.equal(t.clienti, 2);
  assert.equal(t.simAttivate, 2);
  assert.equal(t.conProdotti, 1);
  assert.equal(t.fatturato, 20, 'j1=20 + j2=0');
  assert.equal(t.pisteAttive, 1);
  assert.equal(t.potenziale, 220, '(100 + 120) * 100%');
  // saturazione 25%
  const t25 = gettoneTotals(js, 25);
  assert.equal(t25.potenziale, 55, '220 * 25%');
});

// --- cohort: solo clienti con SIM mobile attiva ---
test('buildGettoneJourneys: cohort esclude mobile non attivo o assente', () => {
  const js = buildGettoneJourneys([
    // a: mobile attivo => IN cohort
    row({ journeyId: 'a', driver: 'mobile', state: 'attivato' }),
    // b: mobile KO + fisso attivo => mobile non attivo => FUORI cohort
    row({ journeyId: 'b', driver: 'mobile', state: 'ko' }),
    row({ journeyId: 'b', driver: 'fisso', state: 'attivato' }),
    // c: solo fisso, nessun mobile => FUORI cohort
    row({ journeyId: 'c', driver: 'fisso', state: 'attivato' }),
  ]);
  assert.deepEqual(js.map((j) => j.journeyId), ['a'], 'solo la journey con SIM mobile attiva');
});

// --- SIM volume vs clienti distinti ---
test('buildGettoneJourneys/totals: SIM attive (volume) vs clienti distinti', () => {
  const js = buildGettoneJourneys([
    // un cliente con 2 SIM mobile attive + 1 mobile KO (non conta) + 1 pista
    row({ journeyId: 'j1', driver: 'mobile', state: 'attivato' }),
    row({ journeyId: 'j1', driver: 'mobile', state: 'pagato' }),
    row({ journeyId: 'j1', driver: 'mobile', state: 'ko' }),
    row({ journeyId: 'j1', driver: 'fisso', state: 'attivato' }),
  ]);
  assert.equal(js.length, 1, 'un solo cliente');
  assert.equal(js[0].simAttive, 2, 'due SIM mobile attive (la KO non conta)');
  const t = gettoneTotals(js, 100);
  assert.equal(t.clienti, 1, 'un cliente distinto');
  assert.equal(t.simAttivate, 2, 'due SIM attivate (volume)');
  assert.equal(t.conProdotti, 1);
});

// --- crossSellPercentuali: math + edge case cohort vuota ---
test('crossSellPercentuali: percentuali con/senza prodotti e cohort vuota', () => {
  assert.deepEqual(crossSellPercentuali(0, 0), { conPct: 0, senzaPct: 0 }, 'cohort vuota => 0/0');
  assert.deepEqual(crossSellPercentuali(4, 1), { conPct: 25, senzaPct: 75 });
  const full = crossSellPercentuali(4, 4);
  assert.equal(full.conPct, 100);
  assert.equal(full.senzaPct, 0);
  // le due percentuali sommano sempre a 100 con cohort non vuota
  const p = crossSellPercentuali(3, 2);
  assert.ok(Math.abs(p.conPct + p.senzaPct - 100) < 1e-9, 'con + senza = 100');
  // clamp se conProdotti > clienti (input incoerente)
  assert.deepEqual(crossSellPercentuali(2, 5), { conPct: 100, senzaPct: 0 });
});

// --- aggregateGettone / gettoneTotals: input vuoto ---
test('analisi gettoni: input vuoto => zero', () => {
  assert.deepEqual(aggregateGettone([], (j) => ({ key: j.pdv, label: j.pdv }), 100), []);
  const t = gettoneTotals([], 100);
  assert.equal(Object.values(t).every(value => value === 0), true);
});

// --- simSaturationPct: percentuale di saturazione cross-sell per SIM ---
test('simSaturationPct: piste/CJ_MAX_PISTE con clamp', () => {
  assert.equal(simSaturationPct(0), 0, 'nessuna pista => 0%');
  assert.equal(simSaturationPct(CJ_MAX_PISTE), 100, 'tutte le piste => 100%');
  assert.equal(simSaturationPct(CJ_MAX_PISTE / 2), 50, 'metà piste => 50%');
  assert.equal(simSaturationPct(-3), 0, 'clamp negativo => 0%');
  assert.equal(simSaturationPct(999), 100, 'clamp oltre il massimo => 100%');
});

// --- gettoneDetailByKey: dettaglio clienti/SIM per gruppo (click sul PDV) ---
test('gettoneDetailByKey: raggruppa per PDV con saturazione per cliente, ordinata', () => {
  const js = buildGettoneJourneys([
    // Roma j1: 1 pista attiva => 20% saturazione (1/5)
    row({ journeyId: 'j1', cliente: 'Anna', driver: 'mobile', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j1', cliente: 'Anna', driver: 'fisso', state: 'attivato', pdv: 'Roma' }),
    // Roma j2: 0 piste => 0% saturazione, ma 2 SIM attive
    row({ journeyId: 'j2', cliente: 'Bea', driver: 'mobile', state: 'attivato', pdv: 'Roma' }),
    row({ journeyId: 'j2', cliente: 'Bea', driver: 'mobile', state: 'pagato', pdv: 'Roma' }),
    // Milano j3: 3 piste => 60%
    row({ journeyId: 'j3', cliente: 'Carlo', driver: 'mobile', state: 'attivato', pdv: 'Milano' }),
    row({ journeyId: 'j3', cliente: 'Carlo', driver: 'fisso', state: 'attivato', pdv: 'Milano' }),
    row({ journeyId: 'j3', cliente: 'Carlo', driver: 'energia', state: 'attivato', pdv: 'Milano' }),
    row({ journeyId: 'j3', cliente: 'Carlo', driver: 'telefono', state: 'attivato', pdv: 'Milano' }),
  ]);
  const byPdv = (j) => j.pdv || '—';
  const detail = gettoneDetailByKey(js, byPdv);
  // Roma: due clienti, ordinati per saturazione↓ (Anna 20% prima di Bea 0%)
  const roma = detail.get('Roma');
  assert.equal(roma.length, 2, 'due clienti su Roma');
  assert.deepEqual(roma.map((r) => r.cliente), ['Anna', 'Bea'], 'ordine per saturazione↓');
  assert.equal(roma[0].saturazionePct, 20, 'Anna 1/5 => 20%');
  assert.equal(roma[0].pisteAttive, 1);
  assert.equal(roma[0].fatturato, 20);
  assert.equal(roma[1].saturazionePct, 0, 'Bea senza piste => 0%');
  assert.equal(roma[1].simAttive, 2, 'Bea ha 2 SIM attive');
  // Milano: un cliente con 3 piste => 60%
  const milano = detail.get('Milano');
  assert.equal(milano.length, 1);
  assert.equal(milano[0].saturazionePct, 60, 'Carlo 3/5 => 60%');
  // input vuoto => mappa vuota
  assert.equal(gettoneDetailByKey([], byPdv).size, 0);
});

// ===========================================================================
// classifyDriverPhase / summarizeDriversWithPhase: fase di attivazione di un
// driver per le pastiglie colorate delle schede clienti. periodo (verde) =
// attivato nel periodo della journey da me; altrui (viola) = attivato da un
// altro addetto (solo operatore); precedente (giallo) = mese anteriore a T0.
// Precedenza per singolo driver: periodo > altrui > precedente.
// ===========================================================================
const t0 = monthOfIso('2026-07-01'); // T0 = luglio 2026

test('classifyDriverPhase: null se nessun item attivo', () => {
  assert.equal(
    classifyDriverPhase([{ state: 'ko', eventDate: '2026-07-10', addetto: 'Anna' }], { t0Month: t0, myAddetti: null }),
    null,
  );
  assert.equal(classifyDriverPhase([], { t0Month: t0, myAddetti: null }), null);
});

test('classifyDriverPhase: admin (myAddetti null) => periodo se nel periodo, precedente se prima', () => {
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: '2026-07-15', addetto: 'Chiunque' }], { t0Month: t0, myAddetti: null }),
    'periodo',
  );
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: '2026-05-10', addetto: 'Chiunque' }], { t0Month: t0, myAddetti: null }),
    'precedente',
  );
});

test('classifyDriverPhase: operatore => altrui se addetto non è fra i miei', () => {
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: '2026-07-15', addetto: 'Bruno' }], { t0Month: t0, myAddetti: ['anna'] }),
    'altrui',
  );
  // stesso addetto (case/trim-insensitive) nel periodo => periodo
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: '2026-07-15', addetto: '  ANNA ' }], { t0Month: t0, myAddetti: ['anna'] }),
    'periodo',
  );
});

test('classifyDriverPhase: precedenza periodo > altrui > precedente', () => {
  // io nel periodo + altro utente => vince periodo
  assert.equal(
    classifyDriverPhase([
      { state: 'attivato', eventDate: '2026-07-15', addetto: 'Anna' },
      { state: 'attivato', eventDate: '2026-07-20', addetto: 'Bruno' },
    ], { t0Month: t0, myAddetti: ['anna'] }),
    'periodo',
  );
  // altro utente + mio precedente => vince altrui
  assert.equal(
    classifyDriverPhase([
      { state: 'attivato', eventDate: '2026-07-20', addetto: 'Bruno' },
      { state: 'attivato', eventDate: '2026-05-01', addetto: 'Anna' },
    ], { t0Month: t0, myAddetti: ['anna'] }),
    'altrui',
  );
});

test('classifyDriverPhase: date/T0 mancanti => non penalizza (periodo)', () => {
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: null, addetto: 'Anna' }], { t0Month: t0, myAddetti: null }),
    'periodo',
  );
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: '2026-05-01', addetto: 'Anna' }], { t0Month: null, myAddetti: null }),
    'periodo',
  );
});

test('summarizeDriversWithPhase: activated + phase per driver, null se assente', () => {
  const items = [
    { driver: 'mobile', state: 'attivato', eventDate: '2026-07-01', addetto: 'Anna' },
    { driver: 'fisso', state: 'attivato', eventDate: '2026-05-01', addetto: 'Anna' }, // precedente
    { driver: 'energia', state: 'ko', eventDate: '2026-07-10', addetto: 'Anna' }, // non attivo
  ];
  const out = summarizeDriversWithPhase(items, { t0Month: t0, myAddetti: null });
  const byDriver = Object.fromEntries(out.map((d) => [d.driver, d]));
  assert.equal(byDriver.mobile.activated, true);
  assert.equal(byDriver.mobile.phase, 'periodo');
  assert.equal(byDriver.fisso.activated, false, 'historical contracts stay visible but do not activate drivers');
  assert.equal(byDriver.fisso.phase, null);
  assert.equal(byDriver.energia.activated, false);
  assert.equal(byDriver.energia.phase, null, 'driver non attivato => phase null');
});

test('classifyDriverPhase: operatore + addetto vuoto/mancante => altrui', () => {
  // Per un operatore, un item senza addetto non è "mio" => conta come altrui.
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: '2026-07-15', addetto: '' }], { t0Month: t0, myAddetti: ['anna'] }),
    'altrui',
  );
  assert.equal(
    classifyDriverPhase([{ state: 'attivato', eventDate: '2026-07-15', addetto: null }], { t0Month: t0, myAddetti: ['anna'] }),
    'altrui',
  );
});

// --- Fatturato stimato vs maturato: il maturato conta SOLO le piste con esito
// economico DRMS "pagato" (in finestra), lo stimato tutte le piste attive. ---
test('buildGettoneJourneys: fatturatoMaturato conta solo le piste con economicState pagato', () => {
  const T0 = '2026-07-05T00:00:00.000Z';
  const rows = [
    row({ journeyId: 'j1', driver: 'mobile', state: 'inserito', economicState: 'pagato', openedAt: T0, eventDate: T0 }),
    // fisso pagato => matura
    row({ journeyId: 'j1', driver: 'fisso', state: 'inserito', economicState: 'pagato', openedAt: T0, eventDate: '2026-07-10T00:00:00.000Z' }),
    // energia senza esito => stimata ma non maturata
    row({ journeyId: 'j1', driver: 'energia', state: 'inserito', economicState: null, openedAt: T0, eventDate: '2026-07-11T00:00:00.000Z' }),
    // assicurazioni pagata ma PRIMA di T0 => fuori finestra: né stimata né maturata
    row({ journeyId: 'j1', driver: 'assicurazioni', state: 'inserito', economicState: 'pagato', openedAt: T0, eventDate: '2026-06-20T00:00:00.000Z' }),
    // telefono stornato => inattivo, non conta da nessuna parte
    row({ journeyId: 'j1', driver: 'telefono', state: 'inserito', economicState: 'stornato', openedAt: T0, eventDate: '2026-07-12T00:00:00.000Z' }),
  ];
  const js = buildGettoneJourneys(rows);
  assert.equal(js.length, 1);
  assert.equal(js[0].pisteAttive, 2, 'fisso + energia');
  assert.equal(js[0].fatturato, 30, 'stimato: 2 piste => 30€');
  assert.equal(js[0].pisteConfermate, 1, 'solo il fisso è pagato');
  assert.equal(js[0].fatturatoMaturato, 20, 'maturato: 1 pista => 20€');

  const tot = gettoneTotals(js, 100);
  assert.equal(tot.fatturato, 30);
  assert.equal(tot.fatturatoMaturato, 20);
  const [g] = aggregateGettone(js, (j) => ({ key: 'k', label: 'K' }), 100);
  assert.equal(g.fatturato, 30);
  assert.equal(g.fatturatoMaturato, 20);
});

test('buildGettoneJourneys: senza alcun esito DRMS il maturato è 0 e lo stimato invariato', () => {
  const T0 = '2026-07-05T00:00:00.000Z';
  const rows = [
    row({ journeyId: 'j2', driver: 'mobile', state: 'inserito', openedAt: T0, eventDate: T0 }),
    row({ journeyId: 'j2', driver: 'fisso', state: 'inserito', openedAt: T0, eventDate: '2026-07-10T00:00:00.000Z' }),
  ];
  const [j] = buildGettoneJourneys(rows);
  assert.equal(j.fatturato, 20);
  assert.equal(j.fatturatoMaturato, 0);
  assert.equal(j.potenzialePieno, 100, 'il potenziale resta calcolato sullo stimato');
});

test('buildGettoneJourneys: smartphone senza esito = liquidato presunto, conta nel maturato; con esito reale vince quello', () => {
  const T0 = '2026-07-05T00:00:00.000Z';
  const rows = [
    row({ journeyId: 'j3', driver: 'mobile', state: 'inserito', openedAt: T0, eventDate: T0 }),
    // telefono senza esito (nessun processo DRMS) => presunto pagato
    row({ journeyId: 'j3', driver: 'telefono', state: 'inserito', economicState: null, openedAt: T0, eventDate: '2026-07-10T00:00:00.000Z' }),
    // fisso senza esito => stimato ma NON maturato (il presunto vale solo per smartphone)
    row({ journeyId: 'j3', driver: 'fisso', state: 'inserito', economicState: null, openedAt: T0, eventDate: '2026-07-11T00:00:00.000Z' }),
  ];
  const [j] = buildGettoneJourneys(rows);
  assert.equal(j.pisteAttive, 2);
  assert.equal(j.pisteConfermate, 1, 'solo lo smartphone presunto');
  assert.equal(j.fatturatoMaturato, 20);
  assert.equal(isCjEconomicPresumedPaid({ driver: 'telefono', economicState: null }), true);
  assert.equal(isCjEconomicPresumedPaid({ driver: 'telefono', economicState: 'annullato' }), false);
  assert.equal(isCjEconomicPresumedPaid({ driver: 'fisso', economicState: null }), false);
  assert.equal(economicStateDisplayLabel({ driver: 'telefono', economicState: null }), CJ_PRESUMED_PAID_LABEL);
  assert.equal(economicStateDisplayLabel({ driver: 'telefono', economicState: 'pagato' }), 'Pagato');
  // stato manuale "annullato" sullo smartphone: inattivo, sparisce da stimato e maturato
  const rows2 = rows.map((r) => (r.driver === 'telefono' ? { ...r, economicState: 'annullato' } : r));
  const [j2] = buildGettoneJourneys(rows2);
  assert.equal(j2.pisteAttive, 1);
  assert.equal(j2.pisteConfermate, 0);
});

// matchesCjDriverFilter — filtro "con/senza" per driver acquistati (schede).
test('matchesCjDriverFilter: default (tutto any) lascia passare ogni scheda', () => {
  assert.equal(matchesCjDriverFilter(['mobile', 'fisso'], {}), true);
  assert.equal(matchesCjDriverFilter([], { fisso: 'any', energia: 'any' }), true);
  assert.equal(isCjDriverFilterActive({ fisso: 'any' }), false);
  assert.equal(isCjDriverFilterActive({ fisso: 'con' }), true);
});

test('matchesCjDriverFilter: "con" richiede il driver, "senza" lo esclude, condizioni in AND', () => {
  const conFisso = ['mobile', 'fisso'];
  const conFissoEnergia = ['mobile', 'fisso', 'energia'];
  const soloMobile = ['mobile'];
  assert.equal(matchesCjDriverFilter(conFisso, { fisso: 'con' }), true);
  assert.equal(matchesCjDriverFilter(soloMobile, { fisso: 'con' }), false);
  assert.equal(matchesCjDriverFilter(conFisso, { energia: 'senza' }), true);
  assert.equal(matchesCjDriverFilter(conFissoEnergia, { energia: 'senza' }), false);
  // con fisso + senza energia: clienti con fisso a cui manca l'energia.
  assert.equal(matchesCjDriverFilter(conFisso, { fisso: 'con', energia: 'senza' }), true);
  assert.equal(matchesCjDriverFilter(conFissoEnergia, { fisso: 'con', energia: 'senza' }), false);
  assert.equal(matchesCjDriverFilter(soloMobile, { fisso: 'con', energia: 'senza' }), false);
  // il mobile non è una pista: un vincolo su "mobile" viene ignorato.
  assert.equal(matchesCjDriverFilter(soloMobile, { mobile: 'senza' }), true);
});

test('nextCjDriverFilterMode: cicla any → con → senza → any', () => {
  assert.equal(nextCjDriverFilterMode(undefined), 'con');
  assert.equal(nextCjDriverFilterMode('any'), 'con');
  assert.equal(nextCjDriverFilterMode('con'), 'senza');
  assert.equal(nextCjDriverFilterMode('senza'), 'any');
});

// ===========================================================================
// SATURAZIONE POTENZIALE, ORDINAMENTO MULTI-COLONNA E QUADRANTI (Task #703)
// ===========================================================================
test('aggregateGettone, aggregateGettoneByPdv e gettoneTotals calcolano potenzialeBaseTotale e saturazionePotenzialePct', () => {
  const T0 = '2026-07-05T00:00:00.000Z';
  const rows = [
    // Anna / PDV A: 1 cliente con 2 piste => gettoneBase 30€, potenzialeBaseTotale 120€ => 25%
    row({ journeyId: 'j1', addetto: 'Anna', pdv: 'PDV A', pdvOrigine: 'PDV A', driver: 'mobile', state: 'attivato', openedAt: T0, eventDate: T0, bisuiteSaleId: 's1', iccid: '8901' }),
    row({ journeyId: 'j1', addetto: 'Anna', pdv: 'PDV A', pdvOrigine: 'PDV A', driver: 'fisso', state: 'attivato', openedAt: T0, eventDate: T0, bisuiteSaleId: 's1' }),
    row({ journeyId: 'j1', addetto: 'Anna', pdv: 'PDV A', pdvOrigine: 'PDV A', driver: 'energia', state: 'attivato', openedAt: T0, eventDate: T0, bisuiteSaleId: 's1' }),
    // Coppia extra venduta in PDV B (nessuna apertura base in PDV B)
    row({ journeyId: 'j1', addetto: 'Anna', pdv: 'PDV B', pdvOrigine: 'PDV B', driver: 'mobile', state: 'attivato', openedAt: T0, eventDate: '2026-07-10T00:00:00.000Z', bisuiteSaleId: 's2', iccid: '8902' }),
    row({ journeyId: 'j1', addetto: 'Anna', pdv: 'PDV B', pdvOrigine: 'PDV B', driver: 'telefono', state: 'attivato', openedAt: T0, eventDate: '2026-07-10T00:00:00.000Z', bisuiteSaleId: 's2', iccid: '8902', categoria: 'TELEFONIA', tipologia: 'SMARTPHONE' }),
    // Bruno / PDV C: 1 cliente con 0 piste => gettoneBase 0€, potenzialeBaseTotale 120€ => 0%
    row({ journeyId: 'j2', addetto: 'Bruno', pdv: 'PDV C', pdvOrigine: 'PDV C', driver: 'mobile', state: 'attivato', openedAt: T0, eventDate: T0, bisuiteSaleId: 's3', iccid: '8903' }),
  ];

  const journeys = buildGettoneJourneys(rows, 'origine');
  const byAddetto = aggregateGettone(journeys, (j) => ({ key: j.addetto, label: j.addetto }), 50, 1);
  const anna = byAddetto.find((g) => g.key === 'Anna');
  const bruno = byAddetto.find((g) => g.key === 'Bruno');
  assert.equal(anna.potenzialeBaseTotale, 120, 'indipendente dallo scenario simulato (50%, +1)');
  assert.equal(anna.saturazionePotenzialePct, 25, '30 / 120 = 25%');
  assert.equal(bruno.potenzialeBaseTotale, 120);
  assert.equal(bruno.saturazionePotenzialePct, 0, '0 / 120 = 0%');

  const byPdv = aggregateGettoneByPdv(journeys, 100);
  const pdvA = byPdv.find((g) => g.key === 'PDV A');
  const pdvB = byPdv.find((g) => g.key === 'PDV B');
  assert.equal(pdvA.potenzialeBaseTotale, 120);
  assert.equal(pdvA.saturazionePotenzialePct, 25);
  assert.equal(pdvB.potenzialeBaseTotale, 0, 'PDV B ha solo coppia extra, nessuna apertura base');
  assert.equal(pdvB.saturazionePotenzialePct, null, 'saturazione null se potenzialeBaseTotale === 0');

  const totals = gettoneTotals(journeys, 100);
  assert.equal(totals.potenzialeBaseTotale, 240);

  const emptyTotals = gettoneTotals([], 100);
  assert.equal(emptyTotals.potenzialeBaseTotale, 0);
});

test('sortGettoneGroups: ordina tutte le colonne asc/desc, lascia null in fondo e non muta input', () => {
  const mk = (over) => ({
    key: over.label,
    label: over.label,
    ramiSimAperti: over.clienti ?? 1,
    simAttivate: over.simAttivate ?? 1,
    clienti: over.clienti ?? 1,
    conProdotti: over.conProdotti ?? 0,
    fatturato: over.fatturato ?? 0,
    fatturatoMaturato: over.fatturatoMaturato ?? 0,
    potenziale: over.potenziale ?? 0,
    potenzialeBaseTotale: over.potenzialeBaseTotale ?? 120,
    saturazionePotenzialePct: over.saturazionePotenzialePct,
    gettoneBase: over.gettoneBase ?? 0,
    gettoneBaseMaturato: 0,
    gettoneBaseEsplicito: 0,
    gettoneBasePresunto: 0,
    gettoneBaseConfermato: 0,
    extraCoppie: 0,
    extraStimato: 0,
    extraMaturato: 0,
    extraEsplicito: 0,
    extraPresunto: 0,
    extraConfermato: 0,
  });

  const groups = [
    mk({ label: 'Carla', simAttivate: 2, clienti: 2, conProdotti: 2, fatturato: 100, fatturatoMaturato: 40, potenziale: 140, saturazionePotenzialePct: 41.67 }),
    mk({ label: 'Anna', simAttivate: 5, clienti: 4, conProdotti: 1, fatturato: 20, fatturatoMaturato: 20, potenziale: 460, saturazionePotenzialePct: 4.17 }),
    mk({ label: 'Bruno', simAttivate: 1, clienti: 1, conProdotti: 1, fatturato: 30, fatturatoMaturato: 0, potenziale: 90, saturazionePotenzialePct: 25 }),
    mk({ label: 'Delta', simAttivate: 1, clienti: 1, conProdotti: 0, fatturato: 20, fatturatoMaturato: 20, potenziale: 0, potenzialeBaseTotale: 0, saturazionePotenzialePct: null }),
  ];
  const snapshot = groups.map((g) => g.label);

  assert.deepEqual(sortGettoneGroups(groups, 'label', 'asc').map((g) => g.label), ['Anna', 'Bruno', 'Carla', 'Delta']);
  assert.deepEqual(sortGettoneGroups(groups, 'label', 'desc').map((g) => g.label), ['Delta', 'Carla', 'Bruno', 'Anna']);
  assert.deepEqual(sortGettoneGroups(groups, 'simAttivate', 'desc').map((g) => g.label), ['Anna', 'Carla', 'Bruno', 'Delta']);
  assert.deepEqual(sortGettoneGroups(groups, 'clienti', 'asc').map((g) => g.label), ['Bruno', 'Delta', 'Carla', 'Anna']);
  assert.deepEqual(sortGettoneGroups(groups, 'conProdotti', 'desc').map((g) => g.label), ['Carla', 'Bruno', 'Anna', 'Delta']);
  assert.deepEqual(sortGettoneGroups(groups, 'fatturato', 'desc').map((g) => g.label), ['Carla', 'Bruno', 'Anna', 'Delta']);
  assert.deepEqual(sortGettoneGroups(groups, 'fatturatoMaturato', 'desc').map((g) => g.label), ['Carla', 'Anna', 'Delta', 'Bruno']);
  assert.deepEqual(sortGettoneGroups(groups, 'potenziale', 'desc').map((g) => g.label), ['Anna', 'Carla', 'Bruno', 'Delta']);
  // Null resta in fondo sia in desc sia in asc.
  assert.deepEqual(sortGettoneGroups(groups, 'saturazionePotenzialePct', 'desc').map((g) => g.label), ['Carla', 'Bruno', 'Anna', 'Delta']);
  assert.deepEqual(sortGettoneGroups(groups, 'saturazionePotenzialePct', 'asc').map((g) => g.label), ['Anna', 'Bruno', 'Carla', 'Delta']);
  // Input originale non mutato.
  assert.deepEqual(groups.map((g) => g.label), snapshot);
});

test('classifySaturationQuadrants: assegna i 4 quadranti rispetto alle medie e separa i gruppi senza aperture base', () => {
  const mk = (label, potenzialeBaseTotale, gettoneBase) => ({
    key: label,
    label,
    potenzialeBaseTotale,
    gettoneBase,
    saturazionePotenzialePct: potenzialeBaseTotale > 0 ? (gettoneBase / potenzialeBaseTotale) * 100 : null,
  });

  // Medie dei 4 eleggibili:
  // potenzialeBaseTotale: (600 + 120 + 600 + 120) / 4 = 360
  // saturazionePct:       (50  + 50  + 10  + 10 ) / 4 = 30
  const groups = [
    mk('Top', 600, 300),        // 600 >= 360, 50% >= 30% => top_performer
    mk('Efficiente', 120, 60),  // 120 <  360, 50% >= 30% => alta_efficienza
    mk('Opportunita', 600, 60), // 600 >= 360, 10% <  30% => grande_opportunita
    mk('Sviluppo', 120, 12),    // 120 <  360, 10% <  30% => da_sviluppare
    mk('SoloExtra', 0, 0),      // escluso dal grafico
  ];

  const analysis = classifySaturationQuadrants(groups);
  assert.equal(analysis.avgPotenzialeBase, 360);
  assert.equal(analysis.avgSaturazionePct, 30);
  assert.equal(analysis.points.length, 4);
  assert.deepEqual(analysis.excludedWithoutBase.map((g) => g.label), ['SoloExtra']);
  assert.deepEqual(
    Object.fromEntries(analysis.points.map((p) => [p.group.label, p.quadrant])),
    {
      Top: 'top_performer',
      Efficiente: 'alta_efficienza',
      Opportunita: 'grande_opportunita',
      Sviluppo: 'da_sviluppare',
    },
  );
  assert.deepEqual(analysis.counts, {
    top_performer: 1,
    alta_efficienza: 1,
    grande_opportunita: 1,
    da_sviluppare: 1,
  });
  assert.equal(CJ_SATURATION_QUADRANT_META.top_performer.label, 'Top performer');

  // Coorte vuota: nessuna divisione per zero
  const empty = classifySaturationQuadrants([]);
  assert.equal(empty.points.length, 0);
  assert.equal(empty.avgPotenzialeBase, 0);
  assert.equal(empty.avgSaturazionePct, 0);
  assert.equal(empty.weightedSaturazionePct, null);

  // Coorte singolo elemento: uguale alla media => top_performer
  const single = classifySaturationQuadrants([mk('Unico', 240, 60)]);
  assert.equal(single.points[0].quadrant, 'top_performer');
});

// ===========================================================================
// TASK #712: Saturazione cliente completo e coppie SIM+smartphone per addetto
// ===========================================================================
test('filterGettoneJourneysByFilters: filtrare per Negozio A o Addetto 1 mantiene intatto il cross-sell T0–T5 di Negozio B / Addetto 2', () => {
  const T0 = '2026-07-05T00:00:00.000Z';
  const T2 = '2026-09-10T00:00:00.000Z';
  const rows = [
    // Cliente 1: SIM T0 in Negozio A / Addetto 1, cross-sell Energia + Fisso in Negozio B / Addetto 2 (entro T5)
    row({
      itemId: 'i1', journeyId: 'j1', cliente: 'Mario Rossi', customerKey: 'CF1',
      customerType: 'azienda', ragioneSociale: 'Alfa Srl',
      pdv: 'Negozio A', pdvOrigine: 'Negozio A', pdvDestinazioneEffettiva: 'Dest A',
      addetto: 'Addetto 1', driver: 'mobile', state: 'attivato', economicState: null,
      openedAt: T0, insertedAt: T0, eventDate: T0, bisuiteSaleId: 's1', iccid: '8901',
    }),
    row({
      itemId: 'i2', journeyId: 'j1', cliente: 'Mario Rossi', customerKey: 'CF1',
      customerType: 'azienda', ragioneSociale: 'Alfa Srl',
      pdv: 'Negozio B', pdvOrigine: 'Negozio B', pdvDestinazioneEffettiva: 'Dest B',
      addetto: 'Addetto 2', driver: 'energia', state: 'attivato', economicState: 'pagato',
      openedAt: T0, insertedAt: T2, eventDate: T2, bisuiteSaleId: 's2',
    }),
    row({
      itemId: 'i3', journeyId: 'j1', cliente: 'Mario Rossi', customerKey: 'CF1',
      customerType: 'azienda', ragioneSociale: 'Alfa Srl',
      pdv: 'Negozio B', pdvOrigine: 'Negozio B', pdvDestinazioneEffettiva: 'Dest B',
      addetto: 'Addetto 2', driver: 'fisso', state: 'attivato', economicState: null,
      openedAt: T0, insertedAt: T2, eventDate: T2, bisuiteSaleId: 's3',
    }),
    // Cliente 2: solo su Negozio C / Addetto 3 (deve essere escluso dai filtri su A/1)
    row({
      itemId: 'i4', journeyId: 'j2', cliente: 'Luigi Verdi', customerKey: 'CF2',
      customerType: 'privato', ragioneSociale: null,
      pdv: 'Negozio C', pdvOrigine: 'Negozio C', pdvDestinazioneEffettiva: null,
      addetto: 'Addetto 3', driver: 'mobile', state: 'inserito', economicState: null,
      openedAt: T0, insertedAt: T0, eventDate: T0, bisuiteSaleId: 's4', iccid: '8902',
    }),
  ];
  const baseFilters = {
    typeFilter: 'tutti', pdvFilter: [], pdvOrigineFilter: [], pdvDestinazioneFilter: [],
    ragioneSocialeFilter: '', addettoFilter: 'tutti', stateFilter: 'tutti', search: '',
  };

  const allJourneys = buildGettoneJourneys(rows, 'origine');
  for (const [label, filters] of [
    ['pdvFilter Negozio A', { ...baseFilters, pdvFilter: ['Negozio A'] }],
    ['pdvOrigineFilter Negozio A', { ...baseFilters, pdvOrigineFilter: ['Negozio A'] }],
    ['pdvDestinazioneFilter Dest A', { ...baseFilters, pdvDestinazioneFilter: ['Dest A'] }],
    ['addettoFilter Addetto 1', { ...baseFilters, addettoFilter: 'Addetto 1' }],
    ['stateFilter pagato (solo sul cross-sell)', { ...baseFilters, stateFilter: 'pagato' }],
    ['ragioneSocialeFilter Alfa', { ...baseFilters, ragioneSocialeFilter: 'alfa' }],
    ['typeFilter azienda', { ...baseFilters, typeFilter: 'azienda' }],
    ['search Mario', { ...baseFilters, search: 'mario' }],
  ]) {
    const matched = filterGettoneJourneysByFilters(rows, allJourneys, filters);
    assert.equal(matched.length, 1, `${label}: deve selezionare solo j1`);
    assert.equal(matched[0].journeyId, 'j1', label);
    assert.equal(matched[0].pisteAttive, 2, `${label}: energia + fisso del Negozio B/Addetto 2 restano intatte`);
    assert.equal(matched[0].gettoneBase, 30, `${label}: 2 piste => 30 €`);
    assert.equal(matched[0].potenzialePieno, 90, `${label}: 120 - 30 = 90 €`);
    assert.equal(simSaturationPct(matched[0].pisteAttive), 40, `${label}: saturazione cliente 40%`);

    // Audit contratti: riceve tutte le righe della journey selezionata e riconcilia le 2 piste
    const audit = buildGettoneAuditDetails(rows, matched);
    assert.equal(audit.length, 1, `${label}: audit su 1 cliente`);
    assert.deepEqual(audit[0].tracks.sort(), ['energia', 'fisso'], `${label}: audit vede energia e fisso`);
    const byId = new Map(audit[0].contracts.map((c) => [c.itemId, c]));
    assert.equal(byId.get('i1')?.pdv, 'Negozio A', `${label}: SIM T0 espone il proprio negozio`);
    assert.equal(byId.get('i1')?.addetto, 'Addetto 1', `${label}: SIM T0 espone il proprio addetto`);
    assert.equal(byId.get('i2')?.pdv, 'Negozio B', `${label}: cross-sell energia espone il negozio venditore`);
    assert.equal(byId.get('i2')?.addetto, 'Addetto 2', `${label}: cross-sell energia espone l'addetto venditore`);
    assert.equal(byId.get('i3')?.pdv, 'Negozio B', `${label}: cross-sell fisso espone il negozio venditore`);
    assert.equal(byId.get('i3')?.addetto, 'Addetto 2', `${label}: cross-sell fisso espone l'addetto venditore`);
  }

  // Filtrando per Negozio B o Addetto 2 (che hanno venduto solo cross-sell, nessuna SIM/coppia extra):
  // nessun cliente orfano nei KPI che poi sparirebbe dalla classifica filtrata.
  assert.equal(
    filterGettoneJourneysByFilters(rows, allJourneys, { ...baseFilters, pdvFilter: ['Negozio B'] }).length,
    0,
    'Negozio B senza SIM/coppie extra non produce clienti orfani in Analisi gettoni',
  );
  assert.equal(
    filterGettoneJourneysByFilters(rows, allJourneys, { ...baseFilters, addettoFilter: 'Addetto 2' }).length,
    0,
    'Addetto 2 senza SIM/coppie extra non produce clienti orfani in Analisi gettoni',
  );
});

test('aggregateGettoneByAddetto, aggregateGettoneAddettiByPdv e gettoneDetailByAddetto accreditano SIM aggiuntive e coppie extra (+20 €) all addetto che le vende', async () => {
  const { gettoneAnalysisExcelBody } = await import('../shared/customerJourneyExport.ts');
  const T0 = '2026-07-05T00:00:00.000Z';
  const T1 = '2026-08-10T00:00:00.000Z';
  const rows = [
    // Cliente 1: apertura T0 in Negozio A con Addetto 1 + Energia (1 pista => base 20 €)
    row({
      itemId: 'c1-m1', journeyId: 'j1', cliente: 'Cliente Uno', customerKey: 'CF1',
      pdv: 'Negozio A', pdvOrigine: 'Negozio A', addetto: 'Addetto 1',
      driver: 'mobile', state: 'attivato', openedAt: T0, insertedAt: T0, eventDate: T0,
      bisuiteSaleId: 's1', bisuiteArticleId: 1, iccid: '89000000000000000001',
    }),
    row({
      itemId: 'c1-e1', journeyId: 'j1', cliente: 'Cliente Uno', customerKey: 'CF1',
      pdv: 'Negozio A', pdvOrigine: 'Negozio A', addetto: 'Addetto 1',
      driver: 'energia', state: 'attivato', openedAt: T0, insertedAt: T0, eventDate: T0,
      bisuiteSaleId: 's1', bisuiteArticleId: 2,
    }),
    // Seconda SIM + smartphone extra (+20 €) venduti da Addetto 2 in Negozio B
    row({
      itemId: 'c1-m2', journeyId: 'j1', cliente: 'Cliente Uno', customerKey: 'CF1',
      pdv: 'Negozio B', pdvOrigine: 'Negozio B', addetto: 'Addetto 2',
      driver: 'mobile', state: 'attivato', openedAt: T0, insertedAt: T1, eventDate: T1,
      bisuiteSaleId: 's2', bisuiteArticleId: 3, iccid: '89000000000000000002',
    }),
    row({
      itemId: 'c1-p2', journeyId: 'j1', cliente: 'Cliente Uno', customerKey: 'CF1',
      pdv: 'Negozio B', pdvOrigine: 'Negozio B', addetto: 'Addetto 2',
      driver: 'telefono', state: 'attivato', openedAt: T0, insertedAt: T1, eventDate: T1,
      bisuiteSaleId: 's2', bisuiteArticleId: 4, iccid: '89000000000000000002',
      categoria: 'TELEFONIA', tipologia: 'SMARTPHONE',
    }),
    // Cliente 2: apertura T0 in Negozio A con Addetto 1, seconda SIM + smartphone extra nello STESSO Negozio A con Addetto 2
    row({
      itemId: 'c2-m1', journeyId: 'j2', cliente: 'Cliente Due', customerKey: 'CF2',
      pdv: 'Negozio A', pdvOrigine: 'Negozio A', addetto: 'Addetto 1',
      driver: 'mobile', state: 'attivato', openedAt: T0, insertedAt: T0, eventDate: T0,
      bisuiteSaleId: 's3', bisuiteArticleId: 5, iccid: '89000000000000000003',
    }),
    row({
      itemId: 'c2-m2', journeyId: 'j2', cliente: 'Cliente Due', customerKey: 'CF2',
      pdv: 'Negozio A', pdvOrigine: 'Negozio A', addetto: 'Addetto 2',
      driver: 'mobile', state: 'attivato', openedAt: T0, insertedAt: T1, eventDate: T1,
      bisuiteSaleId: 's4', bisuiteArticleId: 6, iccid: '89000000000000000004',
    }),
    row({
      itemId: 'c2-p2', journeyId: 'j2', cliente: 'Cliente Due', customerKey: 'CF2',
      pdv: 'Negozio A', pdvOrigine: 'Negozio A', addetto: 'Addetto 2',
      driver: 'telefono', state: 'attivato', openedAt: T0, insertedAt: T1, eventDate: T1,
      bisuiteSaleId: 's4', bisuiteArticleId: 7, iccid: '89000000000000000004',
      categoria: 'TELEFONIA', tipologia: 'SMARTPHONE',
    }),
  ];

  const journeys = buildGettoneJourneys(rows, 'origine');
  const totals = gettoneTotals(journeys, 100);
  // Totali globali deduplicati: 2 clienti, 4 SIM, 2 aperture + 2 coppie extra = 4 rami, base 20 €, extra 40 €, totale 60 €
  assert.equal(totals.clienti, 2);
  assert.equal(totals.simAttivate, 4);
  assert.equal(totals.ramiSimAperti, 4);
  assert.equal(totals.gettoneBase, 20);
  assert.equal(totals.extraCoppie, 2);
  assert.equal(totals.extraStimato, 40);
  assert.equal(totals.fatturato, 60);

  // Classifica per Addetto
  const byAddetto = aggregateGettoneByAddetto(journeys, 100);
  const add1 = byAddetto.find((g) => g.key === 'Addetto 1');
  const add2 = byAddetto.find((g) => g.key === 'Addetto 2');
  assert.ok(add1 && add2, 'entrambi gli addetti presenti');
  assert.equal(add1.simAttivate, 2);
  assert.equal(add1.clienti, 2);
  assert.equal(add1.ramiSimAperti, 2, '2 aperture base, 0 extra');
  assert.equal(add1.gettoneBase, 20);
  assert.equal(add1.extraCoppie, 0);
  assert.equal(add1.extraStimato, 0);
  assert.equal(add1.fatturato, 20);
  assert.equal(add1.potenzialeBaseTotale, 240);

  assert.equal(add2.simAttivate, 2, 'entrambe le SIM aggiuntive su Addetto 2');
  assert.equal(add2.clienti, 2);
  assert.equal(add2.ramiSimAperti, 2, '0 aperture base + 2 rami extra');
  assert.equal(add2.gettoneBase, 0);
  assert.equal(add2.extraCoppie, 2);
  assert.equal(add2.extraStimato, 40);
  assert.equal(add2.fatturato, 40);
  assert.equal(add2.potenzialeBaseTotale, 0);
  assert.equal(add2.saturazionePotenzialePct, null);

  // Riconciliazione somma addetti == totali globali (SIM, base, extra, fatturato)
  assert.equal(add1.simAttivate + add2.simAttivate, totals.simAttivate);
  assert.equal(add1.gettoneBase + add2.gettoneBase, totals.gettoneBase);
  assert.equal(add1.extraStimato + add2.extraStimato, totals.extraStimato);
  assert.equal(add1.fatturato + add2.fatturato, totals.fatturato);

  // Dettaglio per Addetto
  const detailAdd1 = gettoneDetailByAddetto(journeys).get('Addetto 1');
  const detailAdd2 = gettoneDetailByAddetto(journeys).get('Addetto 2');
  assert.equal(detailAdd1.find((r) => r.journeyId === 'j1').gettoneBase, 20);
  assert.equal(detailAdd1.find((r) => r.journeyId === 'j1').extraStimato, 0);
  assert.equal(detailAdd2.find((r) => r.journeyId === 'j1').gettoneBase, 0);
  assert.equal(detailAdd2.find((r) => r.journeyId === 'j1').extraStimato, 20);
  assert.equal(detailAdd2.find((r) => r.journeyId === 'j1').simAttive, 1);

  // Sotto-dettaglio addetti per negozio: in Negozio A ci sono sia Addetto 1 (2 SIM, 20 € base)
  // sia Addetto 2 (1 SIM, 20 € extra), e la somma riconcilia con Negozio A (3 SIM, 40 €)!
  const byPdv = aggregateGettoneByPdv(journeys, 100);
  const pdvA = byPdv.find((g) => g.key === 'Negozio A');
  const addettiInPdvA = aggregateGettoneAddettiByPdv(journeys, 100).get('Negozio A');
  assert.equal(addettiInPdvA.length, 2);
  assert.equal(addettiInPdvA.reduce((s, g) => s + g.simAttivate, 0), pdvA.simAttivate);
  assert.equal(addettiInPdvA.reduce((s, g) => s + g.gettoneBase, 0), pdvA.gettoneBase);
  assert.equal(addettiInPdvA.reduce((s, g) => s + g.extraStimato, 0), pdvA.extraStimato);
  assert.equal(addettiInPdvA.reduce((s, g) => s + g.fatturato, 0), pdvA.fatturato);

  // Filtro di perimetro: nessuna riga spuria di altri negozi o addetti
  const baseFilters = {
    typeFilter: 'tutti', pdvFilter: [], pdvOrigineFilter: [], pdvDestinazioneFilter: [],
    ragioneSocialeFilter: '', addettoFilter: 'tutti', stateFilter: 'tutti', search: '',
  };
  const filterNegA = { ...baseFilters, pdvFilter: ['Negozio A'] };
  const pdvOnlyA = aggregateGettoneByPdv(
    filterGettoneJourneysByFilters(rows, journeys, filterNegA),
    100, 5, getCjAllowedPdvKeys(filterNegA, 'origine'),
  );
  assert.deepEqual(pdvOnlyA.map((g) => g.key), ['Negozio A'], 'nessuna riga spuria per Negozio B');

  const filterAdd2 = { ...baseFilters, addettoFilter: 'Addetto 2' };
  const addettiOnly2 = aggregateGettoneByAddetto(
    filterGettoneJourneysByFilters(rows, journeys, filterAdd2),
    100, 5, getCjAllowedAddettoKeys(filterAdd2),
  );
  assert.deepEqual(addettiOnly2.map((g) => g.key), ['Addetto 2'], 'nessuna riga spuria per Addetto 1');
  assert.equal(addettiOnly2[0].extraStimato, 40);

  // Export Excel body riflette l'attribuzione per addetto e il quadrante "Senza aperture base"
  const excelRows = gettoneAnalysisExcelBody(byAddetto);
  const excelAdd2 = excelRows.find((r) => r[0] === 'Addetto 2');
  assert.ok(excelAdd2, 'Addetto 2 presente nell export Excel');
  assert.equal(excelAdd2[1], 2, 'SIM = 2');
  assert.equal(excelAdd2[5], 40, 'Extra = 40');
  assert.equal(excelAdd2[11], 'Senza aperture base');
});

test('buildGettoneAuditDetails espone negozio e addetto venditore per ogni contratto cross-sell (origine e destinazione)', () => {
  const T0 = '2026-07-05T00:00:00.000Z';
  const T1 = '2026-08-12T00:00:00.000Z';
  const rows = [
    row({
      itemId: 't0-sim', journeyId: 'j-audit', cliente: 'Giulia Bianchi', customerKey: 'CF-AUDIT',
      pdv: 'Negozio Apertura', pdvOrigine: 'Negozio Apertura', pdvDestinazioneEffettiva: 'Dest Apertura',
      addetto: 'Marco', driver: 'mobile', state: 'attivato', openedAt: T0, insertedAt: T0, eventDate: T0,
      bisuiteSaleId: 's-open', bisuiteArticleId: 1, iccid: '89000000000000000099',
    }),
    row({
      itemId: 'xs-energia', journeyId: 'j-audit', cliente: 'Giulia Bianchi', customerKey: 'CF-AUDIT',
      pdv: 'Negozio Cross', pdvOrigine: 'Negozio Cross', pdvDestinazioneEffettiva: 'Dest Cross',
      addetto: 'Sara', driver: 'energia', state: 'attivato', openedAt: T0, insertedAt: T1, eventDate: T1,
      bisuiteSaleId: 's-xs1', bisuiteArticleId: 2,
    }),
    row({
      itemId: 'xs-fisso', journeyId: 'j-audit', cliente: 'Giulia Bianchi', customerKey: 'CF-AUDIT',
      pdv: '', pdvOrigine: null, pdvDestinazioneEffettiva: null,
      addetto: '', driver: 'fisso', state: 'attivato', openedAt: T0, insertedAt: T1, eventDate: T1,
      bisuiteSaleId: 's-xs2', bisuiteArticleId: 3,
    }),
  ];

  const journeysOrigine = buildGettoneJourneys(rows, 'origine');
  const auditOrigine = buildGettoneAuditDetails(rows, journeysOrigine, 'origine');
  assert.equal(auditOrigine.length, 1);
  const byIdOrig = new Map(auditOrigine[0].contracts.map((c) => [c.itemId, c]));
  assert.deepEqual(
    { pdv: byIdOrig.get('t0-sim')?.pdv, addetto: byIdOrig.get('t0-sim')?.addetto },
    { pdv: 'Negozio Apertura', addetto: 'Marco' },
  );
  assert.deepEqual(
    { pdv: byIdOrig.get('xs-energia')?.pdv, addetto: byIdOrig.get('xs-energia')?.addetto },
    { pdv: 'Negozio Cross', addetto: 'Sara' },
  );
  assert.deepEqual(
    { pdv: byIdOrig.get('xs-fisso')?.pdv, addetto: byIdOrig.get('xs-fisso')?.addetto },
    { pdv: '', addetto: '' },
  );

  const journeysDest = buildGettoneJourneys(rows, 'destinazione');
  const auditDest = buildGettoneAuditDetails(rows, journeysDest, 'destinazione');
  const byIdDest = new Map(auditDest[0].contracts.map((c) => [c.itemId, c]));
  assert.equal(byIdDest.get('t0-sim')?.pdv, 'Dest Apertura');
  assert.equal(byIdDest.get('xs-energia')?.pdv, 'Dest Cross');
  assert.equal(byIdDest.get('xs-fisso')?.pdv, CJ_NO_DESTINATION_FILTER_VALUE);
});
