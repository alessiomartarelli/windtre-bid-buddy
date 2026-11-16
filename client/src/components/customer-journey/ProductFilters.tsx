import { memo, useMemo } from "react";
import { MultiSelectFilter } from "@/components/ui/multi-select-filter";
import { Label } from "@/components/ui/label";
import {
  cjProductFilterOptions, cjUpdateProductFilter, type CjProductFilters, type CjProductRow,
} from "@shared/customerJourneyProductFilters";

export default memo(function ProductFilters({ rows, filters, onChange, loading, error }: {
  rows: CjProductRow[];
  filters: CjProductFilters;
  onChange: (filters: CjProductFilters) => void;
  loading: boolean;
  error: boolean;
}) {
  const options = useMemo(() => cjProductFilterOptions(rows, filters), [rows, filters]);
  const fields = [
    { key: "categorie", label: "Categoria", all: "Tutte le categorie" },
    { key: "tipologie", label: "Tipologia", all: "Tutte le tipologie" },
    { key: "etichette", label: "Etichetta venduta", all: "Tutte le etichette" },
    { key: "canoni", label: "Canone offerta", all: "Tutti i canoni" },
  ] as const;
  return (
    <section className="space-y-2 rounded-lg border border-border bg-muted/30 p-3" data-testid="filter-products">
      <p className="text-sm font-semibold">Dettaglio prodotti venduti</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {fields.map(field => (
          <div className="min-w-0 space-y-1" key={field.key}>
            <Label className="text-xs text-muted-foreground">{field.label}</Label>
            <MultiSelectFilter
              values={filters[field.key] ?? []}
              onChange={values => onChange(cjUpdateProductFilter(rows, filters, field.key, values))}
              options={options[field.key]}
              allLabel={field.all}
              countLabel={n => `${field.label}: ${n} selezionati`}
              searchPlaceholder={`Cerca ${field.label.toLowerCase()}...`}
              emptyText={loading ? "Caricamento articoli..." : error ? "Dati articoli non disponibili." : "Nessun valore disponibile."}
              testid={`select-filter-${field.key}`}
            />
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground" role={error ? "alert" : undefined}>
        {error
          ? "Impossibile caricare gli articoli: ricarica la pagina per usare questi filtri."
          : loading
            ? "Caricamento dei dettagli degli articoli..."
            : "Filtri a cascata: Categoria → Tipologia → Etichetta → Canone. Più valori nello stesso campo sono alternativi; le selezioni successive non compatibili vengono rimosse. La scheda mantiene tutta la journey. Etichetta = descrizione BiSuite."}
      </p>
    </section>
  );
});
