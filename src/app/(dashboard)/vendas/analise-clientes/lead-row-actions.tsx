"use client";

import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { shortName } from "@/lib/utils";
import { DecisionModal, type DuplicateAlertView, type LeadAnswers } from "./decision-modal";

/**
 * A fronteira de cliente da Análise de Clientes.
 *
 * A página é Server Component, e é lá que o escopo do ator entra, no WHERE. Só
 * que o modal precisa de estado e de `useTransition`. Este arquivo é só essa
 * fronteira: guarda o aberto/fechado e monta o modal. A substância fica em
 * `decision-modal.tsx`. Regra de negócio aqui, nenhuma.
 *
 * `DistribuirLeadSelect` vivia aqui e saiu em 17/10/2026: o rodízio automático
 * substituiu a distribuição manual da Gestão (ver
 * src/lib/wholesale-rodizio.ts). O que restou é a ação de linha da fila da
 * Gestão, e está no mesmo arquivo pelo mesmo motivo: é ação de uma linha da
 * tabela e precisa de estado. Separar em outro arquivo só para ter dois
 * arquivos de uma fronteira cada não ajudaria quem for ler isto depois.
 */
export function LeadRowActions({
  lead,
  alerts,
  ehGestao,
  vendedorasAtivas,
  gatilho = "botao",
}: {
  lead: LeadAnswers;
  alerts: DuplicateAlertView[];
  /** Só a Gestão vê, dentro do modal, o botão de excluir e a troca de dona. */
  ehGestao: boolean;
  /** Repassada ao modal: os destinos da troca de dona, só as ativas. */
  vendedorasAtivas: { id: string; name: string }[];
  /**
   * O que abre o modal: o botão "Analisar" da coluna de ações, ou o nome da
   * candidata na própria linha.
   *
   * Dois gatilhos no mesmo componente em vez de dois componentes, porque o que
   * o nome precisa abrir é exatamente esta ficha. As 18 respostas, as fotos e o
   * diário são o cadastro integral da candidata, e não há outro. Um segundo
   * componente duplicaria a montagem do modal para mostrar o mesmo conteúdo, e
   * os dois divergiriam na primeira mudança.
   *
   * O `NomeDoCliente` de `customer-card-modal.tsx` não entra aqui: aquele abre
   * o cadastro de `Customer`, que a candidatura só tem depois de aprovada. A
   * ficha da candidatura existe desde que ela chegou, e é mais completa.
   */
  gatilho?: "botao" | "nome";
}) {
  const [aberto, setAberto] = useState(false);

  return (
    <>
      {gatilho === "nome" ? (
        <button
          type="button"
          onClick={() => setAberto(true)}
          title={`${lead.contactName} — ver cadastro`}
          className="cursor-pointer text-left underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          {shortName(lead.contactName)}
        </button>
      ) : (
        <Button variant="outline" size="sm" onClick={() => setAberto(true)}>
          <ClipboardCheck className="h-4 w-4" /> Analisar
        </Button>
      )}
      {/* Montado só quando abre: são 18 respostas por linha, e manter 20
          modais montados por página sem necessidade seria desperdício puro.
          Desmontar também é o que garante que reabrir recomeça dos dados
          atuais do lead, sem resto do estado da vez anterior. */}
      {aberto && (
        <DecisionModal
          lead={lead}
          alerts={alerts}
          ehGestao={ehGestao}
          vendedorasAtivas={vendedorasAtivas}
          onClose={() => setAberto(false)}
          // `decideLead` e `setAssistantName` chamam
          // `revalidatePath("/vendas/analise-clientes")`, então a lista se
          // atualiza sozinha quando a action volta. Um `router.refresh()`
          // aqui pediria a mesma coisa duas vezes.
          onDone={() => setAberto(false)}
        />
      )}
    </>
  );
}

/**
 * Distribuição de uma candidatura sem dono (decisão 14).
 *
 * O destino sai de uma lista de vendedoras de atacado ativas. A action
 * reconfere papel, escopo e `active`: a lista aqui é conveniência, a guarda é
 * ela.
 */
