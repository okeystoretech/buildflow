import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { premiacaoDoItem } from "@/lib/campaign-commission";
import { pecasDaCampanha } from "@/lib/campaign-items";
import { janelaDoMes, janelaDaSemana, corteLegado, instanteNoFuso } from "@/lib/rank-window";
import { computeRealizado, vendidoDoVendedor, selectCampaignRows, selectSellerRows } from "@/lib/rank-math";
import type { SelectSellerRow } from "@/lib/rank-math";
// O import e circular por construcao (`acompanhamento-data` importa
// `FATURADO_WHERE` daqui) e e seguro: nenhum dos dois lados usa o import do
// outro na avaliacao do modulo, so dentro de funcao. Com binding vivo do ESM,
// quando `computeRankData` roda os dois modulos ja estao prontos. Conferido no
// `next build` e com o valor por loja medido no banco.
import { computeAcompanhamento } from "@/lib/acompanhamento-data";

/** Uma Loja de Origem no bloco de metas das lojas do quadro. */
export interface LojaMetaRow {
  id: string;
  nome: string;
  /** `null` = nenhuma meta de loja cadastrada no mes. Nunca 0 para "nao cadastrada". */
  meta: number | null;
  realizado: number;
  /** Percentual inteiro truncado. `null` sem meta: nao existe % de um alvo que nao existe. */
  pct: number | null;
}

export interface RankRow {
  /** Necessário para o ajuste manual (a linha precisa saber a quem pertence). */
  userId: string;
  nome: string;
  /** Valor exibido: o ajuste manual quando existe, senão o consolidado. */
  vendido: number;
  meta: number;
  pct: number;
  /** true = o valor exibido tem um ajuste manual na base. */
  ajustado: boolean;
  /** Consolidado pelo sistema agora — usado para comparar e para restaurar. */
  vendidoSistema: number;
  /** Valor digitado no ajuste (base). null quando não há ajuste. */
  ajusteBase: number | null;
  /** Instante do corte do ajuste (ISO). null quando não há ajuste. */
  ajusteCorte: string | null;
  /**
   * Faturado pelo sistema depois do corte do ajuste: a parcela que soma sobre
   * a base. 0 quando não há ajuste ou quando nada entrou desde então.
   */
  vendidoAposAjuste: number;
}
export interface CampaignData {
  id: string; name: string; volume: number; receita: number;
}
export interface CampaignPerfRow {
  nome: string;
  meta: number;   // meta de itens do vendedor vinculada a esta campanha
  qtd: number;    // peças vendidas pelo vendedor em pedidos desta campanha
  valor: number;  // R$ gerado por esse vendedor na campanha
  premiacao: number; // R$ de premiação (peças × R$ 5,00)
  pct: number;    // % da meta de itens (qtd / meta)
}
export interface CampaignPerf {
  id: string;
  name: string;
  rows: CampaignPerfRow[];
  /**
   * Presente só na campanha de Select, e é ele que diz à tela que ela é uma.
   * Quando vem, `rows.qtd` conta contratos, não peças, e a coluna de premiação
   * sai da tabela. Ver `selectCampaignRows` em `rank-math.ts`.
   *
   * Substituiu a lista nominal de contratos que o bloco mostrava até 26/10/2026:
   * o dono pediu a venda contabilizada por vendedora, e as duas tabelas não
   * cabiam no mesmo bloco de altura fixa do telão.
   */
  select?: {
    /** Selects vendidos no mês nesta campanha: o número do cabeçalho. */
    vendidos: number;
    /** Meta de Selects da equipe no mês (soma dos `targetItems` vinculados). */
    meta: number;
  };
}
export interface RankData {
  month: number;
  year: number;
  isCurrent: boolean;     // true = mês/ano corrente (habilita "semana" e auto-refresh)
  metaGeral: number;
  realizadoGeral: number; // soma faturada no período selecionado (base do progresso)
  /** Soma dos ajustes manuais aplicada ao realizado geral (pode ser negativa). */
  ajusteManualTotal: number;
  /** Quantos vendedores estão com valor ajustado no período. */
  ajustesCount: number;
  metaGeralPct: number;   // progresso da meta geral (realizadoGeral / metaGeral)
  goalsCount: number;
  maiorSemana: { total: number; nome: string } | null;
  maiorMes: { total: number; nome: string } | null;
  rankGeral: RankRow[];
  rankVarejo: RankRow[];
  rankAtacado: RankRow[];
  /**
   * Venda de Select do mes por vendedora. Independe de campanha: conta todo
   * contrato nao cancelado do mes, por isso o bloco funciona em mes sem
   * campanha de Select vinculada (ao contrario de `campaignPerf[].select`).
   */
  rankSelect: SelectSellerRow[];
  /** Soma dos contratos de `rankSelect`, para o rodape do bloco. */
  selectTotal: number;
  /** Meta e progresso de cada Loja de Origem ativa no mes exibido. */
  metasDeLoja: LojaMetaRow[];
  campaigns: CampaignData[];
  campaignPerf: CampaignPerf[];
  updatedAt: string;
}

