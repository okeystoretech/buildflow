"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRoleAction } from "@/lib/auth";
import { actionOk, actionError, type ActionResult } from "@/types/action";
import { limitText } from "@/lib/utils";
import {
  canChangeLeadSeller,
  canDecideLead,
  canUseWholesaleTool,
  resolveDecision,
  resolvePurchase,
  WHOLESALE_DENIED_MSG,
  type PurchaseState,
  type WholesaleActor,
} from "@/lib/wholesale-permissions";
import { apagarCandidatura } from "@/lib/wholesale-retention";
import { cadastrarClienteDaCandidatura } from "@/lib/wholesale-customer";
import { Prisma, type WholesaleLeadStatus } from "@prisma/client";

/**
 * Decisão sobre uma candidatura de atacado.
 *
 * A ORDEM aqui é parte da segurança: permissão primeiro, invariante depois.
 * Invertida, "Escolha o motivo da reprovação." contaria a quem não pode ver o
 * lead que ele existe e em que estado está.
 *
 * Mudar um veredito já dado é PERMITIDO (decisão 33) e sempre grava evento: a
 * Gestão precisa poder corrigir triagem errada, e o diário é o que torna a
 * correção auditável em vez de silenciosa. Por isso o update e o insert do
 * evento vivem na MESMA transação — sem evento, sem mudança.
 *
 * ESTE É O LIMITE DE CONFIANÇA. Os argumentos são tipados em TypeScript, mas
 * isso só vale para quem compila: em tempo de execução chega o que o navegador
 * mandou, e um cliente pode enviar `rejectionCode: 11` ou um objeto. Um
 * `TypeError` vindo de `.trim()` num número viraria um 500 opaco no lugar da
 * mensagem precisa em pt-BR; por isso todo valor textual passa por `asText`
 * antes de tocar qualquer regra, e nada daqui para dentro supõe o tipo.
 */

/** Marca interna: a dona mudou entre a leitura e a escrita. Nunca vai à tela. */
const DONA_MUDOU = "wholesale/dona-mudou";

const MAX_CAUTION = 500;
const MAX_NOTE = 500;
const MAX_ASSISTANT = 120;

/**
 * Só texto atravessa o limite de confiança. Qualquer outra coisa (número,
 * objeto, array, undefined) vira `null`, que as regras puras já tratam como
 * "campo ausente" e respondem com a mensagem de validação correspondente.
 */
const asText = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * Ator vindo da sessão, relido do banco: papel e escopo de venda podem ter
 * mudado desde que o cookie foi emitido, e o cookie não é fonte de verdade
 * para autorização.
 *
 * Devolve `null` (e não lança) quando o usuário da sessão não existe mais ou
 * foi desativado: um `throw` numa Server Action vira um 500 genérico no
 * navegador, e este é um caso de negação como qualquer outro — as três actions
 * respondem com `WHOLESALE_DENIED_MSG`.
 *
 * `requireRoleAction` é chamado SEM lista de perfis de propósito: com lista,
 * um FINANCEIRO receberia um `throw` ("Sem permissao") em vez da mensagem de
 * negação; quem decide o perfil é `canUseWholesaleTool`, que já exclui os
 * perfis fora da ferramenta (decisão 17). A falta de sessão continua lançando,
 * como em toda action da casa — o proxy já barra isso antes.
 */
async function atorAtual(): Promise<WholesaleActor | null> {
  const session = await requireRoleAction();
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, role: true, salesModel: true, active: true },
  });
  if (!user || !user.active) return null;
  return { userId: user.id, role: user.role, salesModel: user.salesModel };
}

