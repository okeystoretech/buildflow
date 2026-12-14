/**
 * E2E DO CAMINHO DE LEITURA DA CAMPANHA NO PAINEL — com banco.
 *
 *   E2E_DB=1 npx tsx scripts/e2e-campanha-no-painel.ts
 *
 * POR QUE ELE NAO ESTA EM scripts/checks/
 * `npm run check` roda todo .ts daquela pasta, e roda na maquina do dev contra
 * o banco que o .env apontar. Este script CRIA e APAGA linhas; num .env de
 * producao o portao passaria a escrever em producao a cada PR. As regras puras
 * do rateio estao checadas la (scripts/checks/campaign-items.ts) e rodam no CI
 * sem banco; este aqui cobre o que elas nao alcancam: a FIACAO.
 *
 * O QUE ELE COBRE QUE O CHECK PURO NAO COBRE
 * Que `computeRankData` — a mesma funcao que a pagina chama — de fato usa
 * `pecasDaCampanha` e `pedidosDaCampanha` em todos os pontos de leitura: a
 * quantidade e a premiacao da linha da vendedora, e o volume do card. As duas
 * funcoes podem estar perfeitas e o painel ler errado; foi exatamente assim que
 * a primeira metade do conserto passou no check e quebrou na tela, zerando a
 * campanha que nao tinha o carimbo.
 *
 * A TRAVA
 * `E2E_DB=1` e de propósito chata: quem roda isto escolhe escrever no banco
 * que o .env aponta. A fixture sai no `finally`, inclusive se um assert falhar,
 * e o script imprime o que sobrou para ninguem descobrir depois.
 */
import { PrismaClient } from "@prisma/client";
import { computeRankData } from "../src/lib/rank-data";

if (process.env.E2E_DB !== "1") {
  console.error(
    "Este E2E escreve no banco do .env (cria e apaga uma fixture).\n" +
      "Confirme com:  E2E_DB=1 npx tsx scripts/e2e-campanha-no-painel.ts",
  );
  process.exit(1);
}

const p = new PrismaClient();
const now = new Date();
const MES = now.getMonth() + 1;
const ANO = now.getFullYear();

/** Tudo que este script criou, para o finally desfazer na ordem inversa. */
const criados: { tabela: string; id: string }[] = [];
let falhas = 0;

function check(nome: string, obtido: unknown, esperado: unknown) {
  if (JSON.stringify(obtido) !== JSON.stringify(esperado)) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  } else {
    console.log(`ok ${nome} = ${JSON.stringify(obtido)}`);
  }
}

