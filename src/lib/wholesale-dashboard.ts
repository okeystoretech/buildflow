import { prisma } from "@/lib/prisma";
import { WholesaleLeadStatus, WholesalePurchaseState, type Prisma } from "@prisma/client";
import {
  canUseWholesaleTool,
  STATUS_VIVOS,
  type WholesaleActor,
} from "@/lib/wholesale-permissions";
import { filtroDePeriodo, marcaValida } from "@/lib/wholesale-queries";
import { findRejectionCode } from "@/lib/wholesale-rejection-codes";
import { dataDaApresentacao, horaDaApresentacao } from "@/lib/wholesale-presentation";

/**
 * O painel da Análise de Clientes. Só leitura, não escreve nada.
 *
 * O escopo é o mesmo da lista, pelo mesmo motivo: um painel que soma a base
 * inteira conta pra vendedora quantas candidaturas as colegas receberam e
 * aprovaram. Número agregado parece inofensivo, mas "28 candidaturas, 19
 * aprovadas" sobre a equipe é exatamente o que ela não pode ver. Por isso o
 * where do escopo é montado aqui dentro, nunca recebido pronto, e a função
 * falha fechada quando o ator não serve.
 *
 * Não tem reconciliarRodizio() aqui, diferente do listLeadsFor. O painel é
 * leitura de conjunto, e disparar a reatribuição do rodízio ao abrir um gráfico
 * faria uma tela de métrica mexer na dona de candidatura. Quem reconcilia é a
 * lista, e é por ela que se trabalha.
 */

/** Meses mostrados no gráfico quando não há período escolhido. */
export const MESES_NO_GRAFICO = 6;

/**
 * Teto de colunas do gráfico quando tem período.
 *
 * Um intervalo de cinco anos daria sessenta colunas de dois pixels, que não é
 * gráfico, é listra. Passando do teto ficam os meses mais recentes do
 * intervalo: os KPIs continuam somando o período todo, e a tela avisa que o
 * gráfico está recortado.
 */
export const MAX_MESES_NO_GRAFICO = 12;

export interface ContagemPorStatus {
  status: WholesaleLeadStatus;
  total: number;
}

export interface ContagemPorVendedora {
  sellerId: string | null;
  nome: string;
  total: number;
  /** Quantas das candidaturas dela já compraram. */
  comprou: number;
  /**
   * Compraram sobre recebidas dela, de 0 a 100. Mesma conta da taxaDeConversao.
   *
   * Era a taxa de aprovação até 29/10/2026. O painel por vendedora passou a
   * falar de conversão a pedido do dono: aprovar é a decisão da analista,
   * converter é a venda acontecer, e é a segunda que o painel acompanha. A taxa
   * de aprovação continua na tela, mas só no total, no cartão do topo.
   */
  conversao: number;
}

export interface EntradaNoMes {
  /** "2026-10", a chave estável pra ordenar. */
  chave: string;
  /** "out/26", o rótulo curto do eixo. */
  rotulo: string;
  total: number;
}

/**
 * Uma lojista que pediu apresentação, e quando ela ficou marcada.
 *
 * Substituiu a CandidaturaRecente em 08/12/2026. Aquela existia só pro KPI
 * "Última candidatura", que saiu da tela a pedido do dono, e uma consulta que
 * ninguém mais lê é uma ida ao banco a cada carregamento por nada.
 *
 * Dia e hora vêm formatados do servidor, no fuso do negócio. toLocaleString no
 * navegador usaria o fuso de quem olha, a divergência apareceria como erro de
 * hidratação e, de brinde, mandaria a vendedora pra hora errada.
 */
export interface ApresentacaoAgendada {
  id: string;
  contactName: string;
  sellerName: string | null;
  city: string;
  state: string;
  /** "10/03", sem o ano. Ver a nota no mapeamento. */
  diaLabel: string;
  /** "14:30". */
  horaLabel: string;
  /** true só quando a lojista confirmou. Nula ainda não é "não". */
  confirmada: boolean;
}

export interface ContagemPorMotivo {
  /** O código dos 34, ou null pra reprovada de antes dele existir. */
  code: string | null;
  /** "12 — Loja sem vitrine", ou "Sem código". */
  rotulo: string;
  total: number;
}

export interface ContagemPorUf {
  /** UF em maiúsculas, ou um travessão quando a candidata não informou. */
  uf: string;
  total: number;
  /** Quantas candidaturas daquela UF já compraram. */
  comprou: number;
  /** Compraram sobre recebidas daquela UF, de 0 a 100. Via taxaDeConversao. */
  conversao: number;
}

export interface ContagemPorCidade {
  /** "Imperatriz/MA". A UF entra no rótulo porque cidade repete entre estados. */
  cidade: string;
  total: number;
  comprou: number;
  conversao: number;
}

export interface ContagemPorCanal {
  /** O valor do enum, ou travessão quando a candidatura veio de importação. */
  chave: string;
  rotulo: string;
  total: number;
  /** Deste canal sobre o total que informou canal, de 0 a 100. */
  fatia: number;
}

/** Uma média com a base que a sustenta. Sem a base, o número engana. */
export interface MediaComBase {
  media: number;
  /** Quantas candidaturas entraram na conta. */
  considerados: number;
  /** Quantas ficaram de fora por não ter o dado utilizável. */
  ignorados: number;
}

/**
 * Dias de espera em que uma candidatura em análise passa a ser "parada".
 *
 * Sete dias, não um número redondo maior. A lojista preencheu um formulário
 * esperando resposta, e uma semana é o limite em que ela ainda lembra de ter
 * mandado. Mexer aqui muda o cartão da tela e a linha do PDF de uma vez.
 */
export const DIAS_PARADA = 7;

const MS_POR_DIA = 24 * 60 * 60 * 1000;

export interface TempoDeResposta {
  /**
   * Média de dias entre chegar e ser decidida, só das já decididas do recorte.
   *
   * As pendentes ficam fora da média de propósito: não têm duração ainda, e
   * contá-las com a idade atual faria o tempo médio subir todo dia sem ninguém
   * ter demorado mais. O que elas têm é paradas e maisAntigaDias.
   */
  mediaDias: number;
  /** Quantas decisões entraram na média. É o denominador dela. */
  decididas: number;
  /** Em análise há mais de DIAS_PARADA dias. É o número que cobra ação. */
  paradas: number;
  /** Idade em dias da mais antiga ainda em análise. 0 quando não tem nenhuma. */
  maisAntigaDias: number;
}

