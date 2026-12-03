import { prisma } from "@/lib/prisma";
import { chaveDoDia, recorteEmInstantes } from "@/lib/agenda";
import {
  type Compromisso,
  type DiaDisponivel,
  disponibilidadeDaEquipe,
  slotsLivres,
} from "@/lib/disponibilidade";

/**
 * A ÚNICA consulta de agenda que a disponibilidade faz, e os dois usos dela.
 *
 * Separado de `disponibilidade.ts` de propósito: lá é conta pura, conferida
 * por `scripts/checks/disponibilidade.ts` sem banco nenhum. Aqui é o Prisma,
 * e nada mais — a decisão de "livre ou ocupado" continua inteira do outro
 * lado, onde a checagem alcança.
 *
 * OS DOIS CHAMADORES: o endpoint público, que pinta o calendário do
 * formulário, e o envio, que confere de novo antes de gravar. Chamar a mesma
 * função é o que impede o dia de sair verde na tela e ser recusado no envio.
 */

/** As vendedoras que podem receber uma apresentação de atacado. */
export async function vendedorasDeAtacado(): Promise<{ id: string; referralCode: string | null }[]> {
  return prisma.user.findMany({
    where: { role: "VENDAS", salesModel: "ATACADO", active: true },
    // Ordem ESTÁVEL por id, a mesma do rodízio: nome muda, e ordem instável
    // faria duas leituras seguidas darem respostas diferentes.
    orderBy: { id: "asc" },
    select: { id: true, referralCode: true },
  });
}

/**
 * A agenda de cada vendedora no recorte: `sellerId -> dia -> compromissos`.
 *
 * TODA tarefa conta, não só apresentação — reunião, follow-up e visita
 * ocupam a pessoa do mesmo jeito, e contar só apresentação ofereceria à
 * lojista um horário em que a vendedora já está em outro lugar.
 *
 * Lê só `startTime` e `endTime`: título e observação são dados internos e
 * esta consulta serve uma porta PÚBLICA. O que sai daqui para a lojista é
 * quantidade de horário livre, nunca com quem nem com o quê.
 */
export async function agendaDaEquipe(
  sellerIds: string[],
  de: string,
  ate: string,
): Promise<Map<string, Map<string, Compromisso[]>>> {
  const porVendedora = new Map<string, Map<string, Compromisso[]>>();
  for (const id of sellerIds) porVendedora.set(id, new Map());
  if (sellerIds.length === 0) return porVendedora;

  const tarefas = await prisma.dailyTask.findMany({
    where: { userId: { in: sellerIds }, scheduledOn: recorteEmInstantes(de, ate) },
    select: { userId: true, scheduledOn: true, startTime: true, endTime: true },
  });

  for (const t of tarefas) {
    const dias = porVendedora.get(t.userId);
    if (!dias) continue;
    const chave = chaveDoDia(t.scheduledOn);
    const lista = dias.get(chave);
    const item = { startTime: t.startTime, endTime: t.endTime };
    if (lista) lista.push(item);
    else dias.set(chave, [item]);
  }
  return porVendedora;
}

/**
 * A disponibilidade de cada dia do recorte, pronta para a tela.
 *
 * `sellerIds` com UM id é o link com código: a agenda daquela vendedora.
 * Com a equipe inteira é o link geral, e aí vale a união — ver
 * `disponibilidadeDaEquipe`.
 */
export async function disponibilidadeNoPeriodo(
  sellerIds: string[],
  dias: string[],
): Promise<DiaDisponivel[]> {
  if (dias.length === 0) return [];
  const agenda = await agendaDaEquipe(sellerIds, dias[0], dias[dias.length - 1]);
  return dias.map((chave) =>
    disponibilidadeDaEquipe(
      chave,
      sellerIds.map((id) => agenda.get(id)?.get(chave) ?? []),
    ),
  );
}

/**
 * Quais destas vendedoras têm ESTE horário livre, na ordem em que vieram.
 *
 * É a conferência do ENVIO, e o motivo de ela existir é que o calendário do
 * formulário mostra a UNIÃO da equipe (ver `disponibilidadeDaEquipe`): "08:30
 * está livre" pode querer dizer "livre para a Ana", e o rodízio pode entregar
 * o lead à Bia, que está ocupada. Sem esta função o envio marcaria em cima do
 * compromisso da Bia e o choque só apareceria no dia.
 *
 * Também fecha a corrida curta: entre pintar o calendário e enviar o
 * formulário a lojista leva minutos, e outra pode ter levado o mesmo horário.
 * Não fecha a corrida de dois envios no MESMO instante — isso é trabalho do
 * índice único em `DailyTask`.
 */
export async function livresNoSlot(
  sellerIds: string[],
  chave: string,
  hora: string,
): Promise<string[]> {
  const agenda = await agendaDaEquipe(sellerIds, chave, chave);
  return sellerIds.filter((id) =>
    slotsLivres(agenda.get(id)?.get(chave) ?? []).includes(hora),
  );
}
