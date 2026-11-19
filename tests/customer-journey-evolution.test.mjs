import test from "node:test";
import assert from "node:assert/strict";
import { cjSelectionMatches, cjEvolvedCustomers, cjEvolutionGroups } from "../shared/customerJourneyEvolution.ts";
import { summarizeCjCohort } from "../shared/customerJourneyCohorts.ts";

const customer = (id, pdv = "Roma", opener = "Anna", cohort = "2026-07") => ({
  journeyId: id, cliente: `Cliente ${id}`, cohort, pdv, opener, mobileActive: true,
  generated: 0, confirmed: 0,
});
const event = (id, journeyId, month, seller = "Luca", extra = {}) => ({
  itemId: id, journeyId, month, seller, kind: "vendita", active: true, newPista: true,
  driver: "fisso", generated: 0, confirmed: 0, extraGenerated: 0, extraConfirmed: 0, ...extra,
});
const customers = [customer("a"), customer("b", "Milano", "Sara"), customer("c")];
const events = [
  event("1", "a", "2026-08"),
  event("2", "a", "2026-09", "Marco", { driver: "energia" }),
  event("3", "b", "2026-09"),
  event("4", "c", "2026-09", "Marco", { newPista: false }),
];

test("multiple observations are OR selections and empty means all", () => {
  assert.equal(cjSelectionMatches([], "2026-08"), true);
  assert.equal(cjSelectionMatches(["2026-08", "2026-10"], "2026-10"), true);
  assert.equal(cjSelectionMatches(["2026-08", "2026-10"], "2026-09"), false);
  const evolved = cjEvolvedCustomers(customers, events.filter(e => cjSelectionMatches(["2026-08", "2026-09"], e.month)));
  assert.equal(evolved.length, 2);
  assert.deepEqual(evolved[0].months, ["2026-08", "2026-09"]);
  assert.equal(evolved[0].customer.cohort, "2026-07");
  assert.deepEqual(evolved[0].drivers, ["fisso", "energia"]);
  assert.equal(evolved.length, summarizeCjCohort(customers, events).advanced);
});

test("repeats, inactive tracks, recognition and unauthorized customers do not evolve", () => {
  const invalid = [
    event("x", "c", "2026-08", "Anna", { active: false }),
    event("y", "c", "2026-08", "Anna", { kind: "riconoscimento" }),
    event("z", "c", "2026-08", "Anna", { newPista: false }),
    event("hidden", "outside-scope", "2026-08"),
  ];
  assert.deepEqual(cjEvolvedCustomers(customers, invalid), []);
  assert.deepEqual(cjEvolvedCustomers([], events), []);
});

test("shops count distinct customers across months and retain individual track counts", () => {
  const evolved = cjEvolvedCustomers(customers, events);
  const groups = cjEvolutionGroups(evolved, "shop", "opener");
  assert.equal(groups.find(g => g.name === "Roma").clients, 1);
  assert.equal(groups.find(g => g.name === "Roma").newPiste, 2);
  assert.equal(groups.reduce((sum, g) => sum + g.clients, 0), 2);
});

test("opener and seller are different readings, without conflating acquisition", () => {
  const evolved = cjEvolvedCustomers(customers, events);
  assert.deepEqual(cjEvolutionGroups(evolved, "employee", "opener").map(g => g.name).sort(), ["Anna", "Sara"]);
  const sellers = cjEvolutionGroups(evolved, "employee", "seller");
  assert.equal(sellers.find(g => g.name === "Luca").clients, 2);
  assert.equal(sellers.find(g => g.name === "Marco").clients, 1);
  const selected = cjEvolvedCustomers(customers,
    events.filter(e => cjSelectionMatches(["Marco"], e.seller)));
  assert.equal(selected.length, 1);
  assert.equal(selected[0].customer.opener, "Anna");
  assert.deepEqual(selected[0].months, ["2026-09"]);
});

test("multi-shop and multi-employee selections intersect observation months", () => {
  const base = customers.filter(c => cjSelectionMatches(["Roma", "Milano"], c.pdv)
    && cjSelectionMatches(["Anna", "Sara"], c.opener));
  const selected = events.filter(e => cjSelectionMatches(["2026-08"], e.month));
  assert.deepEqual(cjEvolvedCustomers(base, selected).map(c => c.customer.journeyId), ["a"]);
  assert.equal(base.length, 3, "observation does not shrink the acquisition denominator");
});

test("empty periods and clearing selections keep acquisition context and complete groups", () => {
  assert.deepEqual(cjEvolvedCustomers(customers, events.filter(e => e.month === "2026-12")), []);
  const cleared = cjEvolvedCustomers(customers, events.filter(e => cjSelectionMatches([], e.month)));
  assert.equal(cleared.length, 2);
  assert.deepEqual(cjEvolutionGroups([], "shop", "opener"), []);
  assert.equal(customers.length, 3);
  assert.equal(events.length, 4);
});
