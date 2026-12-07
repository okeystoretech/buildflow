"use client";

import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { shortName } from "@/lib/utils";
import { DecisionModal, type DuplicateAlertView, type LeadAnswers } from "./decision-modal";

/**
 * A FRONTEIRA DE CLIENTE da Análise de Clientes.
 *
 * A página é Server Component (é lá que o escopo do ator é aplicado, no
 * WHERE), mas o modal precisa de estado e de `useTransition`. Este arquivo é
 * só essa fronteira: ele guarda o aberto/fechado e monta o modal. A substância
 * fica em `decision-modal.tsx` — aqui não há regra de negócio nenhuma.
 *
 * `DistribuirLeadSelect` vivia aqui e saiu em 17/10/2026: a distribuição manual
 * da Gestão foi substituída pelo rodízio automático (ver
 * src/lib/wholesale-rodizio.ts). O que restou é a ação de linha da FILA DA
 * GESTÃO, e está no mesmo arquivo pelo mesmo motivo: é a ação de uma linha da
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
   * O que abre o modal: o botão "Analisar" da coluna de ações, ou o NOME da
   * candidata na própria linha.
   *
   * Dois gatilhos no mesmo componente em vez de dois componentes: o que o nome
   * precisa abrir é exatamente esta ficha — as 18 respostas, as fotos e o
   * diário são o cadastro integral da candidata, e não há outro. Um segundo
   * componente duplicaria a montagem do modal para mostrar o mesmo conteúdo, e
   * os dois divergiriam na primeira mudança.
   *
   * Aqui NÃO entra o `NomeDoCliente` de `customer-card-modal.tsx`: aquele abre
   * o cadastro de `Customer`, que uma candidatura só tem DEPOIS de aprovada. A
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
 * O destino é escolhido numa lista de vendedoras de atacado ativas montada no
 * reconfere papel, escopo e `active`. A lista aqui é conveniência; a guarda é
 * a action.
 */
