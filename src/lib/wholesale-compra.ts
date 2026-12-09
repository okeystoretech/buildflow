import { prisma } from "@/lib/prisma";

/**
 * CADENCIA -> COMPROU, sozinho, quando um pedido aparece.
 *
 * A candidatura aprovada ganha o cadastro da lojista, no customerId, ver
 * wholesale-customer.ts. A partir daí "ela comprou" é pergunta respondível:
 * existe algum Order ligado a esse cadastro?
 *
 * Na leitura, e não no cadastro do pedido. Mesmo arranjo do reconciliarRodizio,
 * pelo mesmo motivo e com o mesmo custo aceito: a verdade é a conta, tem pedido?,
 * e o banco é a cópia que a leitura atualiza. As alternativas são piores:
 *
 *  - Virar o status dentro do createOrder acoplaria o cadastro de pedido do
 *    Varejo à Análise de Clientes do Atacado, e teria que ser repetido em todo
 *    caminho que cria pedido: formulário, importação, edição que troca o
 *    cliente. Um caminho esquecido viraria "comprou e o painel não sabe".
 *  - Num cron diário, "comprou hoje" só apareceria amanhã.
 *
 * Aqui a fila nunca mostra uma aprovada em CADENCIA que já comprou, mesmo que
 * cron nenhum rode nunca. E se o banco falhar, a exceção é engolida e a tela abre
 * com o que estiver gravado: tela que não abre é pior que número um pouco
 * atrasado.
 *
 * Só de CADENCIA pra COMPROU, nunca o contrário: pedido cancelado ou apagado não
 * "descompra", porque a lojista comprou, e isso aconteceu. E NAO_COMPROU não é
 * tocado, nem quando um pedido aparece depois: alguém olhou a candidatura e
 * decidiu aquilo. Processo de higiene que desfaz decisão humana em silêncio é
 * pior que número desatualizado. Reverter é pelo dropdown da linha.
 *
 * O custo em regime é zero escrita. Cada candidatura cruza esta fronteira uma vez
 * na vida, e passada essa vez ela saiu de CADENCIA e não entra mais na consulta.
 * O estado normal desta função é "encontrou nenhuma".
 */

/**
 * Teto por passada.
 *
 * Roda a cada leitura da tela, então o custo tem que ser limitado e previsível,
 * não o tamanho da base. O teto é baixo de propósito: cada linha gasta duas
 * instruções dentro de uma transação interativa, que tem tempo limite, e o único
 * momento em que tem muitas linhas de uma vez é a primeira leitura depois do
 * COMPROU existir. O que passar do teto entra na próxima leitura. Não tem pressa,
 * porque APROVADO não está errado, só desatualizado.
 */
const TETO_POR_PASSADA = 50;

/**
 * Cura do status legado COMPROU.
 *
 * Caminho de código nenhum escreve esse valor desde 30/10/2026, e a migração
 * converteu as linhas que existiam. Ainda assim ele pode reaparecer, e por mais
 * de um caminho:
 *
 *  - Rollout sobreposto. O contêiner aplica migrate deploy antes de servir, ver o
 *    CMD do Dockerfile, mas se uma réplica antiga continuar viva nesse instante,
 *    o reconciliarCompras dela, que roda a cada leitura da tela, escreve
 *    status = COMPROU contra o schema novo. O Postgres aceita: o valor segue no
 *    enum, de propósito, pro diário histórico não mentir.
 *  - Restauração de dump anterior à migração, ou acerto manual em SQL.
 *
 * Sem esta cura a linha fica invisível: chip neutro com o texto cru COMPROU, fora
 * do filtro, que lista STATUS_VIVOS, e fora da contagem de aprovadas. E nada mais
 * limparia ela, porque a migração já rodou.
 *
 * Duas passadas, e a ordem importa. É o que impede perda de decisão humana. O
 * código antigo não conhecia purchaseState, então ele viraria pra COMPROU até uma
 * candidatura que alguém marcou à mão como NAO_COMPROU, bastava ter pedido no
 * cadastro. Escrever purchaseState: COMPROU em tudo apagaria essa decisão. Então:
 * a primeira passada trata quem estava em CADENCIA, e a segunda só devolve o
 * status de quem já tem o eixo de compra resolvido, sem tocar nele.
 *
 * Sem evento no diário, nas duas. Isto não é decisão de ninguém: é reparo de
 * representação, e o fato comercial, ela comprou, já está gravado no
 * purchaseState. Um evento COMPROU -> APROVADO leria no diário como "alguém
 * desfez a compra", que é o oposto do que aconteceu.
 *
 * Em regime: zero linhas, nas duas passadas.
 */