export async function decideLead(input: {
  leadId: string;
  toStatus: string;
  rejectionCode?: string | null;
  cautionReason?: string | null;
  note?: string | null;
}): Promise<ActionResult<{ status: string }>> {
  const actor = await atorAtual();
  if (!actor || !canUseWholesaleTool(actor)) return actionError(WHOLESALE_DENIED_MSG);

  // `leadId` que não é texto recebe a mesma resposta de "lead inexistente".
  const leadId = asText(input.leadId);
  if (!leadId) return actionError(WHOLESALE_DENIED_MSG);

  const lead = await prisma.wholesaleLead.findUnique({
    where: { id: leadId },
    select: { id: true, sellerId: true, status: true },
  });
  // Mesma resposta para "não existe" e "não é seu": a existência do cadastro
  // de um negócio real não é informação pública dentro do sistema.
  if (!lead || !canDecideLead(actor, lead)) return actionError(WHOLESALE_DENIED_MSG);

  // `toStatus` não-textual chega como "" e cai em "Status inválido.", nunca
  // numa exceção.
  const toStatusRaw = asText(input.toStatus) ?? "";
  const entrada = {
    toStatus: toStatusRaw,
    rejectionCode: asText(input.rejectionCode),
    cautionReason: asText(input.cautionReason),
  };
  // UMA passada, e aqui fora.
  //
  // Havia uma segunda conferência dentro da transação enquanto COMPROU era
  // status: ele era a única transição com ORIGEM restrita (só de APROVADO), e
  // essa regra tinha de ver o status que a escrita ia sobrescrever, não o lido
  // antes. Com a compra em eixo próprio (30/10/2026) nenhuma regra de
  // `resolveDecision` depende mais do status atual — ela é função apenas da
  // entrada —, então reconferir dentro da transação devolveria exatamente este
  // resultado. A leitura de `atual` CONTINUA lá dentro, porque dela saem o
  // `fromStatus` do diário e o `customerId`.
  const decisao = resolveDecision(entrada);
  if ("error" in decisao) return actionError(decisao.error);

  // Só chega aqui um status que `resolveDecision` reconheceu.
  const toStatus = toStatusRaw as WholesaleLeadStatus;

  const gravou = await prisma.$transaction(async (tx) => {
    // O fromStatus do diário tem de ser o status que REALMENTE precedeu esta
    // mudança. Lido fora da transação, ele pode já ter sido superado por uma
    // decisão concorrente (a vendedora dona e a Gestão têm acesso ao mesmo
    // cadastro), e o par fromStatus->toStatus é justamente o que a Gestão
    // analisa depois. Ler aqui dentro mantém o par verdadeiro. O isolamento
    // padrão é read-committed: isto estreita a janela à duração da própria
    // transação, não a elimina; o que fica garantido é que update e evento
    // concordam entre si e com uma única leitura. (Sem FOR UPDATE de
    // propósito: duas pessoas internas não justificam travas.)
    const atual = await tx.wholesaleLead.findUnique({
      where: { id: lead.id },
      // `customerId` e os campos da candidata entram porque aprovar CADASTRA a
      // lojista (28/10/2026), e o cadastro sai destas respostas.
      select: {
        status: true,
        customerId: true,
        contactName: true,
        city: true,
        state: true,
        phone: true,
        email: true,
        cnpj: true,
      },
    });
    // A linha sumiu entre a checagem de permissão e a transação: não grava nada.
    if (!atual) return false;

    // O CADASTRO DA LOJISTA, quando ela passa a ser cliente.
    //
    // Só em APROVADO: com a compra fora do eixo do status, aprovar é o único
    // momento em que a candidatura passa a ser cliente. `customerId` já
    // preenchido não é tocado — o cadastro é criado uma vez.
    const customerId =
      toStatus === "APROVADO" && !atual.customerId
        ? await cadastrarClienteDaCandidatura(tx, atual)
        : null;

    await tx.wholesaleLead.update({
      where: { id: lead.id },
      data: {
        status: toStatus,
        rejectionCode: decisao.rejectionCode,
        cautionReason: decisao.cautionReason
          ? limitText(decisao.cautionReason, MAX_CAUTION)
          : null,
        // Só escreve quando há cadastro novo: `undefined` em Prisma não altera
        // a coluna, e `null` APAGARIA o vínculo de quem já o tem.
        ...(customerId ? { customerId } : {}),
        decidedById: actor.userId,
        decidedAt: new Date(),
      },
    });
    await tx.wholesaleLeadEvent.create({
      data: {
        leadId: lead.id,
        fromStatus: atual.status,
        toStatus,
        rejectionCode: decisao.rejectionCode,
        note: limitText(asText(input.note), MAX_NOTE),
        actorId: actor.userId,
      },
    });
    return true;
  });
  // O ator já passou por canDecideLead para este lead: dizer "sem permissão"
  // seria falso. A verdade é que o registro sumiu, e não há o que esconder de
  // quem já está autorizado a vê-lo.
  if (!gravou) return actionError("Candidatura não encontrada.");

  revalidatePath("/vendas/analise-clientes");
  return actionOk({ status: toStatus });
}