/**
 * Quanto tempo um cadastro fica em cada etapa, por vendedora.
 *
 * São dois eixos diferentes, não dois status. "Em análise" é o eixo do status
 * (chegou, foi decidida) e "em cadência" é o eixo da compra (foi aprovada,
 * comprou ou não comprou). Desde 30/10/2026 a compra saiu do status, e tratar
 * os dois como uma lista só de status dá um número que não existe.
 *
 * Só entra quem já saiu da etapa, mesma regra do TempoDeResposta e pelo mesmo
 * motivo: somar quem ainda está lá com a idade de hoje faria a média subir
 * sozinha todo dia em que ninguém decidisse nada, e pareceria que alguém
 * demorou mais. Quem não concluiu nenhuma aparece com qtd: 0, e a tela mostra
 * travessão em vez de um zero que se lê como "instantâneo".
 */
export interface TempoPorVendedora {
  sellerId: string | null;
  nome: string;
  /** Média de dias entre chegar e ser decidida. */
  analiseDias: number;
  /** Quantas decisões entraram na média da análise. O denominador dela. */
  analiseQtd: number;
  /** Média de dias entre ser aprovada e sair da régua (comprou / não comprou). */
  cadenciaDias: number;
  /** Quantas saídas entraram na média da cadência. O denominador dela. */
  cadenciaQtd: number;
}

export interface FiltrosDoPainel {
  de?: string;
  ate?: string;
  /** Id da vendedora. Só a Gestão escolhe: ver resumoDoAtacado. */
  vendedora?: string;
  /** Marca de origem do cadastro. Texto livre da URL, ver marcaValida. */
  marca?: string;
  /**
   * UF e cidade da loja da candidata.
   *
   * Entraram em 29/10/2026, junto do filtro de Cidade. São recortes geográficos
   * limpos, e por isso alimentam o painel. Status, busca e motivo não entram
   * porque distorceriam: filtrar por "aprovado" deixa a taxa de aprovação em
   * 100% e a barra de status com uma fatia só.
   *
   * Sem isto, escolher uma cidade mudaria a tabela e deixaria os números acima
   * dela intactos, o que se lê como defeito e não como recorte.
   */
  estado?: string;
  cidade?: string;
}

/**
 * O recorte em palavras, pra capa do relatório.
 *
 * O PDF sai da mesma URL da tela, então sem esta linha dois arquivos com o
 * mesmo título trazem números diferentes e ninguém descobre por quê. É a mesma
 * razão pela qual o relatório de vendas imprime os filtros aplicados.
 *
 * "Todo o histórico" quando não tem período, e não um intervalo inventado: a
 * tela abre sem recorte desde 03/11/2026, e um PDF anunciando o mês vigente
 * mentiria sobre o que somou.
 *
 * O nomeVendedora chega resolvido de fora, porque quem consulta o nome é quem
 * tem o banco à mão. O id sozinho não diz nada a quem lê o papel.
 */
export function descreverRecorte(
  filtros: FiltrosDoPainel,
  nomeVendedora?: string | null,
): string {
  const de = (filtros.de ?? "").trim();
  const ate = (filtros.ate ?? "").trim();
  const br = (iso: string) => iso.split("-").reverse().join("/");

  const partes: string[] = [
    de && ate ? `de ${br(de)} a ${br(ate)}`
    : de ? `desde ${br(de)}`
    : ate ? `até ${br(ate)}`
    : "todo o histórico",
  ];
  if (nomeVendedora) partes.push(`vendedora: ${nomeVendedora}`);
  const marca = marcaValida(filtros.marca);
  if (marca) partes.push(`marca: ${marca}`);
  const estado = (filtros.estado ?? "").trim();
  if (estado.length === 2) partes.push(`UF: ${estado.toUpperCase()}`);
  const cidade = (filtros.cidade ?? "").trim();
  if (cidade) partes.push(`cidade: ${cidade}`);
  return partes.join(" · ");
}

export interface ResumoDoAtacado {
  total: number;
  porStatus: ContagemPorStatus[];
  porVendedora: ContagemPorVendedora[];
  entradasPorMes: EntradaNoMes[];
  /**
   * As apresentações marcadas desta fatia, da mais recente pra mais antiga.
   *
   * Lista e não contagem: o agendaram já diz quantas são. Esta responde quem,
   * que era a pergunta que a vendedora ia caçar na fila uma a uma.
   */
  apresentacoes: ApresentacaoAgendada[];
  /** As reprovações desta fatia, por motivo, da mais frequente pra menos. */
  porMotivo: ContagemPorMotivo[];
  /**
   * Volume e conversão por UF da loja, da que mais recebeu pra que menos.
   *
   * É a pergunta "onde vale investir", a única do relatório gerencial que a tela
   * não respondia. UF e cidade já eram filtro desde 29/10/2026, mas a Gestão
   * tinha que adivinhar qual escolher pra achar a praça que converte.
   */
  porUf: ContagemPorUf[];
  /**
   * As praças onde mais se vendeu, ordenadas por compras e não por
   * candidaturas. "De onde chegam inscrições" e "onde vendemos" são perguntas
   * diferentes, e o relatório gerencial pede a segunda.
   */
  porCidade: ContagemPorCidade[];
  /** Por onde as candidatas nos acharam, e quantas não informaram. */
  canais: { canais: ContagemPorCanal[]; informaram: number; ignorados: number };
  /** Média de funcionários das lojas da base. Campo é texto livre, ver a base. */
  funcionarios: MediaComBase;
  /** Investimento pretendido médio, estimado pelo meio de cada faixa. */
  investimento: MediaComBase;
  /** Dias médios na régua de contato, da base inteira. */
  acompanhamento: MediaComBase;
  /** Quanto a equipe demora pra decidir, e o que está parado. */
  tempo: TempoDeResposta;
  /**
   * Quanto um cadastro fica em análise e em cadência, por vendedora.
   *
   * Responde "quem está segurando a fila", que o tempo agregado não responde:
   * média de equipe bonita esconde uma vendedora com tudo parado.
   */
  temposPorVendedora: TempoPorVendedora[];
  /**
   * Taxa de aprovação: aprovadas sobre total recebido, de 0 a 100.
   *
   * Chamava conversao até 28/10/2026. Renomeei porque a tela passou a ter duas
   * taxas, esta e a conversão de verdade (comprou sobre recebidas), e um campo
   * chamado "conversao" guardando a aprovação seria a troca mais fácil de fazer
   * sem ninguém notar.
   */
  aprovacao: number;
  /**
   * Quantas estão em APROVADO.
   *
   * Era APROVADO mais COMPROU até 30/10/2026, somados à mão por uma constante
   * chamada APROVADAS, porque quem comprava deixava de estar em APROVADO e
   * esquecer a soma fazia a taxa de aprovação cair a cada venda fechada. Com a
   * compra em eixo próprio a armadilha morreu: aprovada continua aprovada
   * depois de comprar, e a contagem é direta.
   */
  aprovadas: number;
  /**
   * Taxa de conversão: quem comprou sobre total recebido, de 0 a 100.
   *
   * Regra nova de 28/10/2026. Antes, "conversão" era aprovadas sobre recebidas,
   * que é o que hoje se chama taxa de aprovação. Aprovar é dizer sim, converter
   * é a lojista comprar. São duas perguntas, e a tela mostra as duas.
   */
  conversao: number;
  /** Quantas já compraram. É o numerador da conversão. */
  comprou: number;
  /**
   * Quantas escolheram data e hora pra apresentação no formulário.
   *
   * Mesmo recorte de todo número desta tela (período, marca, UF, cidade e o
   * escopo do ator), porque sai do mesmo where.
   */
  agendaram: number;
  /**
   * Destas, quantas a cliente confirmou que vem.
   *
   * É o número grande do cartão, por decisão do dono em 02/12/2026: agendar não
   * é comparecer. Ele só sobe, porque conta presentationConfirmed === true e
   * mais nada. Ver contagemDeApresentacoes.
   */
  confirmadas: number;
}

