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
 * A ordem aqui é parte da segurança: permissão primeiro, invariante depois.
 * Invertida, "Escolha o motivo da reprovação." conta pra quem não pode ver o
 * lead que ele existe e em que estado está.
 *
 * Mudar um veredito já dado é permitido (decisão 33) e sempre grava evento. A
 * Gestão precisa poder corrigir triagem errada, e o diário é o que torna a
 * correção auditável em vez de calada. Por isso o update e o insert do evento
 * vivem na mesma transação: sem evento, sem mudança.
 *
 * Este é o limite de confiança. Os argumentos são tipados em TypeScript, mas
 * isso só vale pra quem compila. Em tempo de execução chega o que o navegador
 * mandou, e um cliente pode mandar rejectionCode: 11 ou um objeto. Um TypeError
 * vindo de .trim() num número viraria um 500 opaco no lugar da mensagem precisa
 * em pt-BR. Por isso todo valor textual passa por asText antes de tocar
 * qualquer regra, e nada daqui pra dentro supõe o tipo.
 */

/** Marca interna: a dona mudou entre a leitura e a escrita. Nunca vai à tela. */
const DONA_MUDOU = "wholesale/dona-mudou";

const MAX_CAUTION = 500;
const MAX_NOTE = 500;
const MAX_ASSISTANT = 120;

/**
 * Só texto atravessa o limite de confiança. Qualquer outra coisa (número,
 * objeto, array, undefined) vira null, que as regras puras já tratam como
 * "campo ausente" e respondem com a mensagem de validação certa.
 */
