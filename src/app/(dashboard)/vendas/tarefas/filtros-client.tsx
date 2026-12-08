"use client";

import { Label } from "@/components/ui/label";
import { useFilterQuery } from "@/hooks/use-filter-query";
import { SELECT_BRAND_LABEL, SELECT_BRANDS } from "@/lib/select-brand";

/**
 * Os dois recortes dos Agendamentos: MARCA e VENDEDORA.
 *
 * Moram num componente de cliente porque `<select>` precisa de JavaScript,
 * enquanto a navegação de período e a troca de vista continuam sendo `<Link>`
 * do servidor. `useFilterQuery` PRESERVA os params que não gerencia, então os
 * dois convivem na mesma URL sem um apagar o outro — e o `href` da página faz
 * o caminho de volta, carregando marca e vendedora ao andar de mês.
 *
 * A MARCA ESCONDE A TAREFA ESCRITA À MÃO, e é a decisão do dono (08/12/2026):
 * escolher uma marca é pedir "só o que veio das páginas dela", e a tarefa que
 * a vendedora digitou não veio de página nenhuma. Sem marca escolhida, a
 * agenda é a de sempre.
 *
 * O FILTRO DE VENDEDORA SÓ APARECE PARA A GESTÃO porque só ela vê agenda que
 * não é a dela — para a vendedora o recorte já está fixo na consulta, e um
 * seletor com um nome só seria um controle que não controla nada. Esconder
 * aqui é conveniência; quem recusa de verdade é o servidor.
 */
export function AgendamentosFiltros({
  defaultMarca,
  defaultVendedora,
  vendedoras,
}: {
  defaultMarca: string;
  defaultVendedora: string;
  /** Vazio para quem não é da Gestão — e aí o seletor não é desenhado. */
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