/**
 * "Auxiliar Responsável": texto livre (decisão 19), editável em qualquer
 * status e nunca obrigatória (decisão 34). Gravada em maiúsculas porque a
 * planilha pede exibição em maiúsculas — normalizar na gravação evita que a
 * mesma pessoa apareça em duas caixas diferentes na lista.
 */
export async function setAssistantName(input: {
  leadId: string;
  assistantName: string;
}): Promise<ActionResult<{ assistantName: string }>> {
  const actor = await atorAtual();
  if (!actor || !canUseWholesaleTool(actor)) return actionError(WHOLESALE_DENIED_MSG);

  const leadId = asText(input.leadId);
  if (!leadId) return actionError(WHOLESALE_DENIED_MSG);

  const lead = await prisma.wholesaleLead.findUnique({
    where: { id: leadId },
    select: { id: true, sellerId: true },
  });
  if (!lead || !canDecideLead(actor, lead)) return actionError(WHOLESALE_DENIED_MSG);

  // `limitText` devolve `string | null`; "" (vazio ou não-texto) limpa o campo.
  const nome =
    limitText(asText(input.assistantName)?.trim().toUpperCase(), MAX_ASSISTANT) ?? "";
  await prisma.wholesaleLead.update({
    where: { id: lead.id },
    data: { assistantName: nome || null },
  });

  revalidatePath("/vendas/analise-clientes");
  return actionOk({ assistantName: nome });
}

/**
 * O EIXO DE COMPRA de uma candidatura aprovada: Cadência, Comprou, Não Comprou.
 *
 * Mesma ordem de `decideLead`, pelo mesmo motivo de segurança: permissão
 * primeiro, invariante depois. Invertida, "Só uma candidatura aprovada tem
 * estado de compra." contaria a quem não pode ver o lead que ele existe e que
 * não foi aprovado.
 *
 * GRAVA EVENTO, e por isso update e insert vivem na MESMA transação: isto é uma
 * decisão comercial sobre uma lojista real, e o diário é o que a torna
 * auditável em vez de silenciosa. É também o que permite distinguir depois a
 * compra que a reconciliação encontrou (sem ator) da que alguém marcou à mão.
 *
 * Diferente de `decideLead` em um ponto: aqui a conferência de invariante VALE
 * dentro da transação, porque `resolvePurchase` depende do `status` — e entre a
 * leitura de fora e a escrita a candidatura pode ter sido reprovada por outra
 * pessoa (a vendedora dona e a Gestão têm o mesmo acesso). Sem ela, "Comprou"
 * entraria numa reprovada.
 */
export async function setLeadPurchase(input: {
  leadId: string;
  purchaseState: string;
}): Promise<ActionResult<{ purchaseState: PurchaseState }>> {
  const actor = await atorAtual();
  if (!actor || !canUseWholesaleTool(actor)) return actionError(WHOLESALE_DENIED_MSG);

  const leadId = asText(input.leadId);
  if (!leadId) return actionError(WHOLESALE_DENIED_MSG);

  const lead = await prisma.wholesaleLead.findUnique({
    where: { id: leadId },
    select: { id: true, sellerId: true, status: true },
  });
  if (!lead || !canDecideLead(actor, lead)) return actionError(WHOLESALE_DENIED_MSG);

  // Não-textual chega como "" e cai em "Estado de compra inválido.", nunca numa
  // exceção. Mesmo limite de confiança de `decideLead`.
  const pedido = asText(input.purchaseState) ?? "";
  const previa = resolvePurchase({ purchaseState: pedido, status: lead.status });
  if ("error" in previa) return actionError(previa.error);

  const gravou = await prisma.$transaction(async (tx) => {
    const atual = await tx.wholesaleLead.findUnique({
      where: { id: lead.id },
      select: { status: true, purchaseState: true },
    });
    // A linha sumiu entre a checagem de permissão e a transação.
    if (!atual) return false;

    // A conferência que VALE, com o status que a escrita vai usar.
    const decidido = resolvePurchase({ purchaseState: pedido, status: atual.status });
    if ("error" in decidido) return decidido.error;

    // ESTADO IGUAL NÃO GRAVA NADA. Mesmo motivo do `decisaoMudou` no modal:
    // chamar isto sem mudança encheria o diário de linhas
    // "CADENCIA -> CADENCIA", e um diário cheio de não-eventos é um diário que
    // ninguém consegue ler.
    if (atual.purchaseState === decidido.purchaseState) return true;

    await tx.wholesaleLead.update({
      where: { id: lead.id },
      data: { purchaseState: decidido.purchaseState },
    });
    await tx.wholesaleLeadEvent.create({
      data: {
        leadId: lead.id,
        // Evento de COMPRA: o par de status fica nulo, como o CHECK
        // `evento_e_status_ou_compra` exige.
        fromPurchase: atual.purchaseState,
        toPurchase: decidido.purchaseState,
        actorId: actor.userId,
      },
    });
    return true;
  });
  if (typeof gravou === "string") return actionError(gravou);
  if (!gravou) return actionError("Candidatura não encontrada.");

  revalidatePath("/vendas/analise-clientes");
  return actionOk({ purchaseState: previa.purchaseState });
}

