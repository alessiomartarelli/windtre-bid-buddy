import test from "node:test";
import assert from "node:assert/strict";
import {
  cjCanoneValue, cjCanoneLabel, cjProductFilterOptions,
  cjProductJourneyIds, matchesCjProductFilters, isCjProductFilterActive, cjUpdateProductFilter,
} from "../shared/customerJourneyProductFilters.ts";
import { cjAppliedFilterMetadata, listExcelBody } from "../shared/customerJourneyExport.ts";

const rows = [
  { journeyId: "a", categoria: " MOBILE ", tipologia: "SIM", descrizione: "Offerta A", canone: "9,99" },
  { journeyId: "a", categoria: "FISSO", tipologia: "FIBRA", descrizione: "Casa", canone: "24.90" },
  { journeyId: "b", categoria: "MOBILE", tipologia: "SIM", descrizione: "Offerta B", canone: "12" },
  { journeyId: "c", categoria: "MOBILE", tipologia: "SIM", descrizione: "Promo", canone: "0" },
  { journeyId: "d", categoria: null, tipologia: "", descrizione: null, canone: null },
];

test("product filters: no selection preserves all journeys, including ones without report rows", () => {
  assert.equal(cjProductJourneyIds(rows, {}), null);
  assert.equal(cjProductJourneyIds(rows, { categorie: [], tipologie: [], etichette: [], canoni: [] }), null);
  assert.equal(isCjProductFilterActive({ canoni: ["0.00"] }), true);
});

test("multiple category/type/label/fee values match in OR within a field", () => {
  assert.deepEqual([...cjProductJourneyIds(rows, { categorie: ["FISSO", "MOBILE"] })], ["a", "b", "c"]);
  assert.deepEqual([...cjProductJourneyIds(rows, { tipologie: ["SIM", "FIBRA"] })], ["a", "b", "c"]);
  assert.deepEqual([...cjProductJourneyIds(rows, { etichette: ["Offerta A", "Offerta B"] })], ["a", "b"]);
  assert.deepEqual([...cjProductJourneyIds(rows, { canoni: ["9.99", "12.00"] })], ["a", "b"]);
});

test("combined fields must match the same sold article, not different products of one client", () => {
  assert.deepEqual([...cjProductJourneyIds(rows, { categorie: ["MOBILE"], tipologie: ["FIBRA"] })], []);
  assert.deepEqual([...cjProductJourneyIds(rows, { etichette: ["Offerta A"], canoni: ["24.90"] })], []);
  assert.deepEqual([...cjProductJourneyIds(rows, {
    categorie: ["MOBILE"], tipologie: ["SIM"], etichette: ["Offerta A", "Offerta B"], canoni: ["12.00"],
  })], ["b"]);
});

test("missing product fields do not match specific filters; zero fee is not missing", () => {
  for (const filters of [{ categorie: ["MOBILE"] }, { tipologie: ["SIM"] }, { etichette: ["Casa"] }, { canoni: ["0.00"] }]) {
    assert.equal(matchesCjProductFilters(rows[4], filters), false);
  }
  assert.deepEqual([...cjProductJourneyIds(rows, { canoni: ["0.00"] })], ["c"]);
});

test("fee normalization handles decimals, currency, whitespace and rejects unavailable data", () => {
  for (const value of ["9,99", "9.99", " € 9,99 ", "9.9900"]) assert.equal(cjCanoneValue(value), "9.99");
  assert.equal(cjCanoneValue("0"), "0.00");
  assert.equal(cjCanoneValue("1.234,56 €"), "1234.56");
  assert.equal(cjCanoneValue("1,234.56"), "1234.56");
  for (const value of [null, undefined, "", " ", "N/D", "—", "-1", "gratis", "Infinity"]) {
    assert.equal(cjCanoneValue(value), null);
  }
});

test("options use only supplied authorized rows, trim duplicates and sort fees numerically", () => {
  const options = cjProductFilterOptions([...rows, { ...rows[0], canone: "9.990" }]);
  assert.deepEqual(options.categorie.map(o => o.value), ["FISSO", "MOBILE"]);
  assert.deepEqual(options.canoni.map(o => o.value), ["0.00", "9.99", "12.00", "24.90"]);
  assert.equal(options.canoni[1].label, cjCanoneLabel("9.99"));
  assert.deepEqual(cjProductFilterOptions([rows[1]]).etichette, [{ value: "Casa", label: "Casa" }]);
  assert.deepEqual(cjProductFilterOptions([]), { categorie: [], tipologie: [], etichette: [], canoni: [] });
});

test("selecting customers keeps their full journey and its exported KPI summary", () => {
  const ids = cjProductJourneyIds(rows, { etichette: ["Casa"] });
  const journeys = [{ id: "a", customerKey: "A", customerType: "privato", nome: "Cliente", drivers: [
    { driver: "mobile", activated: true, count: 1 }, { driver: "fisso", activated: true, count: 1 },
  ] }, { id: "b", customerKey: "B", drivers: [] }];
  const selected = journeys.filter(j => ids.has(j.id));
  assert.equal(selected.length, 1);
  assert.equal(selected[0], journeys[0]);
  const exported = listExcelBody(selected)[0];
  assert.match(exported.at(-2), /Mobile/);
  assert.match(exported.at(-2), /Fisso/);
});

