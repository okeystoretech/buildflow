import { prisma } from "@/lib/prisma";
import { Prisma, WholesaleBrand, WholesaleLeadStatus, WholesalePurchaseState } from "@prisma/client";
import { normalizeCnpj, phoneMatchKeys } from "@/lib/wholesale-identity";
import { donaDoRodizio, voltasDoRodizio, WHERE_RODIZIO } from "@/lib/wholesale-rodizio";
import {
  canUseWholesaleTool,
  PURCHASE_STATES,
  STATUS_VIVOS,
  type WholesaleActor,
} from "@/lib/wholesale-permissions";
import { isValidRejectionCode } from "@/lib/wholesale-rejection-codes";

/**
 * Consultas da Análise de Clientes. Nada aqui escreve.
 */

const PAGE_SIZE = 6;

/**
 * Intervalo de chegada da candidatura, pro where.
 *
 * Uma função só porque a lista e o painel filtram o mesmo período sobre a mesma
 * coluna. Escrito duas vezes, um lado inclui o último dia e o outro não, e os
 * dois números da mesma tela deixam de bater sem ninguém saber qual está certo.
 *
 * O ate fecha às 23:59:59 do dia escolhido. Com lte na meia-noite, o filtro
 * "até 19/10" perderia tudo que chegou no dia 19, e quem escolhe uma data final
 * está incluindo aquele dia, não excluindo.
 *
 * Devolve objeto vazio quando não tem período. No Prisma, uma chave
 * createdAt: {} também não filtraria, mas devolver vazio deixa o spread de quem
 * chama não acrescentar chave nenhuma.
 */
/**
 * A marca vinda da query string, ou undefined quando o valor não é uma das
 * marcas reais.
 *
 * Valor desconhecido é ignorado, ou seja, lista sem o filtro, em vez de ser
 * repassado ao Prisma, que lançaria erro de validação e derrubaria a página por
 * causa de uma URL digitada errada. Ignorar não alarga o acesso: o escopo do
 * ator vem antes. Mora aqui porque a lista e o painel aplicam a mesma regra, e
 * escrita duas vezes ela diverge.
 */
export function marcaValida(raw?: string): WholesaleBrand | undefined {
  return (Object.values(WholesaleBrand) as string[]).includes(raw ?? "")
    ? (raw as WholesaleBrand)
    : undefined;
}

export function filtroDePeriodo(de?: string, ate?: string): Prisma.WholesaleLeadWhereInput {
  const inicio = (de ?? "").trim();
  const fim = (ate ?? "").trim();
  if (!inicio && !fim) return {};
  const createdAt: Prisma.DateTimeFilter = {};
  if (inicio) createdAt.gte = new Date(`${inicio}T00:00:00`);
  if (fim) createdAt.lte = new Date(`${fim}T23:59:59`);
  return { createdAt };
}

/**
 * O filtro do aviso de cadastro repetido (decisão 9), separado e puro pra poder
 * ser conferido por script.
 *
 * Só CUIDADO e REPROVADO alertam. Aprovado repetido é cliente voltando, não
 * sinal. Alertar nele transforma o aviso em ruído, e aviso ruidoso é aviso que
 * a pessoa aprende a ignorar.
 *
 * O CNPJ é procurado em dígitos e o telefone nas duas grafias do nono dígito,
 * porque é assim que o mesmo número se reconhece (ver wholesale-identity.ts).
 */
export function buildDuplicateWhere(
  leadId: string,
  cnpj: string,
  phone: string,
): Prisma.WholesaleLeadWhereInput {
  const cnpjDigits = normalizeCnpj(cnpj);
  const telefones = phoneMatchKeys(phone);

  const alternativas: Prisma.WholesaleLeadWhereInput[] = [];
  if (cnpjDigits.length === 14) alternativas.push({ cnpj: cnpjDigits });
  if (telefones.length > 0) alternativas.push({ phone: { in: telefones } });

  if (alternativas.length === 0) {
    // Sem chave utilizável não tem o que comparar, e o filtro não pode casar
    // com ninguém: casar com todos faz o aviso disparar contra todo reprovado do
    // banco. Em vez de depender da semântica de OR: [] no Prisma, que eu não
    // verifiquei, devolvo uma contradição lógica: o id precisa ser igual ao do
    // lead atual e diferente dele. Nenhuma linha satisfaz isso.
    //
    // Este ramo é inalcançável a partir do findDuplicateAlerts, que sai antes de
    // consultar. Fica como guarda pra quem chamar esta função direto.
    return { id: { not: leadId, in: [leadId] } };
  }

  return {
    id: { not: leadId },
    status: { in: ["CUIDADO", "REPROVADO"] },
    OR: alternativas,
  };
}