/**
 * A CLIENTE CONFIRMOU A APRESENTAÇÃO?
 *
 * A regra é do dono: "o agendamento precisa ser confirmado para que o número
 * no card seja atualizado". O número é o KPI "Confirmadas" da Análise de
 * Clientes, e a marca ao lado da data na coluna "Agendou" — os dois já liam
 * `presentationConfirmed` desde 02/12/2026, e nada o escrevia. Ficavam em zero
 * para sempre.
 *
 * QUEM CONFIRMA é quem fala com a lojista: a vendedora dona da candidatura,
 * pela ficha da apresentação na Agenda de Tarefas, ou a Gestão. É o mesmo
 * `canDecideLead` de `setLeadPurchase`, e não uma regra nova — quem pode
 * decidir a candidatura pode dizer se a apresentação dela se confirmou.
 *
 * SEM APRESENTAÇÃO MARCADA NÃO HÁ O QUE CONFIRMAR. Sem esta recusa, um lead
 * sem `presentationAt` ganharia `presentationConfirmed = true` e sumiria da
 * tela: `rotuloDeAgendamento` só mostra a marca quando há data, então o KPI
 * contaria uma confirmação que a analista não consegue ver em lugar nenhum.
 *
 * NÃO GRAVA EVENTO, ao contrário de `decideLead` e `setLeadPurchase`. O CHECK
 * `evento_e_status_ou_compra` aceita só par de status OU par de compra; um
 * terceiro tipo de evento exigiria migração de coluna e de CHECK, e ninguém
 * pediu diário desta resposta. Quando pedirem, é aqui e lá.
 */
export async function setPresentationConfirmed(input: {
  leadId: string;
  confirmed: boolean;
}): Promise<ActionResult<{ confirmed: boolean }>> {
  const actor = await atorAtual();
  if (!actor || !canUseWholesaleTool(actor)) return actionError(WHOLESALE_DENIED_MSG);

  const leadId = asText(input?.leadId);
  if (!leadId) return actionError(WHOLESALE_DENIED_MSG);

  // Mesmo limite de confiança de `asText`, para o booleano: o que chega é o
  // que o navegador mandou, e `"false"` (texto) é verdadeiro em JavaScript —
  // gravaria "confirmada" em cima de um clique em "Não".
  if (typeof input.confirmed !== "boolean") return actionError("Resposta inválida.");

  const lead = await prisma.wholesaleLead.findUnique({
    where: { id: leadId },
    select: { id: true, sellerId: true, presentationAt: true },
  });
  if (!lead || !canDecideLead(actor, lead)) return actionError(WHOLESALE_DENIED_MSG);
  if (!lead.presentationAt) {
    return actionError("Esta candidatura não tem apresentação marcada.");
  }

  await prisma.wholesaleLead.update({
    where: { id: lead.id },
    data: { presentationConfirmed: input.confirmed },
  });

  // As DUAS telas: o KPI e a coluna "Agendou" ficam na Análise de Clientes, e
  // a resposta foi dada na ficha da Agenda.
  revalidatePath("/vendas/analise-clientes");
  revalidatePath("/vendas/tarefas");
  return actionOk({ confirmed: input.confirmed });
}

