import Link from "next/link";
import { Check, Inbox } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { atorDaFerramenta } from "@/lib/wholesale-actor";
import { AcessoNegadoAtacado } from "./tabs";
import { AnaliseClientesPainel } from "./painel";
import { resumoDoAtacado } from "@/lib/wholesale-dashboard";
import { reconciliarCompras } from "@/lib/wholesale-compra";
import { fraseDoEvento } from "@/lib/wholesale-diario";
import { SELECT_BRAND_LABEL } from "@/lib/select-brand";
import { shortName } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { Prisma } from "@prisma/client";
import { formatCnpj, normalizeCnpj, phoneMatchKeys } from "@/lib/wholesale-identity";
import { classifyDuplicateMatch, listLeadsFor } from "@/lib/wholesale-queries";
import { findRejectionCode } from "@/lib/wholesale-rejection-codes";
import { LeadStatusCell } from "./lead-status-cell";
import { LeadPurchaseCell } from "./lead-purchase-cell";
import { LeadRowActions } from "./lead-row-actions";
import { AnaliseClientesFiltros } from "./filtros-client";
import { AnaliseClientesBusca } from "./busca-client";
import { RelatorioDaAnalise } from "./relatorio-client";
import { CsvImport } from "@/components/shared/csv-import";
import { importWholesaleLeadsCsv } from "@/lib/actions/import";
import { COLUNAS_IMPORT } from "@/lib/wholesale-import";
import type { DuplicateAlertView, LeadAnswers } from "./decision-modal";
import {
  dataDaApresentacao,
  horaDaApresentacao,
  rotuloDeAgendamento,
} from "@/lib/wholesale-presentation";

/**
 * Análise de Clientes: a fila de candidaturas a revenda de atacado.
 *
 * Uma lojista preenche o formulário da LP pública e cai aqui. Esta tela é onde
 * a candidatura é julgada: aprovada, reprovada com um dos 34 códigos, ou
 * marcada como risco (CUIDADO). O julgamento acontece no modal, em
 * decision-modal.tsx. A lista existe pra achar a candidatura e pra dar à Gestão
 * a visão do conjunto.
 *
 * Escopo, e por que requireRole não basta: requireRole(["VENDAS","GESTAO"])
 * libera o papel, não o escopo de venda. Uma vendedora de varejo tem papel
 * VENDAS e passaria por ele digitando a URL à mão, e esta ferramenta é da equipe
 * de Atacado (decisão 15). Então o ator é relido do banco, porque papel e
 * salesModel podem ter mudado desde que o cookie foi emitido, e passa pelo
 * canUseWholesaleTool.
 *
 * A restrição de quais candidaturas aparecem não é feita aqui: ela mora no where
 * do listLeadsFor, que já aplica o escopo do ator e falha fechada. Filtrar
 * depois de buscar vaza os dados pelo HTML.
 *
 * Datas são formatadas no servidor e descem como texto. toLocaleString no
 * navegador usaria o fuso e o locale de quem está olhando, e a divergência com o
 * servidor apareceria como erro de hidratação, não como "a data está errada".
 */

/** Teto da fila da Gestão. Fila maior que isso é problema de operação, não de
 *  tela, e uma página que renderiza centenas de seletores fica inutilizável
 *  antes de ficar informativa. */
const TETO_FILA = 50;

const dataCurta = (d: Date) =>
  d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });

const dataHora = (d: Date) =>
  d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export default async function AnaliseClientesPage(
  props: {
    searchParams?: Promise<{
      status?: string;
      brand?: string;
      page?: string;
      busca?: string;
      estado?: string;
      cidade?: string;
      vendedora?: string;
      de?: string;
      ate?: string;
      motivo?: string;
      compra?: string;
    }>;
  }
) {
  const searchParams = await props.searchParams;
  // Papel, escopo de Atacado e releitura do ator moram no atorDaFerramenta. O
  // painel aplica a mesma regra, e escrita duas vezes ela diverge.
  const actor = await atorDaFerramenta();
  if (!actor) return <AcessoNegadoAtacado />;

  const ehGestao = actor.role === "GESTAO";

  // status e brand chegam da query string e vão pro listLeadsFor, que ignora
  // valor fora do enum em vez de derrubar a página. Esta versão não tem
  // controles de filtro na tela. O que ela garante é que uma URL filtrada
  // funciona e que a paginação preserva o filtro, em vez de jogar a pessoa de
  // volta pra lista inteira na segunda página.
  const status = searchParams?.status?.trim() || "";
  const brand = searchParams?.brand?.trim() || "";
  const busca = searchParams?.busca?.trim() || "";
  const estado = searchParams?.estado?.trim() || "";
  const cidade = searchParams?.cidade?.trim() || "";
  // Lido da URL por qualquer papel, mas o listLeadsFor só aplica pra GESTAO.
  // Pra quem é de Vendas o escopo já fixa o sellerId no próprio id, e um
  // ?vendedora=<outro> na barra de endereços não alarga nada.
  const vendedora = searchParams?.vendedora?.trim() || "";
  const motivo = searchParams?.motivo?.trim() || "";
  const compra = searchParams?.compra?.trim() || "";

  // Período sem padrão. A tela abre no histórico inteiro, desde 03/11/2026 a
  // pedido do dono. Entre 30/10 e 03/11 ela abria no mês vigente, e o recorte
  // implícito era exatamente o problema que o comentário do filtros-client.tsx
  // previa: números menores que a base sem nada na tela dizendo por quê.
  //
  // Sem padrão, periodo=tudo perdeu a função. Era só a marca que distinguia "não
  // escolhi nada" de "quero tudo", e agora as duas coisas são a mesma. URL antiga
  // com a marca continua funcionando: não aplica recorte nenhum.
  //
  // O recorte é um só pro painel e pra tabela, como todos os outros. Números de
  // um mês acima de uma lista do histórico inteiro são dois recortes na mesma
  // tela, e ninguém descobre qual dos dois está certo.
  const de = searchParams?.de?.trim() || "";
  const ate = searchParams?.ate?.trim() || "";
  const page = Math.max(1, Number(searchParams?.page) || 1);

  // Antes das duas consultas, e não dentro de uma delas. Uma aprovada pode ter
  // feito o primeiro pedido desde a última vez que esta tela abriu, e isso vira
  // COMPROU (wholesale-compra.ts). Disparada dentro da consulta da tabela, a
  // reconciliação não seria vista pela do painel, que roda em paralelo, e a mesma
  // candidatura apareceria como "Comprou" na linha e como aprovada nos números
  // acima dela.
  await reconciliarCompras();

  // A lista e o painel acima dela saem do mesmo recorte: a barra de filtros é
  // uma só desde que a aba do painel saiu, em 28/10/2026. As duas consultas não
  // dependem uma da outra, então vão juntas.
  const [{ leads, total, totalPages }, resumo] = await Promise.all([
    listLeadsFor(actor, {
      status,
      brand,
      page,
      busca,
      estado,
      cidade,
      vendedora,
      de,
      ate,
      motivo,
      compra,
    }),
    // Status, compra, busca e motivo não entram no painel de propósito: a taxa
    // de aprovação de um recorte "só aprovadas" seria sempre 100%, e a de
    // conversão de um recorte "só comprou" também. Período, vendedora, marca, UF
    // e cidade entram, porque são recortes do conjunto, e é sobre o conjunto que
    // o painel fala.
    resumoDoAtacado(actor, { de, ate, vendedora, marca: brand, estado, cidade }),
  ]);
  const pageSafe = Math.min(page, totalPages);

  // As 18 respostas não vêm na listagem, porque LeadRow é o que a tabela mostra,
  // e o modal precisa delas. Busco as linhas completas só dos ids desta página,
  // que saíram da consulta já restrita pelo escopo. Então este in não alarga o
  // que a pessoa pode ver.
  const ids = leads.map((l) => l.id);
  const completos = ids.length
    ? await prisma.wholesaleLead.findMany({
        where: { id: { in: ids } },
        include: {
          decidedBy: { select: { name: true } },
          // A dona de agora, pelo nome. A ficha precisa mostrar ela mesmo
          // quando já saiu da equipe e por isso não está na lista de destinos.
          seller: { select: { name: true } },
        },
      })
    : [];

  // Aviso de cadastro repetido: uma consulta pra página inteira, não uma por
  // candidatura. São dois motivos, e o segundo pesa mais que o primeiro.
  //  1. Contagem de consultas: uma por linha eram até 20 idas ao banco, o
  //     PAGE_SIZE, só pra isto. Agora é no máximo 1, constante, qualquer que
  //     seja o número de linhas.
  //  2. Tamanho do payload: cada linha carregava até 10 alertas de outras
  //     vendedoras, com nome da candidata e texto de cautela, pra dentro do
  //     payload do Server Component em toda carga da página, abrindo modal ou
  //     não. Dava até 200 registros pra desenhar 20 linhas. Agora o candidato só
  //     entra no payload da linha que ele de fato casa, e continua limitado a 10
  //     por linha.
  // O aviso segue pronto quando o modal abre, que é a primeira coisa que a
  // analista lê, só que sai de uma consulta só. O findDuplicateAlerts continua
  // sendo a entrada certa pra um lead e não mudou. Aqui eu reaproveito os mesmos
  // helpers puros (normalizeCnpj, phoneMatchKeys, classifyDuplicateMatch) pra
  // regra de casamento ser a mesma.
  const chaves = completos.map((l) => ({
    id: l.id,
    cnpjDigits: normalizeCnpj(l.cnpj),
    phoneKeys: phoneMatchKeys(l.phone),
  }));
  const cnpjs = chaves.map((c) => c.cnpjDigits).filter((c) => c.length === 14);
  const phones = chaves.flatMap((c) => c.phoneKeys);

  // Sem nenhuma chave utilizável eu não consulto: esta parte se recusa a
  // depender do que OR: [] significa no Prisma (ver buildDuplicateWhere). E só
  // monto as alternativas que têm valor, pelo mesmo motivo.
  const alternativas: Prisma.WholesaleLeadWhereInput[] = [];
  if (cnpjs.length > 0) alternativas.push({ cnpj: { in: cnpjs } });
  if (phones.length > 0) alternativas.push({ phone: { in: phones } });

  // Só CUIDADO e REPROVADO alertam, porque aprovado repetido é cliente
  // voltando. O filtro atravessa o escopo de propósito: alerta que só o dono vê
  // não protege ninguém.
  const candidatos =
    alternativas.length > 0
      ? await prisma.wholesaleLead.findMany({
          where: { status: { in: ["CUIDADO", "REPROVADO"] }, OR: alternativas },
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
        })
      : [];

  // Mais recente primeiro, e sem data por último. O orderBy desc do Postgres
  // põe nulo primeiro. Em memória eu ponho os sem data no fim, que é a resposta
  // melhor: decisão sem data é a menos informativa de todas.
  const candidatosOrdenados = [...candidatos].sort((a, b) => {
    if (a.decidedAt && b.decidedAt) return b.decidedAt.getTime() - a.decidedAt.getTime();
    if (a.decidedAt) return -1;
    if (b.decidedAt) return 1;
    return 0;
  });

  const alertasPorLead = new Map<string, DuplicateAlertView[]>();
  for (const { id, cnpjDigits, phoneKeys } of chaves) {
    const achados = candidatosOrdenados
      .filter(
        (c) =>
          c.id !== id &&
          ((cnpjDigits.length === 14 && c.cnpj === cnpjDigits) || phoneKeys.includes(c.phone)),
      )
      .slice(0, 10);
    alertasPorLead.set(
      id,
      achados.map((a) => ({
        id: a.id,
        status: a.status,
        contactName: a.contactName,
        rejectionCode: a.rejectionCode,
        cautionReason: a.cautionReason,
        // Os mesmos valores normalizados do filtro acima, nunca as colunas
        // cruas. Rotular com o valor cru já fez um casamento só por telefone
        // aparecer como CNPJ.
        matchedBy: classifyDuplicateMatch({
          cnpjDigits,
          phoneKeys,
          candidate: { cnpj: a.cnpj, phone: a.phone },
        }),
        decidedAtLabel: a.decidedAt ? dataCurta(a.decidedAt) : null,
      })),
    );
  }

  // O diário das candidaturas desta página, numa consulta pra todas e não uma
  // por ficha. O modal é montado só quando abre, mas os dados dele vêm daqui.
  //
  // Carregado pras seis linhas da página, e não só pra ficha aberta, que é o
  // oposto do que o aviso de cadastro repetido faz 80 linhas acima. A diferença
  // é a conta: lá eram até 200 registros pra desenhar 20 linhas, aqui são
  // PAGE_SIZE = 6 candidaturas com uns poucos eventos cada, servidas pelo índice
  // [leadId, createdAt]. Buscar por ficha custaria uma ida ao servidor a cada
  // abertura de modal pra economizar isso.
  const eventos = ids.length
    ? await prisma.wholesaleLeadEvent.findMany({
        where: { leadId: { in: ids } },
        select: {
          leadId: true,
          fromStatus: true,
          toStatus: true,
          fromPurchase: true,
          toPurchase: true,
          fromSeller: true,
          toSeller: true,
          rejectionCode: true,
          createdAt: true,
          actor: { select: { name: true } },
        },
        orderBy: { createdAt: "asc" },
      })
    : [];

  // Os nomes das vendedoras que o diário cita, numa consulta só. fromSeller e
  // toSeller guardam id sem FK pra User de propósito, porque o diário sobrevive
  // a quem saiu da equipe. Então id que não resolve é o caso normal, e quem
  // decide o que escrever nesse caso é o fraseDoEvento.
  const idsCitados = [
    ...new Set(eventos.flatMap((e) => [e.fromSeller, e.toSeller]).filter((v): v is string => !!v)),
  ];
  const nomesDeVendedoras = new Map(
    idsCitados.length
      ? (
          await prisma.user.findMany({
            where: { id: { in: idsCitados } },
            select: { id: true, name: true },
          })
        ).map((u) => [u.id, u.name])
      : [],
  );

  // A frase é montada no servidor, como as datas: o cliente recebe texto
  // pronto. Mesma razão do decidedAtLabel. Formatar no navegador usaria o fuso
  // dele, e a divergência aparece como erro de hidratação.
  const diarioPorLead = new Map<string, LeadAnswers["diario"]>();
  for (const e of eventos) {
    const frase = fraseDoEvento(e, nomesDeVendedoras);
    // Linha de eixo nenhum fica fora da trilha, em vez de virar meia frase.
    if (!frase) continue;
    const lista = diarioPorLead.get(e.leadId) ?? [];
    // actor nulo é o sistema, não dado faltando: é a virada automática da
    // compra. Atribuir isso a uma pessoa é mentira num diário de auditoria.
    lista.push({ quando: dataHora(e.createdAt), quem: e.actor?.name ?? "Sistema", oque: frase });
    diarioPorLead.set(e.leadId, lista);
  }

  const respostasPorLead = new Map<string, LeadAnswers>(
    completos.map((l) => [
      l.id,
      {
        id: l.id,
        brand: l.brand,
        status: l.status,
        contactName: l.contactName,
        email: l.email,
        phone: l.phone,
        story: l.story,
        state: l.state,
        city: l.city,
        serviceModel: l.serviceModel,
        serviceModelOther: l.serviceModelOther,
        instagram: l.instagram,
        instagramImagePath: l.instagramImagePath,
        storeImagePath: l.storeImagePath,
        storeImageKind: l.storeImageKind,
        marketTime: l.marketTime,
        teamSize: l.teamSize,
        brandsCarried: l.brandsCarried,
        foundUs: l.foundUs,
        foundUsOther: l.foundUsOther,
        followTime: l.followTime,
        investmentBand: l.investmentBand,
        wantsVisit: l.wantsVisit,
        wantsPresentation: l.wantsPresentation,
        // Formatado aqui e no fuso do negócio (ver wholesale-presentation.ts).
        // É o mesmo instante que a vendedora já leu no card da tarefa, e as duas
        // telas não podem discordar sobre a hora do compromisso.
        presentationLabel: l.presentationAt
          ? `${dataDaApresentacao(l.presentationAt)} às ${horaDaApresentacao(l.presentationAt)}`
          : null,
        presentationConfirmed: l.presentationConfirmed,
        cnpj: l.cnpj,
        assistantName: l.assistantName,
        rejectionCode: l.rejectionCode,
        cautionReason: l.cautionReason,
        decidedByName: l.decidedBy?.name ?? null,
        decidedAtLabel: l.decidedAt ? dataHora(l.decidedAt) : null,
        createdAtLabel: dataCurta(l.createdAt),
        sellerId: l.sellerId,
        sellerName: l.seller?.name ?? null,
        diario: diarioPorLead.get(l.id) ?? [],
      },
    ]),
  );

  // Fila da Gestão: candidaturas que chegaram sem código de indicação válido e
  // estão sem dono (decisão 14). Não aparecem pra vendedora, e o canSeeLead é
  // explícito sobre isso. Ficam aqui, fora da paginação da tabela, porque é fila
  // de trabalho: a mais antiga primeiro.
  //
  // Só entram as que ainda aguardam decisão, em EM_ANALISE, porque isto é fila
  // de trabalho e não arquivo. A Gestão pode decidir uma candidatura direto, sem
  // nunca atribuir pra ninguém, e ela continuaria sem dona, ficando aqui pra
  // sempre. Com os meses a lista acumularia toda sem-dona já julgada, e lista
  // que nunca esvazia deixa de ser lida. As já decididas não somem: a tabela
  // abaixo, que a Gestão vê sem filtro, continua mostrando todas.
  const semDono = ehGestao
    ? await prisma.wholesaleLead.findMany({
        where: { sellerId: null, status: "EM_ANALISE" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          contactName: true,
          city: true,
          state: true,
          cnpj: true,
          createdAt: true,
        },
        take: TETO_FILA,
      })
    : [];

  // Opções dos filtros.
  //
  // Estado: as UFs que de fato existem, e dentro do escopo de quem está
  // olhando. Oferecer pra vendedora uma UF que só aparece em candidatura de
  // outra pessoa conta algo que ela não deveria ver, mesmo que o filtro depois
  // não devolvesse nada.
  const estados = (
    await prisma.wholesaleLead.findMany({
      where: ehGestao ? {} : { sellerId: actor.userId },
      distinct: ["state"],
      select: { state: true },
      orderBy: { state: "asc" },
    })
  )
    .map((l) => l.state?.trim().toUpperCase())
    .filter((uf): uf is string => Boolean(uf));

  // Cidade: mesmo critério da UF, as que existem e dentro do escopo de quem
  // olha. A diferença é que a cidade é texto livre do formulário e não passa por
  // normalização na gravação, então o distinct do banco devolve "Campinas" e
  // "campinas" como duas opções. A deduplicação acontece aqui, em memória, sobre
  // a caixa dobrada: duas linhas com a mesma cidade no seletor fazem a pessoa
  // escolher a errada e concluir que o filtro está quebrado.
  //
  // Acento não é tratado: "São Paulo" e "Sao Paulo" seguem como duas opções.
  // Resolver isso exige normalizar a coluna na gravação, que é outra mudança, e
  // o filtro de cada uma funciona.
  //
  // Vem com a UF junto desde 30/10/2026, quando o seletor de Cidade passou a
  // mostrar só os municípios do Estado escolhido, com distinct nos dois campos
  // pra mesma cidade de duas UFs não se perder. A lista completa continua saindo
  // daqui: é a que vale quando o Estado está em "Todos".
  const paresUfCidade = (
    await prisma.wholesaleLead.findMany({
      where: ehGestao ? {} : { sellerId: actor.userId },
      distinct: ["state", "city"],
      select: { state: true, city: true },
      orderBy: { city: "asc" },
    })
  )
    .map((l) => ({ uf: l.state?.trim().toUpperCase() ?? "", cidade: l.city?.trim() ?? "" }))
    .filter((x) => x.cidade);

  // A lista sem recorte, deduplicada pelo nome. O filtro compara só a cidade
  // (city equals, sem caixa), então a mesma cidade em duas UFs produziria duas
  // opções que filtram exatamente igual.
  const cidades = [
    ...new Map(
      paresUfCidade.map((x) => [x.cidade.toLocaleLowerCase("pt-BR"), x.cidade] as const),
    ).values(),
  ];

  // E as cidades de cada UF. Aqui a cidade sem UF, com uf vazia, fica de fora de
  // propósito: escolhido um estado, o filtro manda state = UF e essa linha não
  // voltaria de qualquer forma. Oferecer seria dar uma opção que devolve zero.
  const cidadesPorUf: Record<string, string[]> = {};
  for (const { uf, cidade } of paresUfCidade) {
    if (!uf) continue;
    const lista = (cidadesPorUf[uf] ??= []);
    // Mesma deduplicação por caixa, agora dentro da UF.
    if (!lista.some((c) => c.toLocaleLowerCase("pt-BR") === cidade.toLocaleLowerCase("pt-BR"))) {
      lista.push(cidade);
    }
  }

  // Vendedoras: só a Gestão escolhe, então a consulta só acontece pra ela.
  // Inclui as inativas de propósito, porque candidatura antiga continua
  // apontando pra quem saiu da equipe, e sem o nome na lista ela fica
  // inalcançável.
  const vendedoras = ehGestao
    ? await prisma.user.findMany({
        where: { role: "VENDAS", salesModel: "ATACADO" },
        orderBy: { name: "asc" },
        select: { id: true, name: true, active: true },
      })
    : [];

  // Os destinos da troca de dona são só as ativas: atribuir pra uma inativa é
  // recriar à mão o lead que não aparece pra ninguém. O setLeadSeller reconfere
  // active no servidor. Isto aqui é só o que a tela oferece.
  const vendedorasAtivas = vendedoras.filter((v) => v.active).map(({ id, name }) => ({ id, name }));

  // Preserva os filtros ao paginar.
  const pageHref = (p: number) => {
    const sp = new URLSearchParams();
    if (status) sp.set("status", status);
    if (brand) sp.set("brand", brand);
    if (busca) sp.set("busca", busca);
    if (estado) sp.set("estado", estado);
    if (cidade) sp.set("cidade", cidade);
    if (vendedora) sp.set("vendedora", vendedora);
    if (compra) sp.set("compra", compra);
    if (de) sp.set("de", de);
    if (ate) sp.set("ate", ate);
    if (motivo) sp.set("motivo", motivo);
    if (p > 1) sp.set("page", String(p));
    const qs = sp.toString();
    return qs ? `/vendas/analise-clientes?${qs}` : "/vendas/analise-clientes";
  };

  // Colunas: 8 pra vendedora, 9 pra Gestão, que também vê "Vendedora". Cidade e
  // UF viraram duas colunas, depois entrou "Marca", e em 30/10/2026 entrou
  // "Compra": 12 pra Gestão, que também vê "Vendedora", e 11 pra vendedora.
  const colunas = ehGestao ? 12 : 11;
  // A mensagem de lista vazia precisa distinguir "base vazia" de "você filtrou".
  const temFiltro = Boolean(
    status || compra || brand || busca || estado || cidade || vendedora ||
      de || ate || motivo,
  );
  const nomeVendedora = vendedoras.find((v) => v.id === vendedora)?.name ?? null;

  return (
    <div className="space-y-6">

      {/* Título em text-vendas-text, porque a tela é de Vendas. Os chips de
          status não, porque estado não é setor (ver lead-status-chip.tsx). */}
      {/* O botão do relatório fica no cabeçalho e não junto do painel: o PDF é
          do recorte inteiro da tela, painel e fila, não de um bloco dele. */}
      <div className="flex flex-wrap justify-end gap-2">
        <RelatorioDaAnalise />
      </div>

      <AnaliseClientesFiltros
        defaults={{ status, brand, estado, cidade, vendedora, de, ate, motivo, compra }}
        estados={estados}
        cidades={cidades}
        cidadesPorUf={cidadesPorUf}
        vendedoras={vendedoras}
        ehGestao={ehGestao}
      />

      {/* O painel vem antes da fila, desde 28/10/2026: os números dizem como
          está o conjunto, e a tabela embaixo é onde se age sobre uma
          candidatura. Era uma aba própria, ver painel.tsx. */}
      <AnaliseClientesPainel
        resumo={resumo}
        ehGestao={ehGestao}
        filtros={{ de, ate, temFiltro }}
        nomeVendedora={nomeVendedora}
      />

      {ehGestao && semDono.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>
              Aguardando decisão, sem vendedora · {semDono.length}
              {semDono.length === TETO_FILA ? "+" : ""}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {/* A distribuição manual saiu em 17/10/2026: quem chega pelo link
                geral entra no rodízio e ganha dona sozinha. Esta lista deixou de
                ser fila de trabalho e virou aviso. Candidatura aqui quer dizer
                que não tinha nenhuma vendedora de Atacado ativa pra receber.
                Some sozinha na próxima leitura depois de alguém ser ativada: o
                que resolve é ativar uma vendedora, não distribuir. */}
            <p className="mb-3 text-sm text-muted-foreground">
              Chegaram pelo link geral e ainda não têm dona, porque não havia
              nenhuma vendedora de Atacado ativa no momento em que entraram.
              Ative uma vendedora e elas são atribuídas sozinhas na próxima vez
              que esta tela abrir — ou decida direto, aqui mesmo.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b text-left text-foreground">
                  <tr>
                    <th className="w-px whitespace-nowrap border-r border-border py-2 pr-4">
                      Recebido
                    </th>
                    <th className="border-r border-border py-2 pl-4 pr-4">Nome</th>
                    <th className="border-r border-border py-2 pl-4 pr-4">Cidade</th>
                    <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">UF</th>
                    <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                      CNPJ
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {semDono.map((l) => (
                    <tr
                      key={l.id}
                      className="border-b border-border transition-colors last:border-0 hover:bg-secondary/50"
                    >
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pr-4 font-data">
                        {dataCurta(l.createdAt)}
                      </td>
                      <td className="border-r border-border py-2 pl-4 pr-4" title={l.contactName}>
                        {shortName(l.contactName)}
                      </td>
                      <td className="border-r border-border py-2 pl-4 pr-4">{l.city}</td>
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                        {l.state}
                      </td>
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4 font-data">
                        {formatCnpj(l.cnpj)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        {/* A busca por nome mora aqui desde 30/10/2026, e não na barra de
            filtros: procurar candidata pelo nome é o que se faz olhando a lista,
            e com a barra escondida atrás de um botão ela ficava a dois cliques
            do que filtra. Empilha no telefone e vai pra direita do título a
            partir do sm. */}
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <CardTitle>{ehGestao ? "Candidaturas" : "Minhas candidaturas"}</CardTitle>
          <AnaliseClientesBusca defaultBusca={busca} />
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b text-left text-foreground">
                <tr>
                  {/* Colunas estreitas (w-px whitespace-nowrap) são as de
                      conteúdo de largura fixa: data, CNPJ, status. O espaço
                      sobra pra nome, cidade e Instagram, que variam. */}
                  <th className="w-px whitespace-nowrap border-r border-border py-2 pr-4">
                    Recebido
                  </th>
                  <th className="border-r border-border py-2 pl-4 pr-4">Nome</th>
                  {/* Marca: diz de qual dos dois formulários a candidatura
                      veio. Coluna estreita porque os dois rótulos são curtos e
                      de largura fixa. */}
                  <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                    Marca
                  </th>
                  <th className="border-r border-border py-2 pl-4 pr-4">Cidade</th>
                  <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">UF</th>
                  <th className="border-r border-border py-2 pl-4 pr-4">Instagram</th>
                  <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                    CNPJ
                  </th>
                  <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                    Status
                  </th>
                  {/* Logo depois de Status porque a compra é a pergunta
                      seguinte sobre a mesma candidatura: foi aprovada, comprou.
                      Separar as duas por Auxiliar e Vendedora faz a leitura
                      pular colunas pra juntar as duas metades do funil. */}
                  <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                    Compra
                  </th>
                  {/* Agendou vem depois de Compra porque segue a mesma linha de
                      leitura: chegou, foi aprovada, comprou, e no meio disso
                      marcou apresentação. Antes de Auxiliar, que é dado interno
                      de quem atendeu e não etapa da candidata.

                      A coluna não substituiu a Auxiliar: ela é o único lugar da
                      tela que mostra o assistantName, e trocar o rótulo apagaria
                      esse nome da fila sem avisar nada. */}
                  <th className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                    Agendou
                  </th>
                  <th className="border-r border-border py-2 pl-4 pr-4">Auxiliar</th>
                  {ehGestao && (
                    <th className="border-r border-border py-2 pl-4 pr-4">Vendedora</th>
                  )}
                  <th className="py-2 pl-4 pr-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => {
                  const respostas = respostasPorLead.get(l.id);
                  const agendamento = respostas ? rotuloDeAgendamento(respostas) : null;
                  // O motivo da reprovação não fica mais escrito na linha: ele
                  // aparece sob clique no chip de status (lead-status-cell.tsx,
                  // que registra por que é clique e não hover). Numa tela que a
                  // Gestão varre com a lojista do lado, o motivo exposto ao lado
                  // do nome é constrangedor. A um clique, continua perto.
                  const motivoReprovacao =
                    l.status !== "REPROVADO"
                      ? undefined
                      : l.rejectionCode
                        ? `Motivo: ${l.rejectionCode} — ${findRejectionCode(l.rejectionCode)?.label ?? "motivo desconhecido"}`
                        : "Reprovada antes de o código de motivo existir.";
                  return (
                    <tr
                      key={l.id}
                      className="border-b border-border transition-colors last:border-0 hover:bg-secondary/50"
                    >
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pr-4 font-data">
                        {dataCurta(l.createdAt)}
                      </td>
                      {/* O nome abre a ficha, desde 29/10/2026, a mesma do
                          botão Analisar: as 18 respostas, as fotos e o diário são
                          o cadastro integral da candidata. Primeiro e segundo
                          nome, com o inteiro no title. shortName é só exibição, e
                          a busca da barra de filtros continua casando com o nome
                          completo.

                          Sem as respostas carregadas, quando a linha é apagada
                          entre as duas consultas, o nome fica texto: botão que
                          abre modal vazio é pior que nome que não clica. */}
                      <td className="border-r border-border py-2 pl-4 pr-4" title={l.contactName}>
                        {respostas ? (
                          <LeadRowActions
                            lead={respostas}
                            alerts={alertasPorLead.get(l.id) ?? []}
                            ehGestao={ehGestao}
                            vendedorasAtivas={vendedorasAtivas}
                            gatilho="nome"
                          />
                        ) : (
                          shortName(l.contactName)
                        )}
                      </td>
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                        {SELECT_BRAND_LABEL[l.brand]}
                      </td>
                      <td className="border-r border-border py-2 pl-4 pr-4">{l.city}</td>
                      {/* UF em coluna estreita e própria. É dado de largura
                          fixa, e colado na cidade impedia filtrar e ler por
                          estado de relance. */}
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                        {l.state}
                      </td>
                      <td className="border-r border-border py-2 pl-4 pr-4">
                        {l.instagram ? `@${l.instagram}` : "—"}
                      </td>
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4 font-data">
                        {formatCnpj(l.cnpj)}
                      </td>
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                        <LeadStatusCell status={l.status} motivo={motivoReprovacao} />
                      </td>
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                        <LeadPurchaseCell
                          leadId={l.id}
                          status={l.status}
                          purchaseState={l.purchaseState}
                        />
                      </td>
                      {/* Agendou. O texto sai do rotuloDeAgendamento, que decide
                          entre os quatro casos: data, sem data, recusa e
                          "ninguém perguntou". Ver a função, onde está escrito por
                          que nulo não pode virar "Não".

                          Lê das respostas e não de l: a data já vem dali
                          formatada no fuso do negócio (ver o comentário no
                          presentationLabel acima), e é a mesma string que a ficha
                          e o card da tarefa mostram. Reformatar aqui criaria uma
                          segunda versão da mesma hora pra divergir. Sem as
                          respostas carregadas a célula fica em travessão, igual
                          ao nome que não clica. */}
                      <td className="w-px whitespace-nowrap border-r border-border py-2 pl-4 pr-4">
                        {agendamento ? (
                          <span className="inline-flex items-center gap-1">
                            {agendamento.texto}
                            {agendamento.confirmada && (
                              <>
                                <Check
                                  aria-hidden="true"
                                  className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400"
                                />
                                <span className="sr-only">A cliente confirmou.</span>
                              </>
                            )}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      {/* Exibida em maiúsculas (decisão 19). A action já grava
                          assim, e o uppercase aqui cobre registro antigo que
                          tenha entrado por outro caminho. */}
                      <td className="border-r border-border py-2 pl-4 pr-4 uppercase">
                        {l.assistantName ?? "—"}
                      </td>
                      {ehGestao && (
                        <td
                          className="border-r border-border py-2 pl-4 pr-4"
                          title={l.sellerName ?? undefined}
                        >
                          {l.sellerName ? shortName(l.sellerName) : "—"}
                        </td>
                      )}
                      <td className="py-2 pl-4 pr-4 text-right">
                        {/* Sem as respostas completas não tem o que analisar. Só
                            acontece se a linha for apagada entre as duas
                            consultas, e aí a tela diz isso em vez de abrir um
                            modal vazio. */}
                        {respostas ? (
                          <LeadRowActions
                            lead={respostas}
                            alerts={alertasPorLead.get(l.id) ?? []}
                            ehGestao={ehGestao}
                            vendedorasAtivas={vendedorasAtivas}
                          />
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            Candidatura não encontrada
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {leads.length === 0 && (
                  <tr>
                    <td colSpan={colunas} className="py-10 text-center">
                      {/* Estado vazio informativo. Uma vendedora que ainda não
                          recebeu candidatura nenhuma é a primeira experiência
                          normal desta tela, não uma exceção. "Nenhum resultado"
                          deixaria ela achando que algo quebrou. */}
                      <span className="flex flex-col items-center gap-2 text-muted-foreground">
                        <Inbox className="h-6 w-6" aria-hidden />
                        {temFiltro ? (
                          <>
                            <span>Nenhuma candidatura com esse filtro.</span>
                            <Button asChild variant="outline" size="sm">
                              <Link href="/vendas/analise-clientes">Ver todas</Link>
                            </Button>
                          </>
                        ) : ehGestao ? (
                          <span>
                            Nenhuma candidatura recebida ainda. Elas aparecem aqui assim que
                            uma lojista enviar o formulário da landing page.
                          </span>
                        ) : (
                          <span>
                            Nenhuma candidatura na sua fila ainda. Elas chegam aqui quando uma
                            lojista envia o formulário pelo seu link de indicação.
                          </span>
                        )}
                      </span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {total > 0 && (
            <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
              <span>
                Página {pageSafe} de {totalPages} · {total} candidatura
                {total === 1 ? "" : "s"}
              </span>
              <div className="flex gap-2">
                {pageSafe > 1 ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={pageHref(pageSafe - 1)}>Anterior</Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    Anterior
                  </Button>
                )}
                {pageSafe < totalPages ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={pageHref(pageSafe + 1)}>Próxima</Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" disabled>
                    Próxima
                  </Button>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Importação da planilha antiga: só Gestão, e abaixo da tabela desde
          28/10/2026. É carga de histórico, não operação do dia, e no topo do
          card ela empurrava pra baixo justamente a lista que a pessoa vem ver. A
          action valida e recusa linha por linha (ver
          src/lib/wholesale-import.ts). */}
      {ehGestao && (
        <CsvImport
          title="Importar candidaturas da planilha"
          description="Baixe o modelo, preencha no Excel o que a planilha antiga tem, salve como CSV e envie."
          columns={COLUNAS_IMPORT.map((c) => c.nome)}
          sample={COLUNAS_IMPORT.map((c) => c.exemplo)}
          action={importWholesaleLeadsCsv}
        />
      )}
    </div>
  );
}
