"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRoleAction } from "@/lib/auth";
import { actionOk, actionError, type ActionResult } from "@/types/action";
import { createTaskSchema, updateTaskSchema, moveTaskSchema } from "@/lib/validations/task";
import { chaveDoDia, instanteDoDia } from "@/lib/agenda";
import { cardFoiCensurado, apresentacaoPerdeuOHorario } from "@/lib/wholesale-presentation";
import { atorDeUsuario } from "@/lib/wholesale-actor";
import { Prisma } from "@prisma/client";

const TASKS_PATH = "/vendas/tarefas";

/**
 * A chave "AAAA-MM-DD" virada instante, ou `null` se o dia não existe.
 *
 * O regex do schema aceita "2026-02-31", que tem a forma certa e não é um dia.
 * `instanteDoDia` o converteria em 03/03 sem reclamar — a tarefa iria parar
 * numa célula que a pessoa não escolheu. A ida e volta pela chave é o que
 * denuncia: 31/02 volta como 03/03 e não casa com o que entrou.
 */
function diaValido(chave: string): Date | null {
  const quando = instanteDoDia(chave);
  if (Number.isNaN(quando.getTime())) return null;
  return chaveDoDia(quando) === chave ? quando : null;
}

const DIA_INVALIDO = "Dia inválido. Confira a data escolhida.";

/**
 * Verifica se o usuario da sessao pode mexer na tarefa alvo.
 * - GESTAO: pode tudo.
 * - VENDAS: apenas as PROPRIAS tarefas.
 * Retorna a tarefa (se existir e permitida) ou null.
 */
async function getOwnedTask(taskId: string, userId: string, role: string) {
  const task = await prisma.dailyTask.findUnique({ where: { id: taskId } });
  if (!task) return null;
  if (role !== "GESTAO" && task.userId !== userId) return null;
  return task;
}

/** Cria uma tarefa diaria para a vendedora logada (ou Gestao para si). */
export async function createTask(raw: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const session = await requireRoleAction(["VENDAS", "GESTAO"]);
    const parsed = createTaskSchema.safeParse(raw);
    if (!parsed.success) {
      return actionError("Dados inválidos.", parsed.error.flatten().fieldErrors);
    }
    const d = parsed.data;
    const scheduledOn = diaValido(d.scheduledOn);
    if (!scheduledOn) return actionError(DIA_INVALIDO);

    // Nova tarefa entra no topo da coluna "A Fazer" (menor position).
    const min = await prisma.dailyTask.aggregate({
      where: { userId: session.userId, status: "A_FAZER" },
      _min: { position: true },
    });
    const position = (min._min.position ?? 0) - 1;

    const task = await prisma.dailyTask.create({
      data: {
        userId: session.userId,
        title: d.title,
        scheduledOn,
        startTime: d.startTime,
        endTime: d.endTime,
        category: d.category,
        notes: d.notes,
        status: "A_FAZER",
        position,
      },
      select: { id: true },
    });
    revalidatePath(TASKS_PATH);
    return actionOk(task);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao criar tarefa.");
  }
}

