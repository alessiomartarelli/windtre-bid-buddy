import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { CJ_DRIVER_LABELS } from "@shared/customerJourney";
import { cjEvolutionGroups, type CjEvolvedCustomer } from "@shared/customerJourneyEvolution";
import type { CjDriver } from "@shared/schema";

export const evolutionMonthLabel = (month: string) =>
  new Date(`${month}-01T12:00:00Z`).toLocaleDateString("it-IT", { month: "long", year: "numeric", timeZone: "UTC" });

export default function EvolvedCustomers({ customers, attribution, displayPdv, onOpenJourney }: {
  customers: CjEvolvedCustomer[];
  attribution: "opener" | "seller";
  displayPdv: (value: string) => string;
  onOpenJourney: (id: string) => void;
}) {
  const shops = useMemo(() => cjEvolutionGroups(customers, "shop", attribution), [customers, attribution]);
  const employees = useMemo(() => cjEvolutionGroups(customers, "employee", attribution), [customers, attribution]);
  return <section className="space-y-4 rounded-xl border border-border bg-card p-3 sm:p-4" data-testid="evolved-customers">
    <div>
      <h3 className="font-semibold">Clienti evoluti nel periodo · {customers.length}</h3>
      <p className="mt-1 text-xs text-muted-foreground">Clienti che hanno aggiunto almeno una nuova pista valida nei mesi di osservazione selezionati, rispetto al mese di acquisizione (apertura journey). Ogni cliente conta una volta nel totale, anche se evolve in più mesi. Validità ricalcolata sugli stati attuali.</p>
    </div>
    {customers.length === 0 ? <p className="py-5 text-center text-sm text-muted-foreground">Nessun cliente evoluto nei mesi e nei filtri selezionati.</p> : <>
      <div className="grid gap-4 xl:grid-cols-2">
        {([{ title: "Per negozio della SIM iniziale", rows: shops, shop: true },
          { title: attribution === "opener" ? "Per addetto di apertura" : "Per venditore della nuova pista", rows: employees, shop: false }]).map(group =>
          <div key={group.title} className="overflow-x-auto rounded-lg border border-border">
            <h4 className="border-b border-border px-3 py-2 text-sm font-medium">{group.title}</h4>
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40"><tr>{["Nome", "Clienti evoluti", "Nuove piste", "Mesi evoluzione"].map(h => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
              <tbody>{group.rows.map(row => <tr key={row.name} className="border-t border-border">
                <td className="px-3 py-2">{group.shop ? displayPdv(row.name) : row.name}</td>
                <td className="px-3 py-2 tabular-nums">{row.clients}</td><td className="px-3 py-2 tabular-nums">{row.newPiste}</td>
                <td className="px-3 py-2">{row.months.map(evolutionMonthLabel).join(", ")}</td>
              </tr>)}</tbody>
            </table>
          </div>)}
      </div>
      {attribution === "seller" && <p className="text-xs text-muted-foreground">Lo stesso cliente può essere evoluto con più venditori: le righe addetto non vanno sommate per ottenere il totale dei clienti distinti.</p>}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[950px] text-left text-xs" data-testid="evolved-customers-list">
          <thead className="bg-muted/40"><tr>{["Cliente", "Acquisizione / apertura CJ", "Negozio SIM iniziale", "Addetto apertura", "Mesi evoluzione", "Nuove piste", "Venditori", "Journey"].map(h => <th key={h} className="px-3 py-3 font-medium">{h}</th>)}</tr></thead>
          <tbody>{customers.map(row => <tr key={row.customer.journeyId} className="border-t border-border">
            <td className="px-3 py-3 font-medium">{row.customer.cliente}</td>
            <td className="px-3 py-3">{evolutionMonthLabel(row.customer.cohort)}</td>
            <td className="px-3 py-3">{displayPdv(row.customer.pdv)}</td><td className="px-3 py-3">{row.customer.opener}</td>
            <td className="px-3 py-3">{row.months.map(evolutionMonthLabel).join(", ")}</td>
            <td className="px-3 py-3">{row.drivers.map(d => CJ_DRIVER_LABELS[d as CjDriver] ?? d).join(", ")}</td>
            <td className="px-3 py-3">{row.sellers.join(", ")}</td>
            <td className="px-3 py-3"><Button size="sm" variant="outline" onClick={() => onOpenJourney(row.customer.journeyId)}>Apri journey</Button></td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
}