export type DuplicateMatch = "cnpj" | "telefone" | "ambos";

/**
 * Por que o aviso disparou, pra quem lê a tela.
 *
 * Pura de propósito: é o campo que a vendedora de fato lê, e etiquetar errado é
 * pior que não etiquetar, porque ela decide sobre o negócio de uma empresa real
 * a partir desta palavra. Função separada pra um script conferir sem banco.
 *
 * O guard de 14 dígitos não é decoração. A consulta só procura por CNPJ quando
 * ele tem 14 dígitos, então comparar sem o mesmo guard faria um casamento achado
 * só por telefone aparecer como "ambos", bastando que os dois cadastros
 * tivessem o CNPJ vazio.
 */
export function classifyDuplicateMatch(args: {
  cnpjDigits: string;
  phoneKeys: string[];
  candidate: { cnpj: string; phone: string };
}): DuplicateMatch {
  const porCnpj = args.cnpjDigits.length === 14 && args.candidate.cnpj === args.cnpjDigits;
  const porTelefone = args.phoneKeys.includes(args.candidate.phone);
  if (porCnpj && porTelefone) return "ambos";
  if (porCnpj) return "cnpj";
  // telefone só quando a chave de telefone de fato casou. Antes era o else de
  // tudo, então "nada casou" era rotulado "telefone". É inalcançável pelos dois
  // chamadores de hoje, mas a função é exportada e o próprio docstring dela diz
  // que rótulo errado é pior que rótulo nenhum. E este rótulo vira o aviso que a
  // analista lê pra decidir.
  if (porTelefone) return "telefone";
  throw new Error(
    "classifyDuplicateMatch chamada com candidato que não casa por CNPJ nem por telefone.",
  );
}

export interface DuplicateAlert {
  id: string;
  status: string;
  cnpj: string;
  phone: string;
  contactName: string;
  rejectionCode: string | null;
  cautionReason: string | null;
  decidedAt: Date | null;
  matchedBy: DuplicateMatch;
}

/**
 * Leads anteriores que pedem cautela sobre esta candidata. Atravessa o escopo da
 * vendedora de propósito: alerta que só o dono vê não protege ninguém, e é
 * justamente a razão de existir do status CUIDADO.
 */
export async function findDuplicateAlerts(lead: {
  id: string;
  cnpj: string;
  phone: string;
}): Promise<DuplicateAlert[]> {
  const cnpjDigits = normalizeCnpj(lead.cnpj);
  const telefones = phoneMatchKeys(lead.phone);

  // Sem chave utilizável não tem consulta a fazer. Além de poupar uma ida ao
  // banco, garante que este caminho não depende do filtro do
  // buildDuplicateWhere pro caso vazio.
  if (cnpjDigits.length !== 14 && telefones.length === 0) return [];

  const achados = await prisma.wholesaleLead.findMany({
    where: buildDuplicateWhere(lead.id, lead.cnpj, lead.phone),
    select: {
      id: true,
      status: true,
      cnpj: true,
      phone: true,
      contactName: true,
      rejectionCode: true,
      cautionReason: true,
      decidedAt: true,
    },
    orderBy: { decidedAt: "desc" },
    take: 10,
  });

  return achados.map((a) => {
    return {
      ...a,
      matchedBy: classifyDuplicateMatch({
        cnpjDigits,
        phoneKeys: telefones,
        candidate: { cnpj: a.cnpj, phone: a.phone },
      }),
    };
  });
}

export interface LeadRow {
  id: string;
  brand: WholesaleBrand;
  status: string;
  /** O eixo de compra. Só aparece quando status === "APROVADO". */
  purchaseState: string;
  contactName: string;
  city: string;
  state: string;
  instagram: string;
  cnpj: string;
  phone: string;
  assistantName: string | null;
  rejectionCode: string | null;
  createdAt: Date;
  sellerName: string | null;
}