test("category narrows types, types narrow labels, and labels narrow fees on the same article", () => {
  const options = cjProductFilterOptions(rows, { categorie: ["MOBILE"], tipologie: ["SIM"], etichette: ["Offerta A"] });
  assert.deepEqual(options.categorie.map(o => o.value), ["FISSO", "MOBILE"]);
  assert.deepEqual(options.tipologie.map(o => o.value), ["SIM"]);
  assert.deepEqual(options.etichette.map(o => o.value), ["Offerta A", "Offerta B", "Promo"]);
  assert.deepEqual(options.canoni.map(o => o.value), ["9.99"]);
  const fixed = cjProductFilterOptions(rows, { categorie: ["FISSO"] });
  assert.deepEqual(fixed.tipologie.map(o => o.value), ["FIBRA"]);
  assert.deepEqual(fixed.etichette.map(o => o.value), ["Casa"]);
  assert.deepEqual(fixed.canoni.map(o => o.value), ["24.90"]);
});

test("cascade menus preserve multiselect alternatives and ignore their own/downstream selections", () => {
  const options = cjProductFilterOptions(rows, {
    categorie: ["MOBILE", "FISSO"], tipologie: ["SIM", "FIBRA"], etichette: ["Offerta A", "Casa"], canoni: ["9.99"],
  });
  assert.deepEqual(options.tipologie.map(o => o.value), ["FIBRA", "SIM"]);
  assert.deepEqual(options.etichette.map(o => o.value), ["Casa", "Offerta A", "Offerta B", "Promo"]);
  assert.deepEqual(options.canoni.map(o => o.value), ["9.99", "24.90"]);
  const noType = cjProductFilterOptions(rows, { categorie: ["MOBILE"] });
  assert.deepEqual(noType.canoni.map(o => o.value), ["0.00", "9.99", "12.00"]);
});

test("changing category removes incompatible descendants atomically but preserves valid selections", () => {
  const filters = { categorie: ["MOBILE"], tipologie: ["SIM"], etichette: ["Offerta A"], canoni: ["9.99"] };
  assert.deepEqual(cjUpdateProductFilter(rows, filters, "categorie", ["FISSO"]), {
    categorie: ["FISSO"], tipologie: [], etichette: [], canoni: [],
  });
  assert.deepEqual(cjUpdateProductFilter(rows, filters, "categorie", ["MOBILE", "FISSO"]), {
    ...filters, categorie: ["MOBILE", "FISSO"],
  });
  assert.deepEqual(cjUpdateProductFilter(rows, filters, "categorie", []), { ...filters, categorie: [] });
  assert.deepEqual(filters.canoni, ["9.99"], "original state is not mutated");
});

test("type and label changes prune only incompatible values, never upstream selections", () => {
  const filters = { categorie: ["MOBILE", "FISSO"], tipologie: ["SIM", "FIBRA"],
    etichette: ["Offerta A", "Casa"], canoni: ["9.99", "24.90"] };
  assert.deepEqual(cjUpdateProductFilter(rows, filters, "tipologie", ["SIM"]), {
    ...filters, tipologie: ["SIM"], etichette: ["Offerta A"], canoni: ["9.99"],
  });
  assert.deepEqual(cjUpdateProductFilter(rows, filters, "etichette", ["Casa"]), {
    ...filters, etichette: ["Casa"], canoni: ["24.90"],
  });
  assert.deepEqual(cjUpdateProductFilter(rows, filters, "canoni", ["0.00"]), { ...filters, canoni: ["0.00"] });
});

test("empty cascade results stay empty and clearing parents broadens the menus", () => {
  const options = cjProductFilterOptions(rows, { categorie: ["MISSING"] });
  assert.deepEqual(options.tipologie, []);
  assert.deepEqual(options.etichette, []);
  assert.deepEqual(options.canoni, []);
  assert.deepEqual(cjProductFilterOptions(rows, { categorie: [], tipologie: [], etichette: [], canoni: [] }),
    cjProductFilterOptions(rows));
  assert.deepEqual(cjUpdateProductFilter(rows, { etichette: ["Casa"], canoni: ["24.90"] }, "tipologie", ["SIM"]), {
    tipologie: ["SIM"], etichette: [], canoni: [],
  });
});

test("list exports describe every product multiselection; reset omits them", () => {
  const base = { typeFilter: "tutti", pdvFilter: [], addettoFilter: "tutti", stateFilter: "tutti", search: "" };
  assert.deepEqual(cjAppliedFilterMetadata({
    ...base, categorie: ["MOBILE", "FISSO"], tipologie: ["SIM"], etichette: ["Offerta A"], canoni: ["9.99", "0.00"],
  }), [
    { label: "Categoria venduta", value: "MOBILE · FISSO" },
    { label: "Tipologia venduta", value: "SIM" },
    { label: "Etichetta venduta", value: "Offerta A" },
    { label: "Canone offerta", value: `${cjCanoneLabel("9.99")} · ${cjCanoneLabel("0.00")}` },
  ]);
  assert.deepEqual(cjAppliedFilterMetadata(base), []);
});
