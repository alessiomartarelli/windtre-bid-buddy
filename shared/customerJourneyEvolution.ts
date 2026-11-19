import type { CjCohortCustomer, CjCohortEvent } from "./customerJourneyCohorts";

export const cjSelectionMatches = (values: string[], value: string) =>
  values.length === 0 || values.includes(value);

/** An evolution is a valid new commercial track, not a repeat sale or payment. */
export function cjEvolvedCustomers(customers: CjCohortCustomer[], events: CjCohortEvent[]) {
  const byJourney = new Map<string, CjCohortEvent[]>();
  for (const event of events) {
    if (event.kind !== "vendita" || !event.active || !event.newPista) continue;
    const list = byJourney.get(event.journeyId) ?? [];
    list.push(event);
    byJourney.set(event.journeyId, list);
  }
  return customers.flatMap(customer => {
    const evolution = byJourney.get(customer.journeyId);
    if (!evolution?.length) return [];
    return [{
      customer,
      events: evolution,
      months: [...new Set(evolution.map(e => e.month))].sort(),
      drivers: [...new Set(evolution.map(e => e.driver))],
      sellers: [...new Set(evolution.map(e => e.seller))].sort(),
    }];
  }).sort((a, b) => a.customer.cohort.localeCompare(b.customer.cohort)
    || a.customer.cliente.localeCompare(b.customer.cliente, "it"));
}

export type CjEvolvedCustomer = ReturnType<typeof cjEvolvedCustomers>[number];

/** Customers are distinct within each group, even across multiple months. */
export function cjEvolutionGroups(
  customers: CjEvolvedCustomer[], dimension: "shop" | "employee",
  attribution: "opener" | "seller",
) {
  const groups = new Map<string, { name: string; clients: Set<string>; months: Set<string>; events: Set<string> }>();
  for (const row of customers) {
    for (const event of row.events) {
      const name = dimension === "shop" ? row.customer.pdv || "Non attribuito"
        : attribution === "opener" ? row.customer.opener : event.seller;
      const group = groups.get(name) ?? { name, clients: new Set(), months: new Set(), events: new Set() };
      group.clients.add(row.customer.journeyId);
      group.months.add(event.month);
      group.events.add(JSON.stringify([event.journeyId, event.itemId, event.month]));
      groups.set(name, group);
    }
  }
  return [...groups.values()].map(g => ({
    name: g.name, clients: g.clients.size, newPiste: g.events.size, months: [...g.months].sort(),
  })).sort((a, b) => b.clients - a.clients || a.name.localeCompare(b.name, "it"));
}
