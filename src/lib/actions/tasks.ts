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
 * Transforma "AAAA-MM-DD" em instante, ou devolve null se o dia não existir.
 *
 * O regex do schema acha "2026-02-31" lindo, porque a forma está certa. O
 * instanteDoDia converteria isso pra 03/03 sem piscar, e a tarefa ia parar numa
 * célula que ninguém escolheu. A volta pela chave é o dedo-duro: 31/02 sai como
 * 03/03 e não bate com o que entrou.
 */
function diaValido(chave: string): Date | null {
  const quando = instanteDoDia(chave);
  if (Number.isNaN(quando.getTime())) return null;
  return chaveDoDia(quando) === chave ? quando : null;
}

const DIA_INVALIDO = "Dia inválido. Confira a data escolhida.";

/**
 * Diz se a pessoa da sessão pode mexer nessa tarefa. Gestão pode tudo; vendas
 * só nas próprias. Devolve a tarefa, ou null se não existe ou não é dela.
 */
async function getOwnedTask(taskId: string, userId: string, role: string) {
  const task = await prisma.dailyTask.findUnique({ where: { id: taskId } });
  if (!task) return null;
  if (role !== "GESTAO" && task.userId !== userId) return null;
  return task;
}

/** Cria tarefa pra quem está logado. A Gestão também só cria pra si. */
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

    // Entra no topo do "A Fazer": position menor fica em cima.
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

/** Edita a tarefa. Só a dona ou a Gestão. */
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

    // Quem leu o card censurado não escreve título nem notas.
    //
    // O card de candidatura carrega o nome da lojista no título e o WhatsApp
    // dela nas notas, e a agenda esconde isso de quem está fora do atacado. Só
    // que o formulário da ficha nasce preenchido com o que a tela mostra. Sem
    // esta guarda, um Salvar inocente gravava o título neutro e a nota vazia
    // por cima do nome e do telefone, pra todo mundo, Gestão inclusive, e sem
    // desfazer. Esse bug existiu de verdade.
    //
    // Quem chega aqui é VENDAS com salesModel fora de ATACADO. O Financeiro nem
    // passa do requireRoleAction. Remarcar dia, hora e categoria continua
    // liberado: o compromisso é dela. O que ela não pode é reescrever o que
    // nunca lhe mostraram.
    //
    // A dica do cliente entra com OU, jamais com E, porque ela só soma veto. O
    // veto do servidor olha o agora; o payload foi semeado com o antes. Se a
    // Gestão mover a vendedora pro Atacado nesse intervalo, o Salvar seguinte
    // passaria pela guarda e apagaria o nome da lojista. A dica viaja junto com
    // o payload, então não tem esse buraco de tempo. Aceitá-la sem conferir é
    // seguro porque só anda pra um lado: quem mentir sabota a própria edição.
    const deCandidatura = owned.leadId !== null;
    // Só consulto o atorDeUsuario quando o card é de candidatura. A tarefa
    // manual é a maioria esmagadora e não vai pagar uma ida ao banco pra
    // chegar no mesmo false.
    const naFerramenta = deCandidatura && (await atorDeUsuario(session.userId)) !== null;
    const censurado = d.censurado === true || cardFoiCensurado(deCandidatura, naFerramenta);

    // Recuso antes de escrever, e não conserto calado. Ela apagou de propósito
    // e merece saber que não colou.
    if (apresentacaoPerdeuOHorario(deCandidatura, d.startTime)) {
      return actionError("Uma apresentação precisa de horário. Troque a hora, não a apague.");
    }

    await prisma.dailyTask.update({
      where: { id: d.id },
      data: {
        title: censurado ? undefined : d.title,
        // Remarcar é editar o dia; é por aqui que a tarefa troca de célula.
        // Arrastar no calendário não existe (a nota está em agenda-client.tsx).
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
    // A tela pede remarcação pra quem tem o card censurado ("o dia, a hora e a
    // categoria continuam seus"), e remarcar é exatamente o que esbarra no
    // índice único parcial apresentacao_slot_unico quando ela já tem outra
    // apresentação naquele horário. Sem este braço, o err.message do Prisma ia
    // inteiro pro <p> do modal: três linhas, um caminho absoluto do servidor e
    // zero pista de que o problema é horário ocupado. O setLeadSeller trata o
    // mesmo índice do mesmo jeito.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return actionError("Já existe uma apresentação neste dia e horário para esta vendedora.");
    }
    return actionError(err instanceof Error ? err.message : "Erro ao editar tarefa.");
  }
}

/** Troca a tarefa de coluna: A_FAZER, FAZENDO, CONCLUIDA. */
export async function moveTask(raw: unknown): Promise<ActionResult<void>> {
  try {
    const session = await requireRoleAction(["VENDAS", "GESTAO"]);
    const parsed = moveTaskSchema.safeParse(raw);
    if (!parsed.success) return actionError("Dados inválidos.");
    const { id, status } = parsed.data;

    const owned = await getOwnedTask(id, session.userId, session.role);
    if (!owned) return actionError("Tarefa não encontrada ou sem permissão.");

    // Chega no topo da coluna destino.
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

/** Exclui a tarefa. Dona ou Gestão. */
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