/**
 * Lista paginada, já restrita pelo escopo do ator. A restrição acontece no
 * where, não na tela: filtrar depois de buscar vaza os dados pelo HTML.
 *
 * brand e status chegam da query string da URL, então são texto livre. Só
 * entram no filtro se forem membros reais do enum. Valor desconhecido é
 * ignorado (lista sem aquele filtro) em vez de ser repassado ao Prisma, que
 * lançaria erro de validação e derrubaria a página por causa de uma URL
 * digitada errada. Ignorar não alarga o acesso: o escopo do ator vem antes.
 */
/**
 * Põe em dia a dona das candidaturas que estão no rodízio.
 *
 * O sellerId fica gravado porque o listLeadsFor filtra por ele dentro do SQL e
 * pagina no banco. Dona calculada em JavaScript obrigaria a carregar todas as
 * pendentes pra filtrar na memória, trocando uma consulta indexada por uma
 * varredura que cresce com o negócio. Então a verdade é a conta
 * (wholesale-rodizio.ts) e o banco é a cópia que a leitura atualiza. Mesmo
 * padrão do Select, onde o estado é derivado e a leitura reconcilia.
 *
 * Na leitura, não num agendador. O prazo é de um dia e a rotina diária roda uma
 * vez só, então "1 dia" viraria "até 2 dias". Aqui a fila nunca mostra dona
 * vencida, mesmo que nenhum cron rode nunca. E se o banco estiver fora, a
 * exceção é engolida e a fila ainda abre com o que estiver gravado. Fila que não
 * abre é pior que fila um pouco atrasada.
 *
 * Só mexe em quem tem rodizioIndice (veio pelo link geral) e ainda não foi
 * avaliada. Candidatura decidida não roda mais, e candidatura de vendedora nunca
 * rodou.
 */
async function reconciliarRodizio(agora = new Date()): Promise<void> {
  try {
    const [pendentes, ativas] = await Promise.all([
      prisma.wholesaleLead.findMany({
        // Quem o rodízio move: as três condições moram no WHERE_RODIZIO, em
        // wholesale-rodizio.ts, com o porquê de cada uma e uma checagem que
        // prende a forma. Estavam escritas aqui, e eram as únicas linhas da
        // regra que o portão não vigiava. Ver a nota 13.7 de 2026-12-07.
        //
        // Spread e não a referência: o objeto é congelado, e o Prisma recebe uma
        // cópia em vez do original compartilhado.
        where: { ...WHERE_RODIZIO },
        select: { id: true, rodizioIndice: true, createdAt: true, sellerId: true },
      }),
      // Ordem estável por id. Por nome, uma vendedora que casa e troca o
      // sobrenome reembaralha a fila inteira de candidaturas abertas.
      prisma.user.findMany({
        where: { role: "VENDAS", salesModel: "ATACADO", active: true },
        select: { id: true },
        orderBy: { id: "asc" },
      }),
    ]);
    if (pendentes.length === 0 || ativas.length === 0) return;

    // Agrupa por destino pra escrever um UPDATE por vendedora, e não um por
    // candidatura. Com a fila cheia, a diferença é entre uma consulta e
    // centenas.
    const porDestino = new Map<string, string[]>();
    for (const lead of pendentes) {
      const dona = donaDoRodizio(lead.rodizioIndice as number, voltasDoRodizio(lead.createdAt, agora), ativas);
      if (!dona || dona.id === lead.sellerId) continue;
      const lista = porDestino.get(dona.id) ?? [];
      lista.push(lead.id);
      porDestino.set(dona.id, lista);
    }

    for (const [sellerId, ids] of porDestino) {
      await prisma.wholesaleLead.updateMany({
        // As mesmas condições de novo, e não só na leitura acima. Entre ler e
        // escrever, alguém pode ter avaliado a candidatura ou marcado a
        // apresentação. Sem isto, o rodízio tira das mãos de quem acabou de
        // decidir, ou de quem acabou de receber o compromisso na agenda.
        //
        // Reusa a mesma constante da leitura. Enquanto eram duas listas escritas
        // à mão, nada obrigava a segunda a acompanhar a primeira.
        where: { id: { in: ids }, ...WHERE_RODIZIO },
        data: { sellerId },
      });
    }
  } catch (err) {
    // Reconciliação é higiene, não verdade. A fila abre com o que está gravado.
    console.error("[atacado] falha ao reconciliar o rodizio:", err);
  }
}