/**
 * EXCLUSÃO DE UMA CANDIDATURA — só a GESTÃO, e não volta atrás.
 *
 * Por que só a Gestão: apagar remove as 18 respostas, as duas fotos e o
 * diário de decisões. A vendedora dona pode DECIDIR a candidatura dela; apagar
 * o registro de uma decisão é outra ordem de poder, e `canUseWholesaleTool`
 * sozinho não a separa — por isso o papel é conferido aqui, explicitamente, e
 * não só escondendo o botão na tela.
 *
 * É a mesma rotina do expurgo de 90 dias (`apagarCandidatura`): a foto sai
 * antes da linha, e o diário sai junto. Escrever a exclusão de novo aqui
 * criaria duas versões de uma regra de LGPD.
 *
 * SEM registro do que foi apagado. Um "diário da exclusão" guardando nome e
 * CNPJ de quem foi apagado desfaria o próprio apagamento — a candidata pediu
 * para sumir e sobraria uma linha dizendo quem ela era. Quem apagou fica no
 * log do servidor, não numa tabela de dado pessoal.
 */
export async function deleteLead(input: { leadId: string }): Promise<ActionResult<void>> {
  const actor = await atorAtual();
  if (!actor || !canUseWholesaleTool(actor) || actor.role !== "GESTAO") {
    return actionError(WHOLESALE_DENIED_MSG);
  }

  const leadId = asText(input?.leadId);
  if (!leadId) return actionError(WHOLESALE_DENIED_MSG);

  const lead = await prisma.wholesaleLead.findUnique({
    where: { id: leadId },
    select: { id: true, instagramImagePath: true, storeImagePath: true },
  });
  // Mesma resposta de "não existe": idempotente de propósito, dois cliques no
  // botão não produzem um erro assustador no segundo.
  if (!lead) return actionOk(undefined);

  try {
    await apagarCandidatura(lead);
  } catch {
    return actionError("Não foi possível excluir o cadastro. Tente de novo.");
  }

  revalidatePath("/vendas/analise-clientes");
  return actionOk(undefined);
}

/**
 * A GESTÃO TROCA A DONA DE UMA CANDIDATURA — e a candidatura sai do rodízio.
 *
 * `assignLeadSeller` existiu e saiu em 17/10/2026: o rodízio desfazia no dia
 * seguinte a atribuição que a Gestão tinha acabado de fazer. É por isso que
 * esta action **zera `rodizioIndice`**, e não é regra nova — o schema já
 * define `rodizioIndice = NULL` como "veio pelo link de uma vendedora, dona
 * fixa". Atribuição manual é dona fixa. Sem esta linha a troca dura um dia e a
 * Gestão volta a ver a candidatura com outra pessoa, sem ninguém ter mexido.
 *
 * shortcut: o pino é para sempre — se a dona escolhida à mão sair da equipe, a
 * candidatura sem apresentação não volta ao rodízio e fica sem ninguém
 * trabalhando nela até alguém notar (desativada, só ela a vê e ela não está
 * mais lá; excluída, cai em "Aguardando decisão, sem vendedora", que não abre
 * ficha). A recuperação hoje é manual, por esta mesma action. Upgrade: ao
 * desativar ou excluir uma vendedora, devolver ao rodízio as candidaturas dela
 * com `decidedAt` e `presentationAt` nulos.
 *
 * O CARD DA APRESENTAÇÃO VAI JUNTO, na mesma transação. Lead de uma vendedora
 * com o compromisso na agenda de outra é exatamente o defeito que o rodízio já
 * produziu uma vez: a dona do card perdia a candidatura da fila dela e recebia
 * "sem permissão" ao confirmar a apresentação. Separar as duas escritas em duas
 * transações recria isso na janela entre elas.
 *
 * POR QUE SÓ A GESTÃO (`canChangeLeadSeller`, e não `canDecideLead`): decidir é
 * o trabalho da vendedora, trocar a dona redistribui trabalho e comissão entre
 * duas pessoas.
 */