const asText = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * Ator vindo da sessão, relido do banco. Papel e escopo de venda podem ter
 * mudado desde que o cookie foi emitido, e cookie não é fonte de verdade pra
 * autorização.
 *
 * Devolve null em vez de lançar quando o usuário da sessão não existe mais ou
 * foi desativado. Um throw numa Server Action vira 500 genérico no navegador, e
 * este é um caso de negação como qualquer outro: as três actions respondem com
 * WHOLESALE_DENIED_MSG.
 *
 * requireRoleAction é chamado sem lista de perfis de propósito. Com lista, um
 * FINANCEIRO levaria um throw ("Sem permissao") em vez da mensagem de negação.
 * Quem decide o perfil é canUseWholesaleTool, que já exclui os perfis fora da
 * ferramenta (decisão 17). A falta de sessão continua lançando, como em toda
 * action da casa, e o proxy barra isso antes.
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

  // leadId que não é texto recebe a mesma resposta de "lead inexistente".
  const leadId = asText(input.leadId);
  if (!leadId) return actionError(WHOLESALE_DENIED_MSG);

  const lead = await prisma.wholesaleLead.findUnique({
    where: { id: leadId },
    select: { id: true, sellerId: true, status: true },
  });
  // Mesma resposta pra "não existe" e "não é seu". A existência do cadastro de
  // um negócio real não é informação pública dentro do sistema.
  if (!lead || !canDecideLead(actor, lead)) return actionError(WHOLESALE_DENIED_MSG);

  // toStatus não-textual chega como "" e cai em "Status inválido.", nunca numa
  // exceção.
  const toStatusRaw = asText(input.toStatus) ?? "";
  const entrada = {
    toStatus: toStatusRaw,
    rejectionCode: asText(input.rejectionCode),
    cautionReason: asText(input.cautionReason),
  };
  // Uma passada, e aqui fora.
  //
  // Tinha uma segunda conferência dentro da transação enquanto COMPROU era
  // status: ele era a única transição com origem restrita (só de APROVADO), e
  // essa regra precisava ver o status que a escrita ia sobrescrever, não o lido
  // antes. Com a compra em eixo próprio, desde 30/10/2026, nenhuma regra do
  // resolveDecision depende mais do status atual (ela é função só da entrada),
  // então reconferir dentro da transação devolveria exatamente este resultado. A
  // leitura do atual continua lá dentro, porque dela saem o fromStatus do diário
  // e o customerId.
  const decisao = resolveDecision(entrada);
  if ("error" in decisao) return actionError(decisao.error);

  // Só chega aqui um status que o resolveDecision reconheceu.
  const toStatus = toStatusRaw as WholesaleLeadStatus;

  const gravou = await prisma.$transaction(async (tx) => {
    // O fromStatus do diário tem que ser o status que de fato veio antes desta
    // mudança. Lido fora da transação, ele pode já ter sido superado por uma
    // decisão concorrente (a vendedora dona e a Gestão têm acesso ao mesmo
    // cadastro), e o par fromStatus para toStatus é justamente o que a Gestão
    // analisa depois. Ler aqui dentro mantém o par verdadeiro. O isolamento
    // padrão é read-committed, então isto estreita a janela à duração da própria
    // transação e não a elimina. O que fica garantido é que update e evento
    // concordam entre si e com uma leitura só. Sem FOR UPDATE de propósito:
    // duas pessoas internas não justificam trava.
    const atual = await tx.wholesaleLead.findUnique({
      where: { id: lead.id },
      // customerId e os campos da candidata entram porque aprovar cadastra a
      // lojista, desde 28/10/2026, e o cadastro sai destas respostas.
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
    // A linha sumiu entre a checagem de permissão e a transação, então não
    // grava nada.
    if (!atual) return false;

    // O cadastro da lojista, quando ela passa a ser cliente.
    //
    // Só em APROVADO. Com a compra fora do eixo do status, aprovar é o único
    // momento em que a candidatura passa a ser cliente. customerId já preenchido
    // não é tocado: o cadastro é criado uma vez.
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
        // Só escreve quando tem cadastro novo. undefined no Prisma não altera
        // a coluna, e null apagaria o vínculo de quem já tem.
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
  // O ator já passou pelo canDecideLead pra este lead, então dizer "sem
  // permissão" seria mentira. A verdade é que o registro sumiu, e não tem o que
  // esconder de quem já está autorizado a ver.
  if (!gravou) return actionError("Candidatura não encontrada.");

  revalidatePath("/vendas/analise-clientes");
  return actionOk({ status: toStatus });
}

/**
 * "Auxiliar Responsável": texto livre (decisão 19), editável em qualquer status
 * e nunca obrigatória (decisão 34). Gravada em maiúsculas porque a planilha
 * pede exibição em maiúsculas. Normalizar na gravação evita que a mesma pessoa
 * apareça em duas caixas diferentes na lista.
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

  // limitText devolve string ou null. Vazio ou não-texto limpa o campo.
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
 * O eixo de compra de uma candidatura aprovada: Cadência, Comprou, Não Comprou.
 *
 * Mesma ordem do decideLead, pelo mesmo motivo de segurança: permissão
 * primeiro, invariante depois. Invertida, "Só uma candidatura aprovada tem
 * estado de compra." conta pra quem não pode ver o lead que ele existe e que
 * não foi aprovado.
 *
 * Grava evento, e por isso update e insert vivem na mesma transação. Isto é
 * decisão comercial sobre uma lojista real, e o diário é o que a torna auditável
 * em vez de calada. É também o que permite distinguir depois a compra que a
 * reconciliação encontrou (sem ator) da que alguém marcou à mão.
 *
 * Difere do decideLead num ponto: aqui a conferência de invariante vale dentro
 * da transação, porque o resolvePurchase depende do status, e entre a leitura de
 * fora e a escrita a candidatura pode ter sido reprovada por outra pessoa (a
 * vendedora dona e a Gestão têm o mesmo acesso). Sem ela, "Comprou" entraria
 * numa reprovada.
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
  // exceção. Mesmo limite de confiança do decideLead.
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

    // A conferência que vale, com o status que a escrita vai usar.
    const decidido = resolvePurchase({ purchaseState: pedido, status: atual.status });
    if ("error" in decidido) return decidido.error;

    // Estado igual não grava nada. Mesmo motivo do decisaoMudou no modal:
    // chamar isto sem mudança encheria o diário de linhas
    // "CADENCIA -> CADENCIA", e diário cheio de não-evento é diário que ninguém
    // consegue ler.
    if (atual.purchaseState === decidido.purchaseState) return true;

    await tx.wholesaleLead.update({
      where: { id: lead.id },
      data: { purchaseState: decidido.purchaseState },
    });
    await tx.wholesaleLeadEvent.create({
      data: {
        leadId: lead.id,
        // Evento de compra: o par de status fica nulo, como o CHECK
        // evento_e_status_ou_compra exige.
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
 * A cliente confirmou a apresentação?
 *
 * A regra é do dono: "o agendamento precisa ser confirmado para que o número no
 * card seja atualizado". O número é o KPI "Confirmadas" da Análise de Clientes,
 * e a marca ao lado da data na coluna "Agendou". Os dois já liam
 * presentationConfirmed desde 02/12/2026, e nada escrevia nessa coluna. Ficavam
 * em zero pra sempre.
 *
 * Quem confirma é quem fala com a lojista: a vendedora dona da candidatura,
 * pela ficha da apresentação na agenda, ou a Gestão. É o mesmo canDecideLead do
 * setLeadPurchase, não é regra nova. Quem pode decidir a candidatura pode dizer
 * se a apresentação dela se confirmou.
 *
 * Sem apresentação marcada não tem o que confirmar. Sem esta recusa, um lead sem
 * presentationAt ganharia presentationConfirmed = true e desapareceria da tela:
 * o rotuloDeAgendamento só mostra a marca quando tem data, então o KPI contaria
 * uma confirmação que a analista não acha em lugar nenhum.
 *
 * Não grava evento, diferente do decideLead e do setLeadPurchase. O CHECK
 * evento_e_status_ou_compra aceita só par de status ou par de compra, e um
 * terceiro tipo de evento pediria migração de coluna e de CHECK. Ninguém pediu
 * diário desta resposta. Quando pedirem, é aqui e lá.
 */
export async function setPresentationConfirmed(input: {
  leadId: string;
  confirmed: boolean;
}): Promise<ActionResult<{ confirmed: boolean }>> {
  const actor = await atorAtual();
  if (!actor || !canUseWholesaleTool(actor)) return actionError(WHOLESALE_DENIED_MSG);

  const leadId = asText(input?.leadId);
  if (!leadId) return actionError(WHOLESALE_DENIED_MSG);

  // Mesmo limite de confiança do asText, agora pro booleano. O que chega é o
  // que o navegador mandou, e "false" como texto é verdadeiro em JavaScript:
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

  // As duas telas: o KPI e a coluna "Agendou" ficam na Análise de Clientes, e a
  // resposta foi dada na ficha da agenda.
  revalidatePath("/vendas/analise-clientes");
  revalidatePath("/vendas/tarefas");
  return actionOk({ confirmed: input.confirmed });
}

/**
 * Exclusão de uma candidatura. Só a Gestão, e não volta atrás.
 *
 * Por que só a Gestão: apagar remove as 18 respostas, as duas fotos e o diário
 * de decisões. A vendedora dona pode decidir a candidatura dela, mas apagar o
 * registro de uma decisão é outra ordem de poder, e canUseWholesaleTool sozinho
 * não separa as duas coisas. Por isso o papel é conferido aqui, explícito, e não
 * só escondendo o botão na tela.
 *
 * É a mesma rotina do expurgo de 90 dias (apagarCandidatura): a foto sai antes
 * da linha, e o diário sai junto. Escrever a exclusão de novo aqui criaria duas
 * versões de uma regra de LGPD.
 *
 * Sem registro do que foi apagado. Um "diário da exclusão" guardando nome e
 * CNPJ de quem foi apagado desfaz o próprio apagamento: a candidata pediu pra
 * sumir e sobraria uma linha dizendo quem ela era. Quem apagou fica no log do
 * servidor, não numa tabela de dado pessoal.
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
  // Mesma resposta de "não existe". Idempotente de propósito: dois cliques no
  // botão não geram um erro assustador no segundo.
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
 * A Gestão troca a dona de uma candidatura, e a candidatura sai do rodízio.
 *
 * O assignLeadSeller existiu e saiu em 17/10/2026, porque o rodízio desfazia no
 * dia seguinte a atribuição que a Gestão tinha acabado de fazer. É por isso que
 * esta action zera o rodizioIndice, e não é regra nova: o schema já define
 * rodizioIndice = NULL como "veio pelo link de uma vendedora, dona fixa".
 * Atribuição manual é dona fixa. Sem esta linha a troca dura um dia e a Gestão
 * volta a ver a candidatura com outra pessoa, sem ninguém ter mexido.
 *
 * shortcut: o pino é pra sempre. Se a dona escolhida à mão sair da equipe, a
 * candidatura sem apresentação não volta ao rodízio e fica sem ninguém
 * trabalhando nela até alguém notar (desativada, só ela vê e ela não está mais
 * lá; excluída, cai em "Aguardando decisão, sem vendedora", que não abre ficha).
 * A recuperação hoje é manual, por esta mesma action. Upgrade: ao desativar ou
 * excluir uma vendedora, devolver ao rodízio as candidaturas dela com decidedAt
 * e presentationAt nulos.
 *
 * O card da apresentação vai junto, na mesma transação. Lead de uma vendedora
 * com o compromisso na agenda de outra é exatamente o defeito que o rodízio já
 * produziu uma vez: a dona do card perdia a candidatura da fila dela e levava
 * "sem permissão" ao confirmar a apresentação. Separar as duas escritas em duas
 * transações recria isso na janela entre elas.
 *
 * Por que só a Gestão (canChangeLeadSeller, não canDecideLead): decidir é o
 * trabalho da vendedora, trocar a dona redistribui trabalho e comissão entre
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
  // Indistinguível entre "não existe" e "não pode", a mesma resposta das outras
  // actions, pra não contar a existência do lead a quem não alcança ele.
  if (!lead) return actionError(WHOLESALE_DENIED_MSG);

  // A vendedora destino é relida do banco. A lista da tela é conveniência, esta
  // action é a autoridade, e o active: true aqui é o que impede atribuir pra
  // alguém que saiu da equipe. A tela mostra inativas de propósito, pro filtro
  // achar candidatura de quem já foi.
  const destino = await prisma.user.findFirst({
    where: { id: sellerId, role: "VENDAS", salesModel: "ATACADO", active: true },
    select: { id: true, name: true },
  });
  if (!destino) return actionError("Escolha uma vendedora de Atacado ativa.");

  // Dona igual à atual não grava nada. Mesmo motivo do estado de compra
  // inalterado no setLeadPurchase: diário cheio de não-evento é diário que
  // ninguém lê.
  if (lead.sellerId === destino.id) return actionOk({ sellerName: destino.name });

  try {
    await prisma.$transaction(async (tx) => {
      // updateMany com sellerId no where, e não update por id. A dona foi lida
      // fora da transação, e o reconciliarRodizio escreve sellerId a cada
      // leitura de lista, de qualquer pessoa. Se ela virar a dona nessa janela,
      // um update por id gravaria a troca certa e o evento diria que a
      // candidatura saiu das mãos de alguém que nunca a teve. Seria mentira na
      // única tabela que existe pra responder "quem tirou esse lead de mim".
      // Com a condição no where o updateMany não casa, nada muda, e a contagem
      // zero cai no throw abaixo, que a Gestão lê como "tente de novo". Na
      // segunda vez ela vê a dona atual.
      //
      // Contagem zero também cobre a candidatura apagada nessa mesma janela, em
      // outra aba, pelo deleteLead. A frase fica imprecisa e o desfecho certo:
      // nada é gravado, e reabrir a ficha mostra que ela não existe mais.
      // Distinguir os dois casos custaria outra consulta pra trocar uma mensagem
      // que termina no mesmo lugar.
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
    // O índice único parcial apresentacao_slot_unico (userId, scheduledOn,
    // startTime) derruba a transação quando a vendedora destino já tem uma
    // apresentação naquele horário. Deixar estourar viraria um 500 opaco no
    // lugar da única informação que resolve o problema de quem está na tela.
    //
    // P2002 conferido, e não catch cego: qualquer outra falha (banco fora,
    // deadlock) ganhando esta mensagem manda a Gestão procurar um conflito de
    // horário que não existe.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return actionError("Esta vendedora já tem uma apresentação neste horário.");
    }
    if (err instanceof Error && err.message === DONA_MUDOU) {
      return actionError("A vendedora desta candidatura mudou. Abra a ficha de novo.");
    }
    // Esta também é a saída de P2028 (timeout da transação interativa, 5s de
    // padrão do Prisma) e P2034 (conflito de escrita). São classes que a forma
    // em array não tinha, e é o preço de poder conferir trocados.count no meio.
    // "Tente de novo" é honesto pras três.
    return actionError("Não foi possível trocar a vendedora. Tente de novo.");
  }

  // As duas telas: a dona muda na Análise de Clientes e o card muda de agenda.
  revalidatePath("/vendas/analise-clientes");
  revalidatePath("/vendas/tarefas");
  return actionOk({ sellerName: destino.name });
}
