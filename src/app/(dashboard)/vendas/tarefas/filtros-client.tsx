"use client";

import { Label } from "@/components/ui/label";
import { useFilterQuery } from "@/hooks/use-filter-query";
import { SELECT_BRAND_LABEL, SELECT_BRANDS } from "@/lib/select-brand";

/**
 * Os dois recortes da agenda: marca e vendedora.
 *
 * É componente de cliente porque select precisa de JavaScript. O resto da
 * barra (período, troca de vista) continua sendo Link do servidor, e os dois
 * convivem na mesma URL porque o useFilterQuery não mexe em param que não é
 * dele. A volta quem faz é o href da página, que carrega marca e vendedora
 * quando você anda de mês.
 *
 * Escolher marca some com a tarefa digitada à mão. Isso é de propósito: pedir
 * uma marca é pedir "o que veio das páginas dela", e o que a vendedora anotou
 * no caderno não veio de página nenhuma. Sem marca, a agenda é a de sempre.
 *
 * O select de vendedora só aparece pra Gestão, porque só ela vê agenda alheia.
 * Para a vendedora seria um menu de uma opção só, o que é um botão que não faz
 * nada. E para constar: esconder aqui é conforto visual. Quem recusa de
 * verdade é o servidor.
 */
export function AgendamentosFiltros({
  defaultMarca,
  defaultVendedora,
  vendedoras,
}: {
  defaultMarca: string;
  defaultVendedora: string;
  /** Vazio para quem não é da Gestão, e aí nem desenho o select. */
  vendedoras: { id: string; name: string }[];
}) {
  const f = useFilterQuery(
    {},
    { instant: { marca: defaultMarca, vendedora: defaultVendedora } },
  );

  const selectClass =
    "h-8 rounded-md border border-border bg-background px-2 text-sm " +
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-1 px-2">
      <div className="flex items-center gap-1.5">
        <Label htmlFor="agendamentos-marca" className="text-xs text-muted-foreground">
          Marca
        </Label>
        <select
          id="agendamentos-marca"
          className={selectClass}
          value={f.instant.marca}
          onChange={(e) => f.setInstant("marca", e.target.value)}
        >
          <option value="">Todas</option>
          {SELECT_BRANDS.map((b) => (
            <option key={b} value={b}>
              {SELECT_BRAND_LABEL[b]}
            </option>
          ))}
        </select>
      </div>

      {vendedoras.length > 0 && (
        <div className="flex items-center gap-1.5">
          <Label htmlFor="agendamentos-vendedora" className="text-xs text-muted-foreground">
            Vendedora
          </Label>
          <select
            id="agendamentos-vendedora"
            className={selectClass}
            value={f.instant.vendedora}
            onChange={(e) => f.setInstant("vendedora", e.target.value)}
          >
            <option value="">Todas</option>
            {vendedoras.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