/**
 * "FATURADO" = pedido efetivamente confirmado como venda. Filtro unico, usado
 * tanto pelo rank geral quanto pelo rank de campanhas.
 *
 * A regra, independente da Loja de Origem: conta o pedido que ja saiu da
 * analise do Financeiro e nao foi interrompido. Os tres caminhos de confirmacao
 * levam a isso, em qualquer loja:
 *  - Fluxo padrao: o Financeiro aprova, gera a comanda e manda para
 *    AGUARDANDO_IMPRESSAO.
 *  - Fluxo simplificado: o Financeiro marca "Pago" -> PAGO.
 *  - Troca ("4 - Troca") sem valor: dispensa o Financeiro e nasce aprovada, ja
 *    entra em AGUARDANDO_IMPRESSAO (loja padrao) ou PAGO (loja simplificada).
 *    Troca com valor passa pelo Financeiro como os demais.
 *
 * Por que mudou: o criterio anterior dependia da loja, "comandaNumber != null"
 * para as lojas de fluxo padrao, "status PAGO/EMBALADO/ENTREGUE/CONCLUIDO" para
 * as simplificadas. Quem entra no fluxo sem passar pelo Financeiro nunca recebe
 * comanda, entao a mesma venda somava na loja simplificada e sumia na loja de
 * fluxo padrao: o total do dashboard ficava incompleto justamente nas lojas
 * padrao. Com um unico criterio de status, toda loja com vendas soma igual.
 *
 * A janela EM_ANALISE continua de fora de proposito: ali a venda ainda nao foi
 * confirmada. Sair de EM_ANALISE e privilegio do Financeiro/Gestao, e o caminho
 * de recusa termina em ESTORNO/ESTORNO_PARCIAL/CANCELADO, que seguem excluidos.
 *
 * Exportado desde 13/11/2026 para o Acompanhamento Gerencial (Comercial), que
 * monta a grade do ano com uma consulta propria. Ele precisa do mesmo criterio
 * de venda confirmada: com uma copia do filtro la, o dia em que este mudar as
 * duas telas passariam a mostrar faturamentos diferentes do mesmo mes, e a
 * divergencia apareceria primeiro para quem usa, nao para quem edita.
 */
export const FATURADO_WHERE = {
  status: {
    notIn: ["EM_ANALISE", "ESTORNO", "ESTORNO_PARCIAL", "CANCELADO"],
  },
} satisfies Prisma.OrderWhereInput;

/**
 * Corte padrao dos ajustes gravados antes da regra incremental (baselineAt
 * nulo). Combinado com o negocio: o valor digitado nesses ajustes responde
 * pelos pedidos criados ate 27/08/2026 as 10:00; tudo criado a partir dai soma.
 *
 * Ancorado no fuso do negocio, nao no do servidor: em UTC este instante caia
 * as 07:00 de Brasilia e o corte pegava tres horas de pedidos a menos.
 *
 * Esta constante so descreve o mes em que foi cravada. Para qualquer outro mes,
 * `corteLegado` (rank-window.ts) a substitui pelo fim do mes.
 */