async function curarStatusLegado(): Promise<void> {
  await prisma.wholesaleLead.updateMany({
    where: { status: "COMPROU", purchaseState: "CADENCIA" },
    data: { status: "APROVADO", purchaseState: "COMPROU" },
  });
  // O que sobrou já tem COMPROU ou NAO_COMPROU no eixo próprio, então só o status
  // volta ao lugar e o eixo de compra fica como está.
  await prisma.wholesaleLead.updateMany({
    where: { status: "COMPROU" },
    data: { status: "APROVADO" },
  });
}

export async function reconciliarCompras(): Promise<void> {
  try {
    // Antes da varredura, porque uma linha com o status legado não seria
    // encontrada por ela, já que o where pede APROVADO, e ficaria parada pra
    // sempre.
    await curarStatusLegado();

    const compraram = await prisma.wholesaleLead.findMany({
      where: {
        status: "APROVADO",
        // CADENCIA e só: ver a nota acima. NAO_COMPROU é decisão humana e fica.
        // É também a cláusula que esvazia a varredura em regime.
        purchaseState: "CADENCIA",
        // Sem cadastro não tem como ligar em pedido nenhum. A cláusula também é
        // o que mantém esta consulta no índice
        // (status, purchaseState, customerId).
        customerId: { not: null },
        // Um pedido basta. O some: {} vira EXISTS no SQL: não conta nem carrega
        // os pedidos, só pergunta se tem algum.
        customer: { orders: { some: {} } },
      },
      select: { id: true },
      take: TETO_POR_PASSADA,
    });
    if (compraram.length === 0) return;

    await prisma.$transaction(async (tx) => {
      for (const { id } of compraram) {
        // Uma linha por vez, e o evento só depois da linha ter mesmo mudado.
        //
        // A tentação é um updateMany no lote inteiro seguido de um createMany de
        // eventos. Está errado: as cláusulas do WHERE existem porque alguém pode
        // ter reprovado a candidatura, ou marcado "não comprou" à mão, entre a
        // leitura acima e esta escrita, e quando elas recusam a linha o
        // createMany ainda assim gravaria no diário "CADENCIA -> COMPROU". Diário
        // de auditoria com uma linha que não aconteceu é pior que não ter diário,
        // porque ninguém desconfia dele.
        //
        // O count é o que diz a verdade: 1 é mudou, 0 é outra pessoa chegou antes
        // e a decisão dela fica.
        const { count } = await tx.wholesaleLead.updateMany({
          where: { id, status: "APROVADO", purchaseState: "CADENCIA" },
          data: { purchaseState: "COMPROU" },
        });
        if (count === 0) continue;

        await tx.wholesaleLeadEvent.create({
          data: {
            leadId: id,
            // Evento de compra: o par de status fica nulo. É o que o CHECK
            // evento_e_status_ou_compra exige, e o que diz pra quem lê o
            // diário qual eixo mudou nesta linha.
            fromPurchase: "CADENCIA",
            toPurchase: "COMPROU",
            // Sem actorId: ninguém decidiu isto. Ver a nota da coluna no
            // schema. Pôr aqui o id de quem abriu a tela seria mentira.
            actorId: null,
            note: "Pedido registrado no cadastro da cliente.",
          },
        });
      }
    });
  } catch (err) {
    // Reconciliação é higiene, não verdade. A tela abre com o que está gravado.
    console.error("[atacado] falha ao reconciliar as compras:", err);
  }
}