/** Edita os campos de uma tarefa existente (dona ou Gestao). */
export async function updateTask(raw: unknown): Promise<ActionResult<void>> {
  try {
    const session = await requireRoleAction(["VENDAS", "GESTAO"]);
    const parsed = updateTaskSchema.safeParse(raw);
    if (!parsed.success) {
      return actionError("Dados inválidos.", parsed.error.flatten().fieldErrors);
    }
    const d = parsed.data;
    const owned = await getOwnedTask(d.id, session.userId, session.role);
    if (!owned) return actionError("Tarefa não encontrada ou sem permissão.");
    const scheduledOn = diaValido(d.scheduledOn);
    if (!scheduledOn) return actionError(DIA_INVALIDO);

    // QUEM LEU O CARD CENSURADO NÃO ESCREVE TÍTULO NEM NOTAS.
    //
    // O card de uma candidatura leva o nome da lojista no título e o WhatsApp
    // dela nas notas, e a agenda os esconde de quem não é da ferramenta de
    // atacado. Mas o formulário da ficha é semeado com o que a TELA mostra:
    // sem esta guarda, um clique em Salvar gravava o título neutro e a nota
    // vazia POR CIMA do nome e do telefone — para todo mundo, inclusive para a
    // Gestão e para a próxima dona, e sem volta.
    //
    // O perfil que chega aqui é VENDAS com `salesModel` fora de ATACADO: o
    // FINANCEIRO já para em `requireRoleAction`. Remarcar o dia, a hora e a
    // categoria continua permitido — o compromisso é dela; o que ela não pode
    // é reescrever o que não lhe foi mostrado.
    // A DICA DO CLIENTE entra por OU, e nunca por E: ela só acrescenta veto.
    // O veto do servidor olha o estado de AGORA, e o payload foi semeado com o
    // que a tela mostrava ANTES — se a Gestão move a vendedora para Atacado
    // nesse meio, o Salvar seguinte passaria a guarda e gravaria o título
    // neutro por cima do nome da lojista. A dica viaja com o payload que foi
    // semeado censurado, então ela não tem esse buraco de tempo. Aceitá-la sem
    // conferir é seguro por ser monotônica: quem a manda só perde a própria
    // edição.
    const deCandidatura = owned.leadId !== null;
    // `atorDeUsuario` só é consultado quando o card É de candidatura: a tarefa
    // manual, que é a maioria, não paga uma consulta para chegar no mesmo
    // `false`.
    const naFerramenta = deCandidatura && (await atorDeUsuario(session.userId)) !== null;
    const censurado = d.censurado === true || cardFoiCensurado(deCandidatura, naFerramenta);

    // Recusado ANTES da escrita, e não corrigido calado: a pessoa apagou o
    // campo de propósito e precisa saber que não foi gravado. Ver a regra.
    if (apresentacaoPerdeuOHorario(deCandidatura, d.startTime)) {
      return actionError("Uma apresentação precisa de horário. Troque a hora, não a apague.");
    }

    await prisma.dailyTask.update({
      where: { id: d.id },
      data: {
        title: censurado ? undefined : d.title,
        // REMARCAR é editar o dia: é por aqui que a tarefa muda de célula.
        // Não há arrastar no calendário (ver a nota em `agenda-client.tsx`).
        scheduledOn,
        startTime: d.startTime,
        endTime: d.endTime,
        category: d.category,
        notes: censurado ? undefined : d.notes,
      },
    });
    revalidatePath(TASKS_PATH);
    return actionOk(undefined);
  } catch (err) {
    // REMARCAR É A AÇÃO QUE ESTA TELA PEDE de quem tem o card censurado — o
    // aviso diz "o dia, a hora e a categoria continuam seus" —, e remarcar é
    // justamente o que bate no índice único parcial `apresentacao_slot_unico`
    // (userId, scheduledOn, startTime) quando ela já tem outra apresentação
    // naquele horário. Sem este braço, o `err.message` do Prisma ia inteiro
    // para o `<p>` do modal: várias linhas, um caminho absoluto do servidor e
    // nenhuma pista de que o problema é o horário estar ocupado. Mesmo
    // tratamento que `setLeadSeller` dá ao mesmo índice.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return actionError("Já existe uma apresentação neste dia e horário para esta vendedora.");
    }
    return actionError(err instanceof Error ? err.message : "Erro ao editar tarefa.");
  }
}

/** Move a tarefa para outra coluna (A_FAZER / FAZENDO / CONCLUIDA). */
export async function moveTask(raw: unknown): Promise<ActionResult<void>> {
  try {
    const session = await requireRoleAction(["VENDAS", "GESTAO"]);
    const parsed = moveTaskSchema.safeParse(raw);
    if (!parsed.success) return actionError("Dados inválidos.");
    const { id, status } = parsed.data;

    const owned = await getOwnedTask(id, session.userId, session.role);
    if (!owned) return actionError("Tarefa não encontrada ou sem permissão.");

    // Entra no topo da coluna destino (menor position).
    const min = await prisma.dailyTask.aggregate({
      where: { userId: owned.userId, status },
      _min: { position: true },
    });
    const position = (min._min.position ?? 0) - 1;

    await prisma.dailyTask.update({ where: { id }, data: { status, position } });
    revalidatePath(TASKS_PATH);
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao mover tarefa.");
  }
}

/** Exclui uma tarefa (dona ou Gestao). */
export async function deleteTask(id: string): Promise<ActionResult<void>> {
  try {
    const session = await requireRoleAction(["VENDAS", "GESTAO"]);
    const owned = await getOwnedTask(id, session.userId, session.role);
    if (!owned) return actionError("Tarefa não encontrada ou sem permissão.");

    await prisma.dailyTask.delete({ where: { id } });
    revalidatePath(TASKS_PATH);
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao excluir tarefa.");
  }
}