export async function setLeadSeller(input: {
  leadId: string;
  sellerId: string;
}): Promise<ActionResult<{ sellerName: string }>> {
  const actor = await atorAtual();
  if (!actor || !canChangeLeadSeller(actor)) return actionError(WHOLESALE_DENIED_MSG);

  const leadId = asText(input?.leadId);
  const sellerId = asText(input?.sellerId);
  if (!leadId || !sellerId) return actionError(WHOLESALE_DENIED_MSG);

  const lead = await prisma.wholesaleLead.findUnique({
    where: { id: leadId },
    select: { id: true, sellerId: true },
  });
  // Indistinguível entre "não existe" e "não pode": a mesma resposta das outras
  // actions, para não contar a existência do lead a quem não o alcança.
  if (!lead) return actionError(WHOLESALE_DENIED_MSG);

  // A vendedora destino é RELIDA DO BANCO. A lista da tela é conveniência; esta
  // action é a autoridade, e `active: true` aqui é o que impede atribuir a
  // alguém que saiu da equipe — a tela mostra inativas de propósito, para o
  // filtro achar candidatura de quem já foi.
  const destino = await prisma.user.findFirst({
    where: { id: sellerId, role: "VENDAS", salesModel: "ATACADO", active: true },
    select: { id: true, name: true },
  });
  if (!destino) return actionError("Escolha uma vendedora de Atacado ativa.");

  // Dona igual à atual não grava nada: mesmo motivo do estado de compra
  // inalterado em `setLeadPurchase` — diário cheio de não-eventos é diário que
  // ninguém lê.
  if (lead.sellerId === destino.id) return actionOk({ sellerName: destino.name });

  try {
    await prisma.$transaction(async (tx) => {
      // `updateMany` com `sellerId` NO WHERE, e não `update` por id: a dona foi
      // lida fora da transação, e `reconciliarRodizio` escreve `sellerId` a
      // cada leitura de lista, de qualquer pessoa. Se ela virar a dona nessa
      // janela, um `update` por id gravaria a troca certa e o evento diria que
      // a candidatura saiu das mãos de alguém que nunca a teve — mentira na
      // única tabela que existe para responder "quem tirou esse lead de mim".
      // Com a condição no `where` o `updateMany` não casa, nada muda, e a
      // contagem zero cai no `throw` abaixo, que a Gestão lê como "tente de
      // novo" — e na segunda vez ela vê a dona atual.
      //
      // Contagem zero também cobre a candidatura APAGADA nessa mesma janela
      // (outra aba, `deleteLead`). A frase fica imprecisa e o desfecho certo:
      // nada é gravado, e reabrir a ficha mostra que ela não existe mais.
      // Distinguir os dois casos custaria outra consulta para trocar uma
      // mensagem que termina no mesmo lugar.
      const trocados = await tx.wholesaleLead.updateMany({
        where: { id: lead.id, sellerId: lead.sellerId },
        data: { sellerId: destino.id, rodizioIndice: null },
      });
      if (trocados.count === 0) throw new Error(DONA_MUDOU);
      await tx.dailyTask.updateMany({
        where: { leadId: lead.id },
        data: { userId: destino.id },
      });
      await tx.wholesaleLeadEvent.create({
        data: {
          leadId: lead.id,
          fromSeller: lead.sellerId,
          toSeller: destino.id,
          actorId: actor.userId,
        },
      });
    });
  } catch (err) {
    // O índice único parcial `apresentacao_slot_unico` (userId, scheduledOn,
    // startTime) derruba a transação quando a vendedora destino já tem uma
    // apresentação naquele horário. Deixar estourar viraria um 500 opaco no
    // lugar da única informação que resolve o problema de quem está na tela.
    //
    // P2002 conferido, e não `catch` cego: qualquer outra falha (banco fora,
    // deadlock) ganhando esta mensagem mandaria a Gestão procurar um conflito
    // de horário que não existe.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return actionError("Esta vendedora já tem uma apresentação neste horário.");
    }
    if (err instanceof Error && err.message === DONA_MUDOU) {
      return actionError("A vendedora desta candidatura mudou. Abra a ficha de novo.");
    }
    // Esta também é a saída de P2028 (timeout da transação interativa, 5s de
    // padrão do Prisma) e P2034 (conflito de escrita) — classes que a forma em
    // array não tinha, e o preço de poder conferir `trocados.count` no meio.
    // "Tente de novo" é honesto para as três.
    return actionError("Não foi possível trocar a vendedora. Tente de novo.");
  }

  // As DUAS telas: a dona muda na Análise de Clientes e o card muda de agenda.
  revalidatePath("/vendas/analise-clientes");
  revalidatePath("/vendas/tarefas");
  return actionOk({ sellerName: destino.name });
}