export async function listLeadsFor(
  actor: WholesaleActor,
  opts: {
    brand?: string;
    status?: string;
    page?: number;
    /** Busca por nome da candidata. Parcial e sem diferenciar maiúsculas. */
    busca?: string;
    /** Nome do auxiliar, como está gravado em assistantName. */
    auxiliar?: string;
    /** UF da loja da candidata (duas letras). */
    estado?: string;
    /** Cidade da loja da candidata, do jeito que a lojista escreveu. */
    cidade?: string;
    /** Id da vendedora dona. Só a Gestão escolhe: ver abaixo. */
    vendedora?: string;
    /** Intervalo de chegada (YYYY-MM-DD). */
    de?: string;
    ate?: string;
    /** Código do motivo de reprovação (os 34 da planilha). */
    motivo?: string;
    /** Estado de compra: CADENCIA, COMPROU ou NAO_COMPROU. */
    compra?: string;
  } = {},
): Promise<{ leads: LeadRow[]; total: number; totalPages: number }> {
  if (!canUseWholesaleTool(actor)) return { leads: [], total: 0, totalPages: 1 };

  // Falha fechada. No Prisma, sellerId: undefined não filtra nada, e um userId
  // vazio entregaria todas as candidaturas a uma vendedora. O tipo impede isso
  // hoje. Esta linha impede também quando alguém montar o ator a partir de um
  // select parcial, que é como um vazamento nasce sem ninguém decidir.
  if (actor.role !== "GESTAO" && !actor.userId) {
    return { leads: [], total: 0, totalPages: 1 };
  }

  // Antes de consultar: a dona de quem está no rodízio pode ter vencido desde a
  // última vez que alguém abriu esta tela.
  //
  // O reconciliarCompras não fica aqui, fica na página. O motivo é a tela: o
  // painel e a tabela leem em paralelo, e uma reconciliação disparada dentro de
  // uma das duas consultas não é vista pela outra. A tabela mostraria a compra
  // em "Cadência" e o painel já contaria a mesma candidatura na conversão, na
  // mesma tela.
  await reconciliarRodizio();

  const brand = marcaValida(opts.brand);
  // STATUS_VIVOS e não Object.values do enum. O COMPROU legado ainda está no
  // tipo, e um ?status=COMPROU guardado num favorito antigo passaria a validação
  // pra devolver uma lista sempre vazia. Fora da lista, o filtro é ignorado e a
  // tela abre completa, que é o comportamento já documentado aqui.
  const status = (STATUS_VIVOS as readonly string[]).includes(opts.status ?? "")
    ? (opts.status as WholesaleLeadStatus)
    : undefined;
  // O eixo de compra, validado do mesmo jeito e pelo mesmo motivo: chega como
  // texto livre da URL, e valor fora da lista é ignorado em vez de devolver
  // lista vazia. Um ?compra=COMPROU escrito à mão não pode cair no enum de
  // status, que tem um valor de mesmo nome. Ver a nota no resolvePurchase.
  const compra = (PURCHASE_STATES as readonly string[]).includes(opts.compra ?? "")
    ? (opts.compra as WholesalePurchaseState)
    : undefined;

  const busca = (opts.busca ?? "").trim();
  const auxiliar = (opts.auxiliar ?? "").trim();
  const vendedora = (opts.vendedora ?? "").trim();
  const estado = (opts.estado ?? "").trim();
  const cidade = (opts.cidade ?? "").trim();

  const where: Prisma.WholesaleLeadWhereInput = {
    // O escopo vem primeiro e o filtro de vendedora só se aplica depois dele.
    // Pra quem não é Gestão, sellerId já está fixado no próprio id: um
    // ?vendedora=<outro id> na barra de endereços não alarga o que ela vê,
    // porque a chave seguinte sobrescreveria o escopo. Por isso o filtro de
    // vendedora só existe pra GESTAO. É a diferença entre um filtro e um
    // vazamento.
    ...(actor.role === "GESTAO"
      ? vendedora
        ? { sellerId: vendedora }
        : {}
      : { sellerId: actor.userId }),
    ...(brand ? { brand } : {}),
    ...(status ? { status } : {}),
    // Compra implica aprovada, e a cláusula vai num AND.
    //
    // A coluna é NOT NULL com default CADENCIA, então toda candidatura tem um
    // valor nela, inclusive as 277 reprovadas. Sem o status: APROVADO, filtrar
    // por "Cadência" devolveria a base quase inteira, e a tabela mostraria
    // travessão na coluna Compra em quase toda linha do resultado. Só aprovada
    // tem estado de compra (a invariante está no resolvePurchase), e o filtro
    // diz a mesma coisa que a escrita.
    //
    // AND e não uma chave solta: com ?status=REPROVADO&compra=COMPROU um
    // status: a mais no mesmo objeto sobrescreveria o filtro de status calado, e
    // a tela mostraria aprovadas pra quem pediu reprovadas. No AND, dois filtros
    // que se contradizem devolvem zero linha, que é exatamente o que eles
    // pedem.
    ...(compra
      ? { AND: [{ purchaseState: compra }, { status: WholesaleLeadStatus.APROVADO }] }
      : {}),
    // Busca parcial no nome, sem diferenciar maiúsculas. É o nome que a
    // vendedora tem na cabeça quando a lojista liga, não o id.
    ...(busca ? { contactName: { contains: busca, mode: "insensitive" as const } } : {}),
    // Auxiliar é texto livre gravado pelo setAssistantName, e o filtro compara
    // o valor exato que a tela ofereceu. A lista de opções sai dos valores que
    // existem no banco, então não tem como pedir um que ninguém usou.
    ...(auxiliar ? { assistantName: auxiliar } : {}),
    // UF comparada em maiúsculas, porque é assim que a LP grava. Valor que não
    // tem duas letras é ignorado em vez de devolver lista vazia.
    ...(estado.length === 2 ? { state: estado.toUpperCase() } : {}),
    // Cidade com igualdade sem diferenciar maiúsculas. Diferente da UF, a
    // cidade é texto livre do formulário e não passa por normalização nenhuma na
    // gravação: a mesma cidade existe na base como "Campinas" e "campinas". Um
    // equals exato faz o filtro devolver metade das linhas que deveria, sem erro
    // nenhum pra denunciar.
    ...(cidade ? { city: { equals: cidade, mode: "insensitive" as const } } : {}),
    // Período de chegada. Depois do escopo, como todo filtro: ele estreita o
    // que a pessoa já podia ver, nunca alarga.
    ...filtroDePeriodo(opts.de, opts.ate),
    // Motivo da reprovação. Código fora da tabela é ignorado em vez de devolver
    // zero: um ?motivo=99 digitado à mão não pode produzir uma lista vazia que
    // se lê como "nenhuma reprovada por este motivo".
    ...(isValidRejectionCode((opts.motivo ?? "").trim())
      ? { rejectionCode: (opts.motivo ?? "").trim() }
      : {}),
  };

  const total = await prisma.wholesaleLead.count({ where });
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // Página vinda da URL. NaN, Infinity ou fração viram a primeira página, não
  // um skip inválido.
  const pedida = Number.isFinite(opts.page) ? Math.floor(opts.page as number) : 1;
  const page = Math.min(Math.max(1, pedida), totalPages);

  const rows = await prisma.wholesaleLead.findMany({
    where,
    include: { seller: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
  });

  return {
    leads: rows.map((r) => ({
      id: r.id,
      brand: r.brand,
      status: r.status,
      purchaseState: r.purchaseState,
      contactName: r.contactName,
      city: r.city,
      state: r.state,
      instagram: r.instagram,
      cnpj: r.cnpj,
      phone: r.phone,
      assistantName: r.assistantName,
      rejectionCode: r.rejectionCode,
      createdAt: r.createdAt,
      sellerName: r.seller?.name ?? null,
    })),
    total,
    totalPages,
  };
}

export { PAGE_SIZE as WHOLESALE_PAGE_SIZE };