const VAZIO: ResumoDoAtacado = {
  total: 0,
  porStatus: [],
  porVendedora: [],
  entradasPorMes: [],
  apresentacoes: [],
  porMotivo: [],
  porUf: [],
  porCidade: [],
  canais: { canais: [], informaram: 0, ignorados: 0 },
  funcionarios: { media: 0, considerados: 0, ignorados: 0 },
  investimento: { media: 0, considerados: 0, ignorados: 0 },
  acompanhamento: { media: 0, considerados: 0, ignorados: 0 },
  tempo: { mediaDias: 0, decididas: 0, paradas: 0, maisAntigaDias: 0 },
  temposPorVendedora: [],
  aprovacao: 0,
  aprovadas: 0,
  conversao: 0,
  comprou: 0,
  agendaram: 0,
  confirmadas: 0,
};

/**
 * O where do escopo. É a única coisa que impede uma vendedora de ver o painel
 * da equipe. Exportado e puro pra poder ser conferido por script: é regra de
 * segurança, e regra de segurança que nenhum teste toca é regra que se perde
 * na primeira refatoração calada.
 */
export function escopoDoAtor(actor: WholesaleActor): Prisma.WholesaleLeadWhereInput {
  return actor.role === "GESTAO" ? {} : { sellerId: actor.userId };
}

/**
 * Uma contagem sobre o total recebido, de 0 a 100 com uma casa.
 *
 * Serve às duas taxas da tela, aprovação (aprovadas sobre recebidas) e
 * conversão (compraram sobre recebidas), porque é a mesma conta com numeradores
 * diferentes. O nome fala de conversão porque é mais velho que a distinção. O
 * que importa é o denominador, que é sempre o total recebido.
 *
 * Como foi especificado, e não sobre as decididas: as que ainda estão em
 * análise contam no denominador. Base zero devolve 0, nunca NaN, senão uma tela
 * nova mostra "NaN%" no primeiro dia.
 */
export function taxaDeConversao(numerador: number, total: number): number {
  return total === 0 ? 0 : Math.round((numerador / total) * 1000) / 10;
}

export interface ContagemDeApresentacoes {
  agendaram: number;
  confirmadas: number;
}

/**
 * Agendadas e confirmadas, lidas do groupBy por presentationConfirmed.
 *
 * Uma consulta pros dois números, não duas contagens: as linhas são as mesmas
 * (as que têm presentationAt) e o que muda é só qual balde recebe a soma.
 *
 * Só true conta como confirmada. O campo tem três estados (ver o schema), e o
 * balde null, o "ninguém perguntou ainda", é o maior de todos enquanto o fluxo
 * do vídeo não existir. Um !== false aqui contaria toda apresentação
 * recém-agendada como confirmada, e o cartão nasceria inflado sem nada na tela
 * pra denunciar.
 *
 * Pura e exportada pra ser conferida por script, igual ao agrupaPorMotivo: são
 * três baldes, dois somam de um jeito e um do outro, e erro aqui não derruba
 * tela nenhuma. Só mostra um número errado, que é o pior jeito de falhar.
 */
export function contagemDeApresentacoes(
  linhas: { presentationConfirmed: boolean | null; _count: { _all: number } }[],
): ContagemDeApresentacoes {
  let agendaram = 0;
  let confirmadas = 0;
  for (const l of linhas) {
    agendaram += l._count._all;
    if (l.presentationConfirmed === true) confirmadas += l._count._all;
  }
  return { agendaram, confirmadas };
}

/**
 * As linhas (vendedora x estado de compra) do groupBy viram uma linha por
 * vendedora, com total, quantas compraram e a taxa de conversão dela.
 *
 * Agrupa por purchaseState e não por status: a compra saiu do eixo do status em
 * 30/10/2026. O total segue certo porque toda candidatura tem um purchaseState
 * (a coluna é NOT NULL com default), então somar as linhas de uma vendedora
 * ainda dá tudo que ela recebeu, inclusive o que nem foi analisado.
 *
 * Puro e exportado pelo mesmo motivo da taxaDeConversao: é a conta que o painel
 * mostra, e conta que script nenhum confere é conta que se perde numa
 * refatoração. Ordenado por volume, porque quem lê por taxa reordena na tela e
 * o lider ("quem mais recebeu") depende desta ordem.
 */
export function agrupaPorVendedora(
  linhas: {
    sellerId: string | null;
    purchaseState: WholesalePurchaseState;
    _count: { _all: number };
  }[],
  nomes: Map<string, string>,
): ContagemPorVendedora[] {
  // Chave de string porque null (sem dona) também é uma linha do painel.
  const porDona = new Map<string, { total: number; comprou: number }>();
  for (const l of linhas) {
    const chave = l.sellerId ?? "";
    const acc = porDona.get(chave) ?? { total: 0, comprou: 0 };
    acc.total += l._count._all;
    if (l.purchaseState === WholesalePurchaseState.COMPROU) acc.comprou += l._count._all;
    porDona.set(chave, acc);
  }
  return [...porDona.entries()]
    .map(([chave, { total, comprou }]) => ({
      sellerId: chave || null,
      // Sem dona quer dizer que chegou pelo link geral sem nenhuma vendedora
      // ativa pra receber. É aviso de operação, e sai da lista quando alguém é
      // ativada. Por isso aparece nomeado em vez de escondido.
      nome: chave ? (nomes.get(chave) ?? "Vendedora removida") : "Sem vendedora",
      total,
      comprou,
      conversao: taxaDeConversao(comprou, total),
    }))
    .sort((a, b) => b.total - a.total);
}

/**
 * As linhas (UF x estado de compra) do groupBy viram uma linha por UF, com
 * total, quantas compraram e a conversão da praça.
 *
 * Mesma forma do agrupaPorVendedora, e pelo mesmo motivo: é a conta que a tela
 * e o PDF mostram, e conta que script nenhum confere é conta que se perde numa
 * refatoração.
 *
 * UF vazia vira travessão em vez de sumir. A LP grava state como texto e
 * cadastro antigo chegou sem ele. Escondendo a linha, as parcelas não fecham
 * com o total recebido, e diferença inexplicada é pior que linha a mais.
 *
 * Ordenado por volume, porque a Gestão lê "de onde vem gente" antes de "onde
 * converte", e a conversão de uma UF com uma candidatura só daria 0% ou 100% no
 * topo de uma lista ordenada por taxa.
 */
