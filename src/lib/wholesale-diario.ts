/**
 * O DIÁRIO DA CANDIDATURA, LIDO.
 *
 * `WholesaleLeadEvent` existe desde 28/10/2026 e era de ESCRITA SÓ: três
 * eixos gravados (status, compra e, desde 07/12/2026, vendedora) e nenhum
 * lugar no produto que os mostrasse. A pergunta que motivou o eixo da
 * vendedora — "quem tirou esse lead de mim, e quando?" — só tinha resposta
 * por SQL na mão, o que na prática é não ter resposta. Este módulo é a frase
 * de cada linha; quem a coloca na tela é a ficha da candidatura.
 *
 * PURO E COM CHECAGEM porque o risco aqui não é a forma da linha — disso cuida
 * o CHECK `evento_e_status_ou_compra` no banco — e sim a tela ler a linha pelo
 * eixo ERRADO. Frase trocada num registro de auditoria é pior que registro
 * nenhum: ninguém desconfia dela.
 *
 * O QUE ficou de fora: `WholesaleLeadEvent.note`, que guarda a justificativa
 * livre da analista (até 500 caracteres) e a frase do sistema na virada da
 * compra. Então o Histórico responde "o que mudou, quando e por quem", e não
 * "por quê". É deliberado: `note` é texto livre sobre uma empresa real, escrito
 * para a Gestão, e a ficha é aberta também pela vendedora dona — mostrá-lo é
 * uma decisão de privacidade por si, não um campo a mais na lista.
 *
 * shortcut: o "por quê" de cada mudança continua só no banco. Quando alguém
 * precisar dele na tela, decidir primeiro se a vendedora dona lê a justificativa
 * que a Gestão escreveu sobre a candidatura dela.
 */

/**
 * Os rótulos dos dois enums, como a tela já os escreve nos chips.
 *
 * EXPORTADOS para `scripts/checks/wholesale-diario.ts` conferi-los contra os
 * enums do Prisma. Sem esse tripwire, um valor novo cairia no `??` abaixo e
 * imprimiria a constante crua numa trilha de auditoria, sem nenhum vermelho:
 * degradar calado é certo em produção e errado no portão.
 */
export const STATUS: Record<string, string> = Object.freeze({
  EM_ANALISE: "Em análise",
  APROVADO: "Aprovado",
  REPROVADO: "Reprovado",
  CUIDADO: "Cuidado",
  // LEGADO: não é mais escrito desde que a compra virou eixo próprio, mas o
  // diário tem linhas REAIS com ele, de decisões que aconteceram de verdade.
  COMPROU: "Comprou",
});

export const COMPRA: Record<string, string> = Object.freeze({
  CADENCIA: "Cadência",
  COMPROU: "Comprou",
  NAO_COMPROU: "Não comprou",
});

export interface EventoDoDiario {
  fromStatus: string | null;
  toStatus: string | null;
  fromPurchase: string | null;
  toPurchase: string | null;
  fromSeller: string | null;
  toSeller: string | null;
  rejectionCode?: string | null;
}

/**
 * A frase de uma linha do diário, ou `null` quando ela não é de eixo nenhum.
 *
 * `null` e não uma frase genérica: o CHECK do banco impede a linha sem eixo,
 * mas a tela também lê linhas antigas, e um dia o CHECK ganha um quarto braço.
 * Devolvendo `null` o chamador esconde a linha, em vez de mostrar meia frase
 * numa trilha de auditoria.
 *
 * A ORDEM dos testes é a ordem dos braços do CHECK — status, compra,
 * vendedora. Linha com dois eixos não existe hoje; se passar a existir, a
 * frase é previsível em vez de depender de qual campo o leitor conferiu
 * primeiro.
 *
 * `nomes` resolve id de vendedora para nome. Id que não resolve virou
 * "vendedora removida", e não o id cru: `fromSeller`/`toSeller` não têm FK
 * para `User` justamente para o diário sobreviver a quem saiu da equipe, então
 * id órfão é o caso NORMAL e não um erro. Mostrar `cmvjk...` seria lixo na
 * tela; esconder a linha apagaria a história.
 */
export function fraseDoEvento(
  e: EventoDoDiario,
  nomes: ReadonlyMap<string, string>,
): string | null {
  if (e.fromStatus && e.toStatus) {
    const de = STATUS[e.fromStatus] ?? e.fromStatus;
    const para = STATUS[e.toStatus] ?? e.toStatus;
    // O MOTIVO FICA NA FRASE, mesmo que `resolveDecision` já o tenha apagado
    // da candidatura. Não é o apagamento sendo desfeito: ele existe para o
    // estado ATUAL não carregar um motivo que deixou de valer, e aqui a linha
    // é datada e diz o que de fato aconteceu naquele dia. Trilha de auditoria
    // que esconde o motivo de uma reprovação real responde "foi reprovada" e
    // não "por quê", que é a metade que interessa.
    const motivo = e.rejectionCode ? ` (motivo ${e.rejectionCode})` : "";
    return `Status: ${de} → ${para}${motivo}`;
  }

  if (e.fromPurchase && e.toPurchase) {
    const de = COMPRA[e.fromPurchase] ?? e.fromPurchase;
    const para = COMPRA[e.toPurchase] ?? e.toPurchase;
    return `Compra: ${de} → ${para}`;
  }

  if (e.toSeller) {
    // `fromSeller` nulo é legítimo, e é o braço assimétrico do CHECK: a
    // candidatura que não tinha dona e ganhou a primeira.
    const de = e.fromSeller ? nomes.get(e.fromSeller) ?? "vendedora removida" : "sem vendedora";
    const para = nomes.get(e.toSeller) ?? "vendedora removida";
    return `Vendedora: ${de} → ${para}`;
  }

  return null;
}