async function main() {
  // Referencias existentes: so leitura, nada e alterado nelas.
  const [store, orderType, operation, customer, shipping] = await Promise.all([
    p.store.findFirstOrThrow(),
    p.orderType.findFirstOrThrow(),
    p.operation.findFirstOrThrow(),
    p.customer.findFirstOrThrow(),
    p.shippingMethod.findFirstOrThrow(),
  ]);

  // Vendedora propria, inativa: nao aparece em nenhuma tela enquanto existe.
  const seller = await p.user.create({
    data: {
      name: "ZZ Fixture Divergencia",
      email: `zz-fixture-${Date.now()}@local.test`,
      password: "x",
      role: "VENDAS",
      salesModel: "VAREJO",
      active: false,
    },
  });
  criados.push({ tabela: "user", id: seller.id });

  const pg30 = await p.campaign.create({ data: { name: "ZZ-PG-30-FIXTURE", active: true } });
  const outra = await p.campaign.create({ data: { name: "ZZ-OUTRA-FIXTURE", active: true } });
  criados.push({ tabela: "campaign", id: pg30.id }, { tabela: "campaign", id: outra.id });

  // Sem meta vinculada a vendedora nao entra na tabela de performance.
  for (const [campaignId, targetItems] of [[pg30.id, 42], [outra.id, 25]] as const) {
    const g = await p.salesGoal.create({
      data: { userId: seller.id, amount: 0, targetItems, month: MES, year: ANO, scope: "VAREJO", campaignId },
    });
    criados.push({ tabela: "salesGoal", id: g.id });
  }

  // O pedido do causo: itemCount 67 porque o par legado soma os itens de TODAS
  // as campanhas, e carimbado com PG-30 porque o primeiro item e dela. Das 67
  // pecas, 42 sao de PG-30 (40 + 2) e 25 sao da outra campanha.
  const order = await p.order.create({
    data: {
      orderNumber: `ZZFIX-${Date.now()}`,
      status: "PAGO",
      storeId: store.id,
      orderTypeId: orderType.id,
      operationId: operation.id,
      customerId: customer.id,
      sellerId: seller.id,
      shippingMethodId: shipping.id,
      orderValue: 1000,
      freight: 0,
      total: 1000,
      campaignId: pg30.id,
      itemCount: 67,
      campaignItems: {
        create: [
          { campaignId: pg30.id, reference: "A-40", quantity: 40, value: 400 },
          { campaignId: outra.id, reference: "B-25", quantity: 25, value: 250 },
          { campaignId: pg30.id, reference: "A-02", quantity: 2, value: 20 },
        ],
      },
    },
  });
  criados.push({ tabela: "order", id: order.id });

  // --- leitura pelo caminho real da pagina ---
  const data = await computeRankData({ month: MES, year: ANO });
  const linha = (id: string) =>
    data.campaignPerf.find((c) => c.id === id)!.rows.find((r) => r.nome === seller.name);
  const card = (id: string) => data.campaigns.find((c) => c.id === id)!;

  check("PG-30: pecas na linha da vendedora", linha(pg30.id)?.qtd, 42);
  check("PG-30: premiacao (42 x R$5)", linha(pg30.id)?.premiacao, 210);
  check("PG-30: valor so dos itens dela", linha(pg30.id)?.valor, 420);
  check("PG-30: pct contra a meta de 42", linha(pg30.id)?.pct, 100);
  // Os quatro que a primeira versao do conserto reprovava: a campanha sem o
  // carimbo nao enxergava o pedido, e as 25 pecas sumiam do painel.
  check("OUTRA: recebeu as 25 pecas que estavam presas", linha(outra.id)?.qtd, 25);
  check("OUTRA: premiacao (25 x R$5)", linha(outra.id)?.premiacao, 125);
  check("OUTRA: valor so dos itens dela", linha(outra.id)?.valor, 250);
  check("card PG-30: volume", card(pg30.id).volume, 42);
  check("card OUTRA: volume", card(outra.id).volume, 25);
  // A invariante: repartir por campanha nao pode criar nem sumir com peca.
  check(
    "nada sumiu nem dobrou: 42 + 25 = itemCount",
    card(pg30.id).volume + card(outra.id).volume,
    67,
  );
  // A receita segue rateada pelo carimbo, de proposito: `orderValue` e do
  // pedido INTEIRO, e soma-lo nas duas campanhas contaria a mesma venda duas
  // vezes. Fixado aqui para a escolha nao mudar sem alguem decidir que muda.
  check("receita do card fica so na campanha do carimbo", card(pg30.id).receita, 1000);
  check("receita nao e contada de novo na outra campanha", card(outra.id).receita, 0);
}

main()
  .catch((e) => {
    falhas++;
    console.error("ERRO", e);
  })
  .finally(async () => {
    for (const { tabela, id } of criados.reverse()) {
      await (p as any)[tabela].delete({ where: { id } }).catch((e: any) => {
        falhas++;
        console.log(`AVISO: nao apagou ${tabela} ${id}: ${e.message}`);
      });
    }
    const sobrou = await p.campaign.count({ where: { name: { startsWith: "ZZ-" } } });
    console.log(`\nfixture removida (campanhas ZZ- restantes: ${sobrou})`);
    await p.$disconnect();
    if (falhas > 0) {
      console.log(`${falhas} falha(s).`);
      process.exit(1);
    }
    console.log("E2E do caminho de leitura: todas as checagens passaram.");
  });