export function agrupaPorUf(
  linhas: {
    state: string;
    purchaseState: WholesalePurchaseState;
    _count: { _all: number };
  }[],
): ContagemPorUf[] {
  const porUf = new Map<string, { total: number; comprou: number }>();
  for (const l of linhas) {
    const chave = (l.state ?? "").trim().toUpperCase() || "—";
    const acc = porUf.get(chave) ?? { total: 0, comprou: 0 };
    acc.total += l._count._all;
    if (l.purchaseState === WholesalePurchaseState.COMPROU) acc.comprou += l._count._all;
    porUf.set(chave, acc);
  }
  return [...porUf.entries()]
    .map(([uf, { total, comprou }]) => ({
      uf,
      total,
      comprou,
      conversao: taxaDeConversao(comprou, total),
    }))
    .sort((a, b) => b.total - a.total || a.uf.localeCompare(b.uf, "pt-BR"));
}

/**
 * As cidades, ordenadas por quem mais comprou, não por quem mais se candidatou.
 *
 * A ordem é a pergunta: "onde vendemos" e "de onde chegam candidaturas" são
 * coisas diferentes, e a praça com 80 inscrições e nenhuma compra não é a
 * cidade de maior volume. O total vai junto pra conversão poder ser lida.
 *
 * Chave é cidade/UF, nunca a cidade sozinha: existem sete Santa Luzia no
 * Brasil, e somá-las cria uma praça que não existe. O texto é normalizado
 * (espaços, caixa) porque vem digitado à mão pela candidata, e "Imperatriz" e
 * "imperatriz " são a mesma cidade.
 */
export function agruparPorCidade(
  linhas: {
    city: string | null;
    state: string | null;
    purchaseState: WholesalePurchaseState;
    _count: { _all: number };
  }[],
): ContagemPorCidade[] {
  const mapa = new Map<string, { total: number; comprou: number }>();
  for (const l of linhas) {
    const cid = (l.city ?? "").trim().replace(/\s+/g, " ");
    const uf = (l.state ?? "").trim().toUpperCase();
    // Sem cidade a linha não vira praça. "—/MA" não é lugar nenhum e só
    // poluiria o topo da lista, que é justamente o que o relatório mostra.
    if (!cid) continue;
    const chave = uf ? `${titulo(cid)}/${uf}` : titulo(cid);
    const acc = mapa.get(chave) ?? { total: 0, comprou: 0 };
    acc.total += l._count._all;
    if (l.purchaseState === WholesalePurchaseState.COMPROU) acc.comprou += l._count._all;
    mapa.set(chave, acc);
  }
  return [...mapa.entries()]
    .map(([cidade, { total, comprou }]) => ({
      cidade,
      total,
      comprou,
      conversao: taxaDeConversao(comprou, total),
    }))
    .sort((a, b) => b.comprou - a.comprou || b.total - a.total || a.cidade.localeCompare(b.cidade, "pt-BR"));
}