export const AJUSTE_CORTE_PADRAO = instanteNoFuso(2026, 8, 27, 10);

// Parametro opcional de periodo. Sem ele, usa o mes/ano corrente.
export interface RankPeriod {
  month?: number; // 1-12
  year?: number;
}

// Calcula todos os dados do Rank de Vendas. Usado pela pagina e pela API.
// Se `period` vier com month/year validos, calcula para aquele mes fechado
// (do dia 1 ao ultimo dia do mes). Sem period, usa o mes corrente com a
// janela de "semana atual" ativa.
export async function computeRankData(period?: RankPeriod): Promise<RankData> {
  // Premiação de campanha: R$ 5,00 por peça, valor único. Não depende mais do
  // modelo de venda nem do desconto do pedido; ver src/lib/campaign-commission.ts.
  const now = new Date();
  const curMonth = now.getMonth() + 1;
  const curYear = now.getFullYear();

  // Valida e resolve o periodo alvo.
  const month =
    period?.month && period.month >= 1 && period.month <= 12 ? period.month : curMonth;
  const year =
    period?.year && period.year > 2000 && period.year < 3000 ? period.year : curYear;

  const isCurrent = month === curMonth && year === curYear;

  // Janela do mes alvo: [inicioMes, fimMes).
  //
  // O fuso e o do negocio (America/Sao_Paulo), nunca o do servidor. Construir
  // a janela com `new Date(year, month-1, 1)` fazia o mes virar as 21:00 do
  // ultimo dia quando o processo roda em UTC, e toda venda feita depois disso
  // era contabilizada no mes seguinte. Ver rank-window.ts.
  const { inicio: inicioMes, fim: fimMes } = janelaDoMes(year, month);

  // "Semana" so faz sentido no mes corrente. Em meses passados, a janela de
  // semana vira o mes inteiro (maiorSemana passa a refletir o mes fechado).
  // O recorte nunca ultrapassa as bordas do mes exibido: a semana que comeca
  // no domingo do mes anterior nao pode trazer uma venda daquele mes para o
  // KPI "Maior Venda Semanal" do mes atual.
  const semana = janelaDaSemana(now, year, month);

  // Base de calculo: todos os pedidos faturados de todas as lojas (ver
  // FATURADO_WHERE). Nao ha filtro por campanha aqui de proposito. Regra de
  // negocio: venda de item de campanha tambem conta no valor total da Meta
  // Geral (e no rank por vendedor). Nao adicionar filtro de campaignId nesta
  // query, senao a meta geral passa a ignorar essas vendas.
  //
  // A janela de data entra na query: antes a tabela inteira de pedidos vinha
  // para a memoria a cada carga do painel (que tem auto-refresh) e o recorte
  // mensal era feito em JavaScript. Como a semana ja e recortada pelo mes,
  // a janela do mes cobre tudo o que o calculo precisa.
  const faturados = await prisma.order.findMany({
    where: { ...FATURADO_WHERE, createdAt: { gte: inicioMes, lt: fimMes } },
    include: { seller: true },
  });

  // Ajustes manuais do periodo (Ranking > modo de edicao).
  //
  // Regra de negocio, ajuste incremental: o valor digitado responde pelo
  // realizado do vendedor somente ate o instante do corte (`baselineAt`, o
  // momento em que o ajuste foi salvo). Os pedidos criados a partir do corte
  // nao sao descartados, eles somam sobre o valor digitado. Antes o ajuste
  // substituia o mes inteiro e congelava a linha: qualquer venda registrada
  // depois sumia do ranking.
  //
  // Ajustes gravados antes desta regra nao tem corte; para eles vale o corte
  // padrao (AJUSTE_CORTE_PADRAO). Ver src/lib/actions/rank-adjustments.ts.
  //
  // O corte padrao so descreve o mes em que foi cravado. Aplicado a um mes
  // inteiramente posterior, todo pedido virava "pos-corte", o consolidado ate
  // o corte zerava e o valor digitado passava a somar sobre o mes inteiro em
  // vez de substitui-lo: realizado dobrado. `corteLegado` devolve, fora da
  // janela, a semantica original do ajuste legado. Ver rank-window.ts.
  // Vendas de Select do mes.
  //
  // Um Select e uma venda de servico: nao passa pelo fluxo de pedidos, nao tem
  // comanda e nunca apareceria em `faturados`.
  //
  // E nao soma na meta da vendedora. Decisao do dono em 27/10/2026, que
  // reverte a de 19/10 (quando somava na individual e na geral): a entrega e
  // medida pela campanha de Select, que conta contratos por vendedora, e
  // creditar o R$ na meta tambem contava a mesma venda duas vezes. Esta
  // consulta existe hoje para alimentar a campanha, e so ela.
  //
  // O valor e o total do contrato (mensalidade x validade), nao a mensalidade:
  // decisao do dono em 19/10/2026. E o snapshot gravado na adesao, entao
  // reajustar o plano depois nao reescreve o mes ja fechado.
  //
  // Conta no mes da adesao (`createdAt`), como todo pedido conta no mes em que
  // foi criado. Cancelado fica de fora pelo mesmo motivo de ESTORNO/CANCELADO
  // ficarem de fora do FATURADO_WHERE: a venda foi desfeita.
  const selectsDoMes = await prisma.selectContract.findMany({
    where: {
      createdAt: { gte: inicioMes, lt: fimMes },
      status: { not: "CANCELADO" },
    },
    select: {
      responsibleId: true,
      totalAmount: true,
      createdAt: true,
      planNameSnapshot: true,
      brand: true,
      customer: { select: { name: true } },
      // O nome de quem vendeu: a tabela da campanha de Select e por vendedora
      // desde 26/10/2026, e sem ele a linha nao tem rotulo.
      responsible: { select: { name: true } },
    },
  });

  const ajustes = await prisma.rankAdjustment.findMany({ where: { month, year } });
  const ajustePorUser = new Map(
    ajustes.map((a) => [
      a.userId,
      {
        amount: Number(a.amount),
        corte: a.baselineAt
          ? new Date(a.baselineAt)
          : corteLegado(AJUSTE_CORTE_PADRAO, { inicio: inicioMes, fim: fimMes }),
      },
    ]),
  );

  // Metas Gerais = apenas as nao vinculadas a campanha (campaignId null).
  const goals = await prisma.salesGoal.findMany({
    where: { month, year },
    include: { user: { select: { name: true, salesModel: true } } },
  });
  const goalsGerais = goals.filter((g) => !g.campaignId);
  const metaGeral = goalsGerais.reduce((a, g) => a + Number(g.amount), 0);

  // Pedidos do mes alvo. A query ja devolveu apenas a janela do mes.
  const doMes = faturados;
  // "daSemana": no mes corrente = semana corrente; em mes passado = mes inteiro.
  const daSemana = isCurrent
    ? faturados.filter((o) => {
        const d = new Date(o.createdAt);
        return d >= semana.inicio && d < semana.fim;
      })
    : doMes;

  // Progresso da Meta Geral: realizado é o faturado no mês selecionado (mesma
  // janela da meta), não o acumulado histórico. Evita % inflado.
  // Inclui os pedidos vinculados a campanha (regra de negocio): o valor da
  // venda de campanha soma normalmente no realizado da meta geral.
  // Regra de negócio: o volume de vendas para ranking e metas não inclui o
  // frete, que é repasse/custo pago pelo cliente e não receita ganha. Por isso
  // o cálculo usa `orderValue` (valor da mercadoria) e não `total` (= valor +
  // frete). Helper único para manter a regra consistente em todo o rank.
  const receita = (o: { orderValue: unknown }) => Number(o.orderValue);

  const maior = (arr: typeof faturados) =>
    arr.reduce<{ total: number; nome: string } | null>((acc, o) => {
      const t = receita(o);
      return !acc || t > acc.total ? { total: t, nome: o.seller.name } : acc;
    }, null);

  // Populacao do quadro: vendedores com meta geral cadastrada no periodo.
  //
  // O KPI "Meta Geral" e a tabela tem de contar a mesma gente, senao o painel
  // se contradiz. O numerador somava os pedidos de todos os vendedores, o
  // denominador so as metas cadastradas, e a tabela descartava quem nao tem
  // meta, entao a soma das linhas nunca fechava com o KPI e o percentual saia
  // inflado. Como `sellerId` e sempre quem criou o pedido, todo pedido lancado
  // por GESTAO/FINANCEIRO caia nessa fenda. Ver rank-math.ts.
  const comMeta = new Set(goalsGerais.map((g) => g.userId));

  // Nome e escopo para exibicao. Vem da meta (e nao do pedido) porque todo
  // vendedor do quadro tem meta por definicao, inclusive quem nao vendeu
  // nada no periodo, que precisa de linha para receber ajuste manual.
  const identidade = new Map<string, { nome: string; scope: string | null }>();
  for (const g of goalsGerais) {
    identidade.set(g.userId, { nome: g.user.name, scope: g.user.salesModel ?? g.scope });
  }

  // Meta por vendedor: usa as metas Gerais (escopo do vendedor).
  const metaPorVendedor = new Map<string, number>();
  for (const g of goalsGerais) metaPorVendedor.set(g.userId + g.scope, Number(g.amount));

  // O ajuste manual tambem corrige o realizado geral: se a venda existiu mas
  // nao foi registrada, ela falta tanto na linha do vendedor quanto no total.
  // Ajuste de quem nao tem meta e ignorado, porque nao pode mover um KPI em
  // que a pessoa nao aparece.
  //
  // maiorSemana e maiorMes nao sao ajustados de proposito: sao recordes de um
  // pedido especifico, e um ajuste agregado nao diz qual pedido teria mudado.
  //
  // O Select nao entra aqui. Decisao do dono em 27/10/2026, que reverte a de
  // 19/10: o valor do contrato nao influencia o progresso da meta da
  // vendedora. A venda de servico passou a ter a propria medida, a campanha
  // de Select conta contratos por vendedora (ver `selectCampaignRows`), e
  // somar o R$ aqui tambem creditava a mesma entrega em duas reguas.
  //
  // E uma linha so porque `computeRealizado` alimenta ao mesmo tempo o
  // realizado geral e o realizado por vendedora: o geral E a soma das
  // vendedoras. Nao ha como tirar o Select de uma e manter na outra sem o KPI
  // da Meta Geral deixar de fechar com a soma das linhas da tabela.
  //
  // `selectsDoMes` continua sendo lido: ele alimenta a campanha de Select,
  // logo abaixo. Nao o remova junto.
  const { ajusteManualTotal, realizadoGeral, porVendedor } = computeRealizado({
    pedidos: doMes.map((o) => ({
      sellerId: o.sellerId,
      orderValue: receita(o),
      createdAt: new Date(o.createdAt),
    })),
    comMeta,
    ajustes: ajustePorUser,
  });

  const metaGeralPct = metaGeral > 0 ? Math.round((realizadoGeral / metaGeral) * 100) : 0;

  // Regra de negocio: usuario sem meta definida no periodo nao aparece no
  // dashboard. O ranking mede progresso contra meta, e sem meta cadastrada a
  // linha nao tem leitura possivel ("s/ meta") e apenas polui o telao.
  const buildRank = (scope: "VAREJO" | "ATACADO" | null): RankRow[] =>
    [...porVendedor.entries()]
      .filter(([id]) => (scope ? identidade.get(id)?.scope === scope : true))
      .map(([id, v]) => {
        const quem = identidade.get(id);
        // No painel Geral (scope null), usa a meta do vendedor pelo escopo dele.
        const escopoMeta = scope ?? quem?.scope ?? null;
        const meta = escopoMeta ? (metaPorVendedor.get(id + escopoMeta) ?? 0) : 0;
        // Ajuste manual incremental: o valor digitado responde pelo periodo
        // ate o corte e o faturado posterior soma sobre ele.
        const aj = ajustePorUser.get(id);
        const vendido = vendidoDoVendedor(v, aj);
        return {
          userId: id,
          nome: quem?.nome ?? "—",
          vendido,
          meta,
          pct: meta > 0 ? Math.round((vendido / meta) * 100) : 0,
          ajustado: !!aj,
          vendidoSistema: v.total,
          ajusteBase: aj ? aj.amount : null,
          ajusteCorte: aj ? aj.corte.toISOString() : null,
          vendidoAposAjuste: aj ? v.posCorte : 0,
        };
      })
      // Descarta quem nao tem meta no mes/ano selecionado.
      .filter((r) => r.meta > 0)
      // Ordem do ranking: pelo progresso da meta (%), nao pelo valor vendido.
      // O quadro mede cumprimento de meta, e metas sao diferentes entre as
      // vendedoras: quem vendeu menos em R$ pode estar a frente por ter
      // batido uma proporcao maior da propria meta.
      //
      // Desempate 1: maior valor realizado (entre dois 100%, quem entregou o
      // numero maior fica na frente). Desempate 2: nome, so para a ordem nao
      // oscilar entre recarregamentos quando tudo mais e igual.
      .sort((a, b) => b.pct - a.pct || b.vendido - a.vendido || a.nome.localeCompare(b.nome, "pt-BR"));

  // Campanhas ativas + pedidos vinculados + metas (SalesGoal) vinculadas.
  // Regra de negócio (multilojas): item de campanha vendido em qualquer loja
  // conta no ranking. Usa o mesmo filtro do rank geral (FATURADO_WHERE), e é o
  // que garante que as duas somas não divirjam quando o critério mudar.
  const campaignsRaw = await prisma.campaign.findMany({
    where: { active: true },
    include: { goals: { where: { month, year }, include: { user: true } } },
    orderBy: { name: "asc" },
  });

  // Os pedidos de campanha do mes, numa consulta so, agrupados por campanha
  // aqui dentro.
  //
  // Por que nao pela relacao `Campaign.orders`, que seria mais curto: aquela
  // relacao e `Order.campaignId`, o par legado, que guarda a campanha do
  // PRIMEIRO item e so ela. Num pedido que mistura campanhas, as demais nunca
  // enxergam o pedido. Contar as pecas certas com a consulta errada nao
  // resolveria nada: a campanha do primeiro item pararia de inflar, e as
  // outras, em vez de receberem as suas pecas de volta, ficariam sem elas —
  // o total do painel encurtaria no lugar de fechar.
  const pedidosDeCampanha = await prisma.order.findMany({
    // Mesma janela e mesmo criterio de venda confirmada do rank geral.
    where: {
      ...FATURADO_WHERE,
      createdAt: { gte: inicioMes, lt: fimMes },
      OR: [{ campaignId: { not: null } }, { campaignItems: { some: {} } }],
    },
    include: { seller: true, campaignItems: true },
  });

  // Os pedidos que contam para UMA campanha: os que tem item dela, mais os
  // legados (sem item nenhum gravado) carimbados com ela no par antigo.
  const pedidosDa = (campaignId: string) =>
    pedidosDeCampanha.filter((o) =>
      o.campaignItems.length
        ? o.campaignItems.some((it) => it.campaignId === campaignId)
        : o.campaignId === campaignId,
    );

  // Filtra pedidos da campanha pelo mes selecionado (mesma janela do rank).
  const noMes = (dt: Date | string) => {
    const d = new Date(dt);
    return d >= inicioMes && d < fimMes;
  };

  const campaigns: CampaignData[] = campaignsRaw.map((c) => {
    const ordersMes = pedidosDa(c.id).filter((o: any) => noMes(o.createdAt));
    return {
      id: c.id,
      name: c.name,
      // Peças DESTA campanha, não o `itemCount` do pedido: ver
      // `pecasDaCampanha` em campaign-items.ts.
      volume: ordersMes.reduce((a: number, o: any) => a + pecasDaCampanha(o, c.id), 0),
      // Receita da campanha também sem frete (mesma regra do ranking).
      //
      // Continua rateada pelo par legado, e de propósito: `orderValue` é o
      // valor do pedido INTEIRO, não o da campanha. Num pedido misto, somá-lo
      // em cada campanha que tem item nele contaria a mesma receita duas
      // vezes e o total do painel passaria a ser maior do que a loja vendeu.
      // Atribuí-lo uma vez só, a campanha do primeiro item, é o que a tela já
      // fazia; trocar isso é decidir um rateio de receita que ninguém definiu.
      receita: ordersMes
        .filter((o: any) => o.campaignId === c.id)
        .reduce((a: number, o: any) => a + Number(o.orderValue), 0),
    };
  });

  // Performance por campanha (linha por vendedor com meta vinculada ou venda).
  const campaignPerf: CampaignPerf[] = campaignsRaw.map((c: any) => {
    // `premiacao` acumula peça a peça a R$ 5,00 fixos.
    const porVend = new Map<string, { nome: string; scope: "VAREJO" | "ATACADO" | null; meta: number; qtd: number; valor: number; premiacao: number }>();
    // inicia pelos vendedores com meta vinculada a esta campanha (meta = itens)
    for (const g of c.goals) {
      const cur = porVend.get(g.userId) ?? { nome: g.user.name, scope: g.user.salesModel ?? null, meta: 0, qtd: 0, valor: 0, premiacao: 0 };
      cur.meta += g.targetItems ?? 0;
      porVend.set(g.userId, cur);
    }
    // soma pedidos vinculados a campanha, apenas os do mes selecionado
    for (const o of pedidosDa(c.id)) {
      if (!noMes(o.createdAt)) continue;
      const cur = porVend.get(o.sellerId) ?? { nome: o.seller.name, scope: o.seller.salesModel ?? null, meta: 0, qtd: 0, valor: 0, premiacao: 0 };
      // Só as peças DESTA campanha. Com o `itemCount` do pedido aqui, uma
      // venda que misturasse campanhas batia a meta desta com peça alheia e
      // pagava a premiação na campanha errada. Ver `pecasDaCampanha`.
      const qtdPedido = pecasDaCampanha(o, c.id);
      cur.qtd += qtdPedido;
      // Premiação do pedido = peças × R$ 5,00, sem qualquer variação.
      cur.premiacao += premiacaoDoItem(qtdPedido);
      // Regra de negocio: a coluna "Valor" nao usa mais o total do pedido.
      // Agora soma os valores registrados individualmente nos itens de campanha
      // desta campanha (CampaignItem.value). Pedidos antigos, sem itens, somam 0.
      const itensDestaCampanha = (o.campaignItems ?? []).filter(
        (it: any) => it.campaignId === c.id,
      );
      cur.valor += itensDestaCampanha.reduce((a: number, it: any) => a + Number(it.value), 0);
      porVend.set(o.sellerId, cur);
    }
    const rows: CampaignPerfRow[] = [...porVend.values()]
      // Mesma regra do ranking: sem meta de itens vinculada a esta campanha, o
      // vendedor nao entra na tabela de performance (mesmo tendo vendido).
      .filter((v) => v.meta > 0)
      .map((v) => {
        const pct = v.meta > 0 ? Math.round((v.qtd / v.meta) * 100) : 0;
        return { nome: v.nome, meta: v.meta, qtd: v.qtd, valor: v.valor, premiacao: v.premiacao, pct };
      })
      .sort((a, b) => b.pct - a.pct || b.qtd - a.qtd);
    // A campanha Select mostra outra coisa: a lista de contratos vendidos, nao
    // a tabela de pecas por vendedora. Um Select nao tem "quantidade de pecas";
    // o que se confere e quem comprou, que plano e por quanto.
    //
    // A atribuicao e pela marca (`Campaign.selectBrand`), nao pelo nome: a
    // venda declara a marca na adesao e cai na campanha daquela marca. Com o
    // nome, renomear a campanha no cadastro parava a atribuicao em silencio.
    if (c.selectBrand) {
      // `rows` calculado acima nao serve aqui: ele soma `itemCount` dos pedidos
      // da campanha, e um Select nao passa pelo fluxo de pedidos, daria zero
      // em toda linha. A contagem e de contratos, e a regra e pura, em
      // `selectCampaignRows`, para o check exercita-la sem banco.
      const vendasDaMarca = selectsDoMes.filter((v) => v.brand === c.selectBrand);
      return {
        id: c.id,
        name: c.name,
        rows: selectCampaignRows(
          vendasDaMarca.map((v) => ({
            sellerId: v.responsibleId,
            sellerName: v.responsible.name,
            valor: Number(v.totalAmount),
          })),
          c.goals.map((g: any) => ({
            userId: g.userId,
            userName: g.user.name,
            targetItems: g.targetItems ?? 0,
          })),
        ),
        select: {
          vendidos: vendasDaMarca.length,
          // Meta de Selects do mes: a soma das metas de itens vinculadas a esta
          // campanha. E o mesmo campo (`targetItems`) que as outras campanhas
          // usam para "pecas": aqui um item e um Select.
          meta: c.goals.reduce((a: number, g: any) => a + (g.targetItems ?? 0), 0),
        },
      };
    }
    return { id: c.id, name: c.name, rows };
  });

  // Venda de Select do mes por vendedora, fora de qualquer campanha: o bloco do
  // dashboard mede a venda do servico, nao o cumprimento de uma campanha.
  const rankSelect = selectSellerRows(
    selectsDoMes.map((v) => ({
      sellerId: v.responsibleId,
      sellerName: v.responsible.name,
      valor: Number(v.totalAmount),
    })),
  );

  // Metas das lojas: a mesma conta do Acompanhamento Gerencial, nao uma copia
  // dela.
  //
  // Tentei somar o `porVendedor` que este arquivo ja tem em mao e nao serve:
  // ele so contem quem tem meta individual cadastrada (ver `computeRealizado`),
  // enquanto a loja responde pelo faturamento de toda vendedora que a tem como
  // principal. Agrupar aquele mapa daria, para a mesma loja e o mesmo mes, um
  // numero menor do que o Acompanhamento mostra, duas telas discordando sobre
  // dinheiro. Reescrever a soma aqui daria o mesmo risco pela outra porta: foi
  // assim que a devolucao passou a sair duas vezes do faturamento (16/11/2026).
  //
  // Uma chamada por loja porque a grade e de uma loja por construcao, e em
  // `Promise.all` para o tempo de parede ser o de uma. A celula do mes exibido
  // sai pronta, com meta, realizado e ajuste manual ja aplicados.
  const lojasAtivas = await prisma.originStore.findMany({
    where: { active: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  const metasDeLoja: LojaMetaRow[] = await Promise.all(
    lojasAtivas.map(async (l) => {
      const { grade } = await computeAcompanhamento({ year, lojaId: l.id });
      const celula = grade.loja[month - 1];
      return {
        id: l.id,
        nome: l.name,
        meta: celula.meta,
        realizado: celula.realizado,
        // Truncado, nunca arredondado, pelo mesmo motivo do painel do
        // Acompanhamento: `tierColor` vira verde exatamente em 100, e
        // arredondar 99,6 para "100%" poria o rotulo dizendo que bateu a meta
        // ao lado de uma barra azul dizendo que nao.
        pct: celula.pct === null ? null : Math.floor(celula.pct * 100),
      };
    }),
  );

  return {
    month, year, isCurrent,
    metaGeral, realizadoGeral, metaGeralPct, goalsCount: goalsGerais.length,
    ajusteManualTotal,
    // Conta so os ajustes que de fato entraram na conta: um ajuste de vendedor
    // sem meta e ignorado, e nao pode acender o aviso de "valores informados
    // manualmente" para um periodo em que nada foi alterado.
    ajustesCount: [...ajustePorUser.keys()].filter((id) => porVendedor.has(id)).length,
    maiorSemana: maior(daSemana), maiorMes: maior(doMes),
    rankGeral: buildRank(null), rankVarejo: buildRank("VAREJO"), rankAtacado: buildRank("ATACADO"),
    rankSelect, selectTotal: rankSelect.reduce((a, r) => a + r.valor, 0),
    metasDeLoja,
    campaigns, campaignPerf, updatedAt: new Date().toISOString(),
  };
}