/** "boa vista do gurupi" -> "Boa Vista do Gurupi". */
function titulo(s: string): string {
  const minusculas = new Set(["de", "da", "do", "das", "dos", "e"]);
  return s
    .toLowerCase()
    .split(" ")
    .map((p, i) => (i > 0 && minusculas.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join(" ");
}

const ROTULO_CANAL: Record<string, string> = {
  INSTAGRAM: "Instagram",
  SITE: "Site",
  INDICACAO: "Indicação",
  OUTRO: "Outro",
};

/**
 * Por onde as candidatas nos acharam, do mais comum ao menos.
 *
 * A fatia é sobre quem informou, não sobre o total. Candidatura importada de
 * planilha antiga não tem o campo, e deixá-la no denominador faz o Instagram
 * "cair" só porque entrou um lote velho. Quantas não informaram sai em
 * ignorados, pra base continuar visível.
 */
export function agruparPorCanal(
  linhas: { foundUs: string | null; _count: { _all: number } }[],
): { canais: ContagemPorCanal[]; informaram: number; ignorados: number } {
  let informaram = 0;
  let ignorados = 0;
  const mapa = new Map<string, number>();
  for (const l of linhas) {
    const n = l._count._all;
    if (!l.foundUs) {
      ignorados += n;
      continue;
    }
    informaram += n;
    mapa.set(l.foundUs, (mapa.get(l.foundUs) ?? 0) + n);
  }
  const canais = [...mapa.entries()]
    .map(([chave, total]) => ({
      chave,
      // Cai no valor cru quando o enum ganhar um membro novo. "undefined" num
      // relatório gerencial é pior que sigla sem tradução.
      rotulo: ROTULO_CANAL[chave] ?? chave,
      total,
      fatia: taxaDeConversao(total, informaram),
    }))
    .sort((a, b) => b.total - a.total || a.rotulo.localeCompare(b.rotulo, "pt-BR"));
  return { canais, informaram, ignorados };
}

/**
 * Quantas pessoas, em média, trabalham nas lojas da base.
 *
 * O campo é texto livre no cadastro, e chega de tudo: "2", "Eu", "Dois",
 * "Nenhum", "estou começando agora". Leio o primeiro número inteiro e ignoro o
 * resto. Traduzir "Dois" pra 2 e "Eu" pra 1 seria interpretar o que a candidata
 * quis dizer, e relatório gerencial não faz isso caladinho. Quantas ficaram de
 * fora vai em ignorados, pra média ser lida com a base dela.
 *
 * Teto de 500 porque um "20000" digitado por engano move a média da base
 * inteira sozinho, e nenhuma loja da carteira tem mais de 500 funcionários.
 */
const TETO_FUNCIONARIOS = 500;

export function mediaDeFuncionarios(valores: (string | null)[]): MediaComBase {
  let soma = 0;
  let considerados = 0;
  let ignorados = 0;
  for (const v of valores) {
    const m = /\d+/.exec(v ?? "");
    const n = m ? Number(m[0]) : Number.NaN;
    if (!Number.isFinite(n) || n > TETO_FUNCIONARIOS) {
      ignorados += 1;
      continue;
    }
    soma += n;
    considerados += 1;
  }
  return {
    media: considerados === 0 ? 0 : Math.round((soma / considerados) * 10) / 10,
    considerados,
    ignorados,
  };
}

/**
 * O meio de cada faixa de investimento, em reais.
 *
 * ACIMA_10K não tem teto, então entra pelo piso, 10.000. A média sai
 * subestimada de propósito: chutar um teto inventaria dinheiro que ninguém
 * declarou, e número conservador em relatório gerencial erra pro lado que não
 * cria expectativa.
 */
const MEIO_DA_FAIXA: Record<string, number> = {
  ATE_3K: 1_500,
  DE_3_A_5K: 4_000,
  DE_5_A_10K: 7_500,
  ACIMA_10K: 10_000,
};

/**
 * Quanto a base pretende investir, em média.
 *
 * É estimativa, não medida: o cadastro guarda a faixa e não o valor, e média de
 * faixas só pode ser a média dos meios delas. Quem lê o relatório precisa saber
 * disso, e é por isso que o rótulo no PDF diz "estimada".
 */
export function mediaDeInvestimento(
  linhas: { investmentBand: string | null; _count: { _all: number } }[],
): MediaComBase {
  let soma = 0;
  let considerados = 0;
  let ignorados = 0;
  for (const l of linhas) {
    const meio = l.investmentBand ? MEIO_DA_FAIXA[l.investmentBand] : undefined;
    if (meio === undefined) {
      ignorados += l._count._all;
      continue;
    }
    soma += meio * l._count._all;
    considerados += l._count._all;
  }
  return {
    media: considerados === 0 ? 0 : Math.round(soma / considerados),
    considerados,
    ignorados,
  };
}

/**
 * Tempo de resposta do recorte: média das decididas, e o que está parado.
 *
 * Dois grupos, nunca misturados. A média olha pra trás (quanto demorou de fato)
 * e só conta quem tem decidedAt. O que está parado olha pra agora (quem espera
 * há mais de DIAS_PARADA dias) e só conta quem está em EM_ANALISE. CUIDADO é
 * decisão tomada, e tratá-lo como fila faria o número cobrar ação sobre
 * candidatura já julgada.
 *
 * decidedAt ausente numa decidida é ignorado calado: são as decisões de antes
 * da coluna existir, e somá-las como zero dia puxa a média pra baixo exatamente
 * onde ela precisa ser confiável.
 *
 * Pura e exportada pra poder ser conferida por script, como as outras contas do
 * painel. O agora entra por parâmetro pelo mesmo motivo: teste de tempo com
 * new Date() dentro da função não existe.
 */
export function tempoDeResposta(
  linhas: { createdAt: Date; decidedAt: Date | null; status: WholesaleLeadStatus }[],
  agora: Date,
): TempoDeResposta {
  let somaDias = 0;
  let decididas = 0;
  let paradas = 0;
  let maisAntigaDias = 0;

  for (const l of linhas) {
    if (l.decidedAt) {
      // Negativo não existe em dado são, que seria decidir antes de chegar,
      // mas um decidedAt importado errado joga a média pra baixo sem avisar.
      const dias = Math.max(0, (l.decidedAt.getTime() - l.createdAt.getTime()) / MS_POR_DIA);
      somaDias += dias;
      decididas++;
      continue;
    }
    if (l.status !== WholesaleLeadStatus.EM_ANALISE) continue;
    const idade = Math.max(0, (agora.getTime() - l.createdAt.getTime()) / MS_POR_DIA);
    if (idade > DIAS_PARADA) paradas++;
    if (idade > maisAntigaDias) maisAntigaDias = idade;
  }

  return {
    mediaDias: decididas === 0 ? 0 : Math.round((somaDias / decididas) * 10) / 10,
    decididas,
    paradas,
    maisAntigaDias: Math.floor(maisAntigaDias),
  };
}

/**
 * O tempo em cada etapa, por vendedora.
 *
 * Só conta quem já saiu da etapa, e por isso não recebe agora: não tem nada
 * aqui que dependa de que horas são. Mesma regra do tempoDeResposta: as
 * pendentes não têm duração ainda, e contá-las com a idade de hoje faz a média
 * subir sozinha todo dia em que ninguém decidir nada.
 *
 * Cadência só pra aprovada. purchaseState tem default CADENCIA, então toda
 * candidatura nasce "em cadência" no banco, inclusive a reprovada e a que nem
 * foi analisada. Mas a régua de contato só existe depois do sim. Sem este
 * filtro, o tempo de cadência de uma reprovada entra na média.
 *
 * A saída da cadência vem do diário (WholesaleLeadEvent), não do cadastro: o
 * lead guarda só o estado atual da compra, sem a data em que ele mudou. Lead
 * que saiu da régua e não tem evento (dado anterior ao diário) é ignorado
 * calado, do mesmo jeito que o tempoDeResposta ignora decidedAt ausente. Somar
 * como zero dia puxa a média pra baixo justo onde ela precisa ser confiável.
 *
 * Pura e exportada pra ser conferida por script, como as outras contas do
 * painel.
 */
/**
 * O tempo de acompanhamento da base inteira: quantos dias, em média, uma
 * candidatura aprovada passa na régua de contato até a compra ser decidida.
 *
 * É a mesma conta do cadenciaDias no temposPorVendedora, sem separar por dona,
 * e por isso reusa a função em vez de refazer. Duas implementações da mesma
 * média divergem na primeira correção que só uma das duas recebe. A média é
 * ponderada pela quantidade de cada dona, e não a média das médias: a dona com
 * uma aprovada pesaria igual à que tem cinquenta.
 *
 * Só entra quem já saiu da régua, herdado da função de origem: somar quem ainda
 * está sendo acompanhado faz a média subir sozinha todo dia em que ninguém
 * decidir nada.
 */
export function mediaDeAcompanhamento(porVendedora: TempoPorVendedora[]): MediaComBase {
  let soma = 0;
  let considerados = 0;
  for (const v of porVendedora) {
    soma += v.cadenciaDias * v.cadenciaQtd;
    considerados += v.cadenciaQtd;
  }
  return {
    media: considerados === 0 ? 0 : Math.round((soma / considerados) * 10) / 10,
    considerados,
    // Nada é "ignorado" aqui. Quem não saiu da régua não é dado faltando, é
    // acompanhamento em curso. Zerado só pro tipo continuar o mesmo.
    ignorados: 0,
  };
}

export function temposPorVendedora(
  linhas: {
    id: string;
    sellerId: string | null;
    createdAt: Date;
    decidedAt: Date | null;
    status: WholesaleLeadStatus;
    purchaseState: WholesalePurchaseState;
  }[],
  /** leadId e quando ele saiu da cadência, lido do diário de eventos. */
  saidaDaCadencia: Map<string, Date>,
  nomes: Map<string, string>,
): TempoPorVendedora[] {
  // Chave de string porque null (sem dona) também é uma linha do painel.
  const porDona = new Map<
    string,
    { somaAnalise: number; qtdAnalise: number; somaCadencia: number; qtdCadencia: number }
  >();

  for (const l of linhas) {
    const chave = l.sellerId ?? "";
    const acc = porDona.get(chave) ?? {
      somaAnalise: 0,
      qtdAnalise: 0,
      somaCadencia: 0,
      qtdCadencia: 0,
    };

    if (l.decidedAt) {
      // Negativo não existe em dado são, que seria decidir antes de chegar,
      // mas uma data importada errada puxa a média pra baixo sem avisar.
      acc.somaAnalise += Math.max(0, (l.decidedAt.getTime() - l.createdAt.getTime()) / MS_POR_DIA);
      acc.qtdAnalise++;
    }

    if (
      l.status === WholesaleLeadStatus.APROVADO &&
      l.decidedAt &&
      l.purchaseState !== WholesalePurchaseState.CADENCIA
    ) {
      const saida = saidaDaCadencia.get(l.id);
      if (saida) {
        acc.somaCadencia += Math.max(0, (saida.getTime() - l.decidedAt.getTime()) / MS_POR_DIA);
        acc.qtdCadencia++;
      }
    }

    porDona.set(chave, acc);
  }

  const media = (soma: number, qtd: number) => (qtd === 0 ? 0 : Math.round((soma / qtd) * 10) / 10);

  return [...porDona.entries()]
    .map(([chave, a]) => ({
      sellerId: chave || null,
      nome: chave ? (nomes.get(chave) ?? "Vendedora removida") : "Sem vendedora",
      analiseDias: media(a.somaAnalise, a.qtdAnalise),
      analiseQtd: a.qtdAnalise,
      cadenciaDias: media(a.somaCadencia, a.qtdCadencia),
      cadenciaQtd: a.qtdCadencia,
    }))
    // Por volume de decisões, igual ao agrupaPorVendedora: o bloco fica do
    // lado do "Por vendedora" e as linhas precisam bater na leitura. Ordenar
    // pela demora poria no topo quem decidiu uma só.
    .sort((a, b) => b.analiseQtd - a.analiseQtd || a.nome.localeCompare(b.nome, "pt-BR"));
}

function mesDe(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

function bucketDoMes(d: Date): EntradaNoMes {
  return {
    chave: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
    rotulo: d
      .toLocaleDateString("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" })
      .replace(".", ""),
    total: 0,
  };
}

/**
 * As colunas do gráfico, do mês mais antigo ao mais novo, com zero nos vazios.
 *
 * Sem período: os últimos MESES_NO_GRAFICO meses. Com período: os meses que ele
 * abrange, que é o que faz o gráfico contar a mesma história dos KPIs ao lado.
 * Gráfico preso em 6 meses ao lado de indicadores filtrados por outro intervalo
 * são dois números diferentes na mesma tela, e ninguém descobre qual dos dois
 * está certo.
 *
 * Os meses sem candidatura precisam aparecer. Um gráfico que só desenha os
 * meses com dado encosta duas colunas distantes lado a lado e some com o mês em
 * que ninguém chegou, que é justamente o que um painel de entrada existe pra
 * mostrar.
 */
/**
 * As reprovações por motivo, da mais frequente pra menos.
 *
 * Pura e exportada pelo mesmo motivo do agrupaPorVendedora: é a conta que o
 * painel mostra, e conta que script nenhum confere é conta que se perde na
 * primeira refatoração calada.
 *
 * Motivo nulo vira "Sem código" em vez de sumir. São as reprovadas de antes do
 * código ser obrigatório, e escondê-las faz as parcelas não fecharem com o
 * total de reprovações. Diferença inexplicada é pior que linha a mais.
 *
 * O rótulo traz o código junto do texto ("12 — Loja sem vitrine") porque é pelo
 * código que a Gestão filtra a lista, na tela ao lado.
 */
export function agrupaPorMotivo(
  linhas: { rejectionCode: string | null; _count: { _all: number } }[],
): ContagemPorMotivo[] {
  return linhas
    .map(({ rejectionCode, _count }) => {
      const achado = rejectionCode ? findRejectionCode(rejectionCode) : null;
      return {
        code: rejectionCode,
        rotulo:
          !rejectionCode ? "Sem código"
          : achado ? `${rejectionCode} — ${achado.label}`
          // Código gravado que não existe mais na taxonomia. Mostrar o código
          // cru é mais honesto que omitir a linha.
          : `${rejectionCode} — motivo desconhecido`,
        total: _count._all,
      };
    })
    .sort((a, b) => b.total - a.total || (a.code ?? "").localeCompare(b.code ?? ""));
}

export function bucketsDeMes(agora: Date, de?: string, ate?: string): EntradaNoMes[] {
  const fimPedido = (ate ?? "").trim() ? new Date(`${ate}T12:00:00Z`) : agora;
  const fim = mesDe(Number.isNaN(fimPedido.getTime()) ? agora : fimPedido);

  const dePedido = (de ?? "").trim() ? new Date(`${de}T12:00:00Z`) : null;
  const inicioBruto =
    dePedido && !Number.isNaN(dePedido.getTime())
      ? mesDe(dePedido)
      : new Date(Date.UTC(fim.getUTCFullYear(), fim.getUTCMonth() - (MESES_NO_GRAFICO - 1), 1));

  // Período invertido não pode gerar lista vazia nem laço infinito. Cai no mês
  // final sozinho, e o filtro devolve zero candidatura de qualquer forma.
  const inicio = inicioBruto > fim ? fim : inicioBruto;

  const buckets: EntradaNoMes[] = [];
  const cursor = new Date(inicio);
  while (cursor <= fim) {
    buckets.push(bucketDoMes(cursor));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  // Passando do teto ficam os mais recentes, que é a ponta que interessa.
  return buckets.slice(-MAX_MESES_NO_GRAFICO);
}

export async function resumoDoAtacado(
  actor: WholesaleActor,
  filtros: FiltrosDoPainel = {},
  agora: Date = new Date(),
): Promise<ResumoDoAtacado> {
  if (!canUseWholesaleTool(actor)) return VAZIO;
  // Falha fechada, igual ao listLeadsFor. No Prisma, sellerId: undefined não
  // filtra nada, então um ator sem id entrega a base inteira pra quem não é
  // Gestão. O tipo impede isso hoje. Esta linha impede também no dia em que
  // alguém montar o ator a partir de um select parcial.
  if (actor.role !== "GESTAO" && !actor.userId) return VAZIO;

  const ehGestao = actor.role === "GESTAO";
  const vendedora = (filtros.vendedora ?? "").trim();
  const marca = marcaValida(filtros.marca);
  const estado = (filtros.estado ?? "").trim();
  const cidade = (filtros.cidade ?? "").trim();
  const where: Prisma.WholesaleLeadWhereInput = {
    // O escopo vem primeiro, e o filtro de vendedora só se aplica depois dele e
    // só pra Gestão. Mesma regra do listLeadsFor. Pra quem é de Vendas o
    // sellerId já está fixado no próprio id, e um ?vendedora=<outro> na barra de
    // endereços não alarga nada, porque a chave seguinte sobrescreveria o
    // escopo. É a diferença entre um filtro e um vazamento.
    ...escopoDoAtor(actor),
    ...(ehGestao && vendedora ? { sellerId: vendedora } : {}),
    // Marca: o painel e a tabela ficam na mesma tela, lendo os mesmos filtros
    // da URL. Sem esta linha, escolher uma marca muda a lista e deixa os números
    // acima dela intactos, o que se lê como defeito e não como recorte.
    ...(marca ? { brand: marca } : {}),
    // As mesmas regras do listLeadsFor, e não é coincidência: o painel e a
    // tabela ficam na mesma tela lendo os mesmos filtros, então as duas
    // consultas têm que entender a URL do mesmo jeito. UF em maiúsculas, que é
    // como a LP grava. Cidade sem diferenciar maiúsculas, porque ela é texto
    // livre e a mesma cidade existe na base em duas caixas.
    ...(estado.length === 2 ? { state: estado.toUpperCase() } : {}),
    ...(cidade ? { city: { equals: cidade, mode: "insensitive" as const } } : {}),
    ...filtroDePeriodo(filtros.de, filtros.ate),
  };

  const entradasPorMes = bucketsDeMes(agora, filtros.de, filtros.ate);
  // A janela do gráfico começa no primeiro dia do mês mais antigo mostrado,
  // que, com período longo, é mais recente que o início do período.
  const [anoJanela, mesJanela] = (entradasPorMes[0]?.chave ?? "").split("-");
  const inicioJanela = anoJanela
    ? new Date(Date.UTC(Number(anoJanela), Number(mesJanela) - 1, 1))
    : new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), 1));

  const [
    total,
    statusRaw,
    vendedoraRaw,
    naJanela,
    apresentacoesAgendadasRaw,
    motivoRaw,
    comprou,
    apresentacoesRaw,
    ufRaw,
    cidadeRaw,
    canalRaw,
    investimentoRaw,
    prazos,
    saidasDaCadencia,
  ] = await Promise.all([
    prisma.wholesaleLead.count({ where }),
    prisma.wholesaleLead.groupBy({ by: ["status"], where, _count: { _all: true } }),
    // Agrupado por vendedora e estado de compra na mesma consulta: a conversão
    // dela é compraram sobre recebidas, e separar em duas queries daria duas
    // idas ao banco pra cruzar números que já vêm juntos.
    //
    // Roda pra todo papel, e isso não alarga nada: o where acima já começa pelo
    // escopo, então pra quem não é Gestão este groupBy só pode devolver a linha
    // do próprio sellerId. É o que deixa a vendedora ver a conversão dela sem
    // ver a das colegas.
    prisma.wholesaleLead.groupBy({
      by: ["sellerId", "purchaseState"],
      where,
      _count: { _all: true },
    }),
    // Só a janela do gráfico sai do banco, e só a coluna da data. A contagem
    // por mês é feita em memória sobre um recorte limitado, em vez de SQL cru.
    prisma.wholesaleLead.findMany({
      where: { ...where, createdAt: { gte: inicioJanela } },
      select: { createdAt: true },
    }),
    // Quem pediu apresentação, e pra quando. Herda o mesmo where, então a
    // vendedora vê as dela e a Gestão vê as da equipe, já recortadas por período
    // e marca como todo número desta tela.
    //
    // Teto de 12, que é o que o cartão mostra sem virar uma tela de rolagem
    // dentro de outra. Quantas existem no total já está em agendaram, no KPI
    // "Confirmadas" ao lado, então cortar aqui não esconde a grandeza, só a
    // enumeração.
    //
    // Ocupa o lugar da antiga consulta de recentes, que alimentava só o KPI
    // "Última candidatura", retirado a pedido do dono em 08/12/2026.
    prisma.wholesaleLead.findMany({
      where: { ...where, presentationAt: { not: null } },
      orderBy: { presentationAt: "desc" },
      take: 12,
      select: {
        id: true,
        contactName: true,
        city: true,
        state: true,
        presentationAt: true,
        presentationConfirmed: true,
        seller: { select: { name: true } },
      },
    }),
    // As reprovações por motivo. Herda o mesmo where: o escopo do ator e o
    // período já vêm aplicados, então uma vendedora vê os motivos dela e não os
    // da equipe.
    prisma.wholesaleLead.groupBy({
      by: ["rejectionCode"],
      where: { ...where, status: WholesaleLeadStatus.REPROVADO },
      _count: { _all: true },
    }),
    // O numerador da conversão total, no eixo da compra.
    //
    // Consulta própria em vez de sair do groupBy por status: são eixos
    // diferentes desde 30/10/2026, e espremer os dois num groupBy de duas
    // colunas só pra economizar uma contagem daria uma matriz
    // status x purchaseState que ninguém usa.
    prisma.wholesaleLead.count({
      where: { ...where, purchaseState: WholesalePurchaseState.COMPROU },
    }),
    // Agendadas e confirmadas numa consulta só, pelo mesmo motivo do groupBy
    // por vendedora acima: os dois números saem das mesmas linhas, e o que muda
    // é qual balde recebe a soma (ver contagemDeApresentacoes).
    //
    // presentationAt: { not: null } e não wantsPresentation: true, porque são
    // duas perguntas diferentes. A resposta "sim, tenho disponibilidade" sem
    // data existe na base: é candidatura importada de planilha, que respondeu a
    // pergunta e nunca escolheu horário. O cartão conta compromisso marcado, e
    // compromisso sem data não está marcado.
    //
    // Herda o where, escopo incluído: a vendedora vê as apresentações dela.
    prisma.wholesaleLead.groupBy({
      by: ["presentationConfirmed"],
      where: { ...where, presentationAt: { not: null } },
      _count: { _all: true },
    }),
    // UF e compra na mesma consulta, como o groupBy por vendedora: a conversão
    // da praça é compraram sobre recebidas dali, e separar em duas queries daria
    // duas idas ao banco pra cruzar números que já vêm juntos.
    //
    // Herda o where, escopo incluído: a vendedora vê as praças dela, não o mapa
    // de onde a equipe vende.
    prisma.wholesaleLead.groupBy({
      by: ["state", "purchaseState"],
      where,
      _count: { _all: true },
    }),
    // Cidade e compra, pelo mesmo motivo do UF acima: a praça de maior volume
    // sai de quem comprou, e cruzar em duas consultas seria duas idas ao banco
    // pra juntar o que já vem junto. Herda o where, escopo incluído.
    prisma.wholesaleLead.groupBy({
      by: ["city", "state", "purchaseState"],
      where,
      _count: { _all: true },
    }),
    // Canal de aquisição e faixa de investimento: duas contagens simples, cada
    // uma numa coluna só. Não cabem numa consulta única porque um groupBy das
    // duas daria a matriz canal x faixa, que ninguém pediu e que multiplica
    // linhas sem acrescentar resposta.
    prisma.wholesaleLead.groupBy({ by: ["foundUs"], where, _count: { _all: true } }),
    prisma.wholesaleLead.groupBy({ by: ["investmentBand"], where, _count: { _all: true } }),
    // As datas do recorte, pro tempo de resposta. Três colunas pequenas e a
    // conta em memória (tempoDeResposta), em vez de SQL cru. Um AVG em
    // $queryRaw obrigaria a reescrever este where à mão em SQL, e ele é o escopo
    // de segurança: duplicar é exatamente como se perde o escopo de verdade.
    //
    // shortcut: traz uma linha de 3 campos por candidatura do recorte, e sem
    // período o recorte é a base inteira. Na ordem de grandeza desta fila
    // (milhares) é barato; passando de ~50 mil candidaturas, troque por
    // contagens agregadas com um corte de data.
    prisma.wholesaleLead.findMany({
      where,
      select: {
        id: true,
        createdAt: true,
        decidedAt: true,
        status: true,
        // Pro temposPorVendedora. Três colunas a mais na mesma consulta, e não
        // uma segunda: é a mesma linha, já trazida, já no escopo.
        sellerId: true,
        purchaseState: true,
        // Tamanho da equipe: uma coluna a mais na consulta que já traz uma
        // linha por candidatura do recorte, em vez de uma quinta ida ao banco
        // pra ler o mesmo conjunto de linhas.
        teamSize: true,
      },
    }),
    // Quando cada aprovada saiu da régua de contato. O cadastro guarda só o
    // estado atual da compra, sem a data da mudança. A data está no diário.
    //
    // lead: where e não um where próprio: o escopo do ator e o período precisam
    // valer aqui também, senão uma vendedora veria, pelo tempo de cadência, o
    // ritmo de fechamento das colegas.
    //
    // Ordenado do mais antigo pro mais novo porque o Map guarda a primeira
    // gravação de cada lead: quem voltou pra régua e saiu de novo conta pela
    // primeira saída, que é a que responde "quanto durou a régua".
    prisma.wholesaleLeadEvent.findMany({
      where: {
        lead: where,
        fromPurchase: WholesalePurchaseState.CADENCIA,
        toPurchase: { not: WholesalePurchaseState.CADENCIA },
      },
      orderBy: { createdAt: "asc" },
      select: { leadId: true, createdAt: true },
    }),
  ]);

  // Todos os status vivos aparecem, inclusive os zerados e o CUIDADO. Mostrar
  // só os três pedidos faria as parcelas não fecharem com o total, e diferença
  // inexplicada é pior que linha a mais.
  //
  // STATUS_VIVOS e não Object.values(WholesaleLeadStatus): o enum ainda carrega
  // o COMPROU legado, que entraria aqui como balde eternamente zerado.
  const contagem = new Map(statusRaw.map((s) => [s.status, s._count._all]));
  const porStatus = STATUS_VIVOS.map((status) => ({
    status: status as WholesaleLeadStatus,
    total: contagem.get(status) ?? 0,
  }));

  const idsComDona = [...new Set(vendedoraRaw.map((v) => v.sellerId))].filter(
    (id): id is string => id != null,
  );
  const nomes = new Map<string, string>();
  if (idsComDona.length > 0) {
    // Inclui as inativas: candidatura antiga continua apontando pra quem saiu
    // da equipe, e sem o nome a barra fica anônima.
    for (const u of await prisma.user.findMany({
      where: { id: { in: idsComDona } },
      select: { id: true, name: true },
    })) {
      nomes.set(u.id, u.name);
    }
  }
  const porVendedora = agrupaPorVendedora(vendedoraRaw, nomes);

  // Primeira saída de cada lead. O orderBy acima traz em ordem crescente, e o
  // set só na primeira vez preserva isso.
  const saidaPorLead = new Map<string, Date>();
  for (const e of saidasDaCadencia) {
    if (!saidaPorLead.has(e.leadId)) saidaPorLead.set(e.leadId, e.createdAt);
  }

  const indice = new Map(entradasPorMes.map((b, i) => [b.chave, i]));
  for (const { createdAt } of naJanela) {
    const chave = `${createdAt.getUTCFullYear()}-${String(createdAt.getUTCMonth() + 1).padStart(2, "0")}`;
    const i = indice.get(chave);
    if (i != null) entradasPorMes[i].total++;
  }

  // Contagem direta de APROVADO. Até 30/10/2026 era preciso somar APROVADO
  // mais COMPROU à mão, porque comprar tirava a candidatura de APROVADO, e
  // esquecer a soma derrubava esta taxa a cada venda fechada. A compra virou
  // eixo próprio: aprovada continua aprovada, e a armadilha morreu.
  const aprovadas = contagem.get(WholesaleLeadStatus.APROVADO) ?? 0;
  const aprovacao = taxaDeConversao(aprovadas, total);
  // O comprou vem da própria contagem dele, no eixo da compra.
  const conversao = taxaDeConversao(comprou, total);
  // Calculado uma vez. A média de acompanhamento é a soma ponderada deste
  // mesmo resultado, e recalcular a lista daria duas verdades pra divergirem.
  const tempos = temposPorVendedora(prazos, saidaPorLead, nomes);

  return {
    total,
    porStatus,
    porVendedora,
    entradasPorMes,
    // Dia e hora pelos mesmos formatadores que escrevem o card da agenda e o
    // texto da apresentação. A mesma hora não pode aparecer diferente em duas
    // telas, e esses dois já carregam o fuso do negócio.
    apresentacoes: apresentacoesAgendadasRaw.map((a) => ({
      id: a.id,
      contactName: a.contactName,
      sellerName: a.seller?.name ?? null,
      city: a.city,
      state: a.state,
      // Sem o ano, a pedido do dono em 08/12/2026. O formatador devolve
      // "dd/mm/aaaa" e a lista corta os cinco primeiros. É uma agenda do que vem
      // por aí: quem olha quer o dia, e o ano repetido em toda linha só ocupava
      // a largura que o nome da lojista precisava.
      diaLabel: dataDaApresentacao(a.presentationAt!).slice(0, 5),
      horaLabel: horaDaApresentacao(a.presentationAt!),
      // Nula não é "não", é "ninguém perguntou ainda". Por isso a coluna diz
      // "Aguardando" e nunca "Não confirmada": a lojista não recusou nada.
      confirmada: a.presentationConfirmed === true,
    })),
    porMotivo: agrupaPorMotivo(motivoRaw),
    porUf: agrupaPorUf(ufRaw),
    porCidade: agruparPorCidade(cidadeRaw),
    canais: agruparPorCanal(canalRaw),
    funcionarios: mediaDeFuncionarios(prazos.map((l) => l.teamSize)),
    investimento: mediaDeInvestimento(investimentoRaw),
    tempo: tempoDeResposta(prazos, agora),
    temposPorVendedora: tempos,
    acompanhamento: mediaDeAcompanhamento(tempos),
    aprovacao,
    aprovadas,
    conversao,
    comprou,
    ...contagemDeApresentacoes(apresentacoesRaw),
  };
}
