import Link from "next/link";
import { CalendarDays, ChevronLeft, ChevronRight, LayoutGrid } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { atorDeUsuario } from "@/lib/wholesale-actor";
import { canDecideLead, type WholesaleActor } from "@/lib/wholesale-permissions";
import {
  ancoraDaQuery,
  deslocar,
  diasDaVisao,
  doMesDaAncora,
  periodoDaQuery,
  recorteDaVisao,
  rotuloDaVisao,
  type Periodo,
} from "@/lib/cronograma";
import {
  andamentoDoDia,
  chaveDoDia,
  diaDaSemana,
  faixaDeHoras,
  horaDoCard,
  indexarPorChave,
  recorteEmInstantes,
  rotuloDaHora,
} from "@/lib/agenda";
import { cn } from "@/lib/utils";
import { CardDaTarefa, NovaTarefa, NovaTarefaNoDia, type TarefaDaAgenda } from "./tarefa-client";
import { formatPhone } from "@/lib/phone";
import { WHOLESALE_CONTENT } from "@/lib/wholesale-content";
import { WholesaleBrand } from "@prisma/client";
import { SELECT_BRANDS } from "@/lib/select-brand";
import { AgendamentosFiltros } from "./filtros-client";
import {
  linkDoWhatsApp,
  mensagemDoWhatsApp,
  textoDoCardPara,
  cardFoiCensurado,
} from "@/lib/wholesale-presentation";
import { TasksBoard, type TaskCard } from "./tasks-board";

/**
 * O bloco "falar com a lojista" de um card, ou `null` se ele não é de
 * candidatura.
 *
 * MONTADO NO SERVIDOR porque metade dele é segredo de outra tela: o telefone
 * cru da lojista e o caminho do vídeo não precisam viajar para o navegador em
 * forma bruta, e a mensagem do WhatsApp usa o fuso do negócio — montá-la no
 * cliente a escreveria com o relógio do celular de quem abriu a ficha.
 *
 * Sem `presentationAt` não há mensagem a escrever (a data é o assunto dela), e
 * o card volta a ser um card comum: é o caso do lead cuja apresentação foi
 * apagada depois de o card existir.
 */
function contatoDoCard(
  t: {
    userId: string;
    lead: {
      id: string;
      sellerId: string | null;
      brand: "OKEY" | "LOV_CLUB";
      phone: string;
      contactName: string;
      presentationAt: Date | null;
      presentationConfirmed: boolean | null;
    } | null;
    user: { name: string };
  },
  videoDe: Map<string, { path: string; sizeBytes: number }>,
  viewerId: string,
  /** `null` para quem não é da ferramenta de atacado (FINANCEIRO, por exemplo). */
  ator: WholesaleActor | null,
): TarefaDaAgenda["contato"] {
  // `!ator` É PARTE DA GUARDA DE SAÍDA, e não só do `podeConfirmar` lá embaixo.
  // A decisão 17 tira o FINANCEIRO da ferramenta de atacado, e é como `ator`
  // nulo que isso chega aqui. Sem esta condição só os BOTÕES sumiam: o bloco
  // continuava montado, com o telefone cru da lojista e o link de WhatsApp
  // dentro, para um perfil que foi excluído da ferramenta de propósito.
  if (!t.lead || !t.lead.presentationAt || !ator) return null;
  const video = videoDe.get(`${t.userId}:${t.lead.brand}`) ?? null;
  return {
    leadId: t.lead.id,
    confirmada: t.lead.presentationConfirmed,
    // ESPELHA A REGRA DA ACTION, e não o dono do card. São coisas diferentes:
    // a Gestão abre o card de qualquer vendedora e PODE confirmar, enquanto
    // uma vendedora cujo lead andou no rodízio tem o card e não pode mais.
    // Sem isto a ficha mostrava os dois botões para todo mundo, e eles só
    // sabiam recusar.
    podeConfirmar: ator !== null && canDecideLead(ator, { sellerId: t.lead.sellerId }),
    marca: t.lead.brand,
    nomeDaMarca: WHOLESALE_CONTENT[t.lead.brand].brandName,
    whatsapp: linkDoWhatsApp(
      t.lead.phone,
      mensagemDoWhatsApp({
        contactName: t.lead.contactName,
        vendedora: t.user.name,
        brand: t.lead.brand,
        quando: t.lead.presentationAt,
      }),
    ),
    telefone: formatPhone(t.lead.phone),
    video: video ? { url: `/api/uploads/${video.path}`, sizeBytes: video.sizeBytes } : null,
    podeDefinir: t.userId === viewerId,
  };
}

/**
 * AGENDA DE TAREFAS — o calendário pessoal (e, para a Gestão, o da equipe).
 *
 * CALENDÁRIO desde 02/12/2026, a pedido do dono, com o Google Calendar como
 * referência: mês / semana / dia, setas de período e a criação pelo próprio
 * dia. Até aqui era um kanban de três colunas sem data nenhuma — uma
 * tarefa marcada para daqui a duas semanas aparecia HOJE, e o único jeito de
 * não mentir era escrever a data dentro do título (ver `wholesale-presentation.ts`).
 *
 * O QUADRO NÃO MORREU: vive em `?vista=quadro`, com as mesmas três colunas de
 * sempre. Calendário e kanban respondem a perguntas diferentes — "o que tenho
 * na quinta?" e "o que está parado?" — e trocar uma pela outra tiraria da
 * equipe uma ferramenta que ela usa todo dia para entregar outra. Mesmo
 * arranjo do Cronograma de Conteúdo, que tem Calendário e Funil.
 *
 * A GRADE É DO SERVIDOR. Período e navegação são `<Link>` com `?periodo=` e
 * `?data=`; só o card e o formulário são cliente. É a mesma decisão (e o mesmo
 * motivo) do Cronograma.
 *
 * O FUSO É O DO NEGÓCIO, e esta é a diferença para o Cronograma, que lê as
 * datas dele em UTC. Uma tarefa das 22:00 de Brasília é 01:00Z do dia
 * seguinte: lida em UTC, ela apareceria na célula de amanhã. Quem faz a
 * conversão é `chaveDoDia`, e `scripts/checks/agenda.ts` prende as viradas.
 */
export const dynamic = "force-dynamic";

const COLUNAS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];
const CURTAS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

type Vista = "calendario" | "quadro";
const vistaDaQuery = (v: string | undefined): Vista => (v === "quadro" ? "quadro" : "calendario");

/**
 * A marca escolhida, ou `null` para "todas".
 *
 * LISTA BRANCA e não repasse: o valor vem da query e termina dentro de um
 * `where` do Prisma. Marca desconhecida vira "todas" em vez de erro — é um
 * recorte de visualização, e link velho ou dedo torto não deve dar tela de
 * erro numa agenda.
 */
const marcaDaQuery = (m: string | undefined): WholesaleBrand | null =>
  SELECT_BRANDS.includes(m as WholesaleBrand) ? (m as WholesaleBrand) : null;

const PERIODOS: { chave: Periodo; rotulo: string }[] = [
  { chave: "mes", rotulo: "Mês" },
  { chave: "semana", rotulo: "Semana" },
  { chave: "dia", rotulo: "Dia" },
];

/** Altura mínima da célula do mês. Na semana e no dia a linha é a hora. */
const ALTURA_MES = "min-h-[7rem]";

export default async function TarefasPage(props: {
  searchParams: Promise<{ periodo?: string; data?: string; vista?: string; marca?: string; vendedora?: string }>;
}) {
  const session = await requireRole(["VENDAS", "GESTAO", "FINANCEIRO"]);
  const searchParams = await props.searchParams;
  const isGestao = session.role === "GESTAO";

  // HOJE NO FUSO DO NEGÓCIO, e não `new Date()` cru. `ancoraDaQuery` fatia a
  // data em UTC (ela é do Cronograma, que trabalha assim): depois das 21:00 de
  // Brasília o calendário abriria no dia seguinte. O meio-dia UTC garante que a
  // fatia caia no dia certo em qualquer hora do dia.
  const chaveDeHoje = chaveDoDia(new Date());
  const hoje = new Date(`${chaveDeHoje}T12:00:00.000Z`);

  const periodo = periodoDaQuery(searchParams.periodo);
  const ancora = ancoraDaQuery(searchParams.data, hoje);
  const vista = vistaDaQuery(searchParams.vista);
  const dias = diasDaVisao(periodo, ancora);
  const { de, ate } = recorteDaVisao(periodo, ancora);

  const marca = marcaDaQuery(searchParams.marca);
  // VENDEDORA SÓ PARA A GESTÃO, e conferido AQUI e não só escondendo o seletor:
  // sem esta linha, uma vendedora mandando `?vendedora=<id da colega>` na mão
  // trocaria o próprio escopo pelo dela. A tela esconder é conveniência.
  const vendedora = isGestao ? (searchParams.vendedora ?? "") : "";

  // O ESCOPO É O MESMO DE ANTES: a vendedora vê as dela, a Gestão vê todas.
  // Ele vem primeiro no `where`, e o recorte de dias só o estreita.
  //
  // A MARCA entra como filtro na RELAÇÃO: `lead: { brand }` só casa linha que
  // TEM candidatura, então escolher uma marca esconde a tarefa escrita à mão —
  // que é o combinado (ver `filtros-client.tsx`), e sai de graça da semântica
  // do Prisma para relação anulável, sem um segundo `OR`.
  const escopo = {
    ...(isGestao ? (vendedora ? { userId: vendedora } : {}) : { userId: session.userId }),
    ...(marca ? { lead: { brand: marca } } : {}),
  };

  // O CALENDÁRIO PEDE SÓ O QUE A VISÃO MOSTRA (no máximo 42 dias). O quadro
  // segue pedindo tudo, como sempre pediu — mudar o recorte dele seria mexer
  // numa tela que ninguém pediu para mexer.
  const linhas = await prisma.dailyTask.findMany({
    where:
      vista === "calendario" ? { ...escopo, scheduledOn: recorteEmInstantes(de, ate) } : escopo,
    include: {
      user: { select: { name: true } },
      // A CANDIDATURA DO CARD, só o que a ficha fala com a lojista: marca,
      // telefone e nome. Nada de CNPJ, faturamento ou fotos — a ficha é um
      // card de agenda, não a ficha de análise da candidatura.
      lead: {
        select: {
          id: true,
          sellerId: true,
          brand: true,
          phone: true,
          contactName: true,
          presentationAt: true,
          presentationConfirmed: true,
        },
      },
    },
    orderBy: [{ scheduledOn: "asc" }, { startTime: "asc" }, { position: "asc" }],
  });

  // O VÍDEO É DA VENDEDORA, NÃO DO CARD: uma consulta para a tela inteira, e
  // não uma por card. Numa visão de mês com vinte apresentações, o `include`
  // teria pedido a mesma linha vinte vezes.
  const donos = [...new Set(linhas.filter((t) => t.lead).map((t) => t.userId))];

  // AS DUAS JUNTAS, e não uma depois da outra: nada do ator depende do vídeo
  // nem o contrário, então em sequência a tela esperava duas idas ao banco
  // onde cabia uma. Cada posição guarda o próprio `donos.length ? ... : null`
  // — numa agenda sem apresentação nenhuma, nenhuma das duas tem o que buscar.
  //
  // O ATOR DO ATACADO é lido uma vez para a tela inteira, e relido do banco
  // pelo helper da casa, porque `requireRole` libera o PAPEL e não o escopo de
  // venda — é a mesma regra da Análise de Clientes.
  const [videos, ator] = await Promise.all([
    donos.length
      ? prisma.wholesaleVideo.findMany({
          where: { userId: { in: donos } },
          select: { userId: true, brand: true, path: true, sizeBytes: true },
        })
      : Promise.resolve([]),
    donos.length ? atorDeUsuario(session.userId) : Promise.resolve(null),
  ]);
  const videoDe = new Map(videos.map((v) => [`${v.userId}:${v.brand}`, v]));

  const tarefas: TarefaDaAgenda[] = linhas.map((t) => {
    // Título e notas passam pela MESMA guarda do bloco de contato: eles
    // carregam o nome da lojista e o WhatsApp dela, e chegavam à tela sem
    // nenhuma. Ver `textoDoCardPara`.
    const texto = textoDoCardPara(t, t.leadId !== null, ator !== null);
    return {
      id: t.id,
      title: texto.title,
      chave: chaveDoDia(t.scheduledOn),
      startTime: t.startTime,
      endTime: t.endTime,
      category: t.category,
      notes: texto.notes,
      status: t.status,
      ownerName: isGestao ? t.user.name : null,
      deCandidatura: t.leadId !== null,
      censurado: cardFoiCensurado(t.leadId !== null, ator !== null),
      contato: contatoDoCard(t, videoDe, session.userId, ator),
    };
  });

  // A LISTA DO SELETOR é quem pode SER dona de uma tarefa — `createTask` exige
  // VENDAS ou GESTAO, e o Plano de Ação do Acompanhamento cria tarefa para o
  // próprio gestor. As INATIVAS entram: tarefa antiga continua apontando para
  // quem saiu da equipe, e sem o nome na lista ela ficaria inalcançável.
  const vendedoras = isGestao
    ? await prisma.user.findMany({
        where: { role: { in: ["VENDAS", "GESTAO"] } },
        orderBy: { name: "asc" },
        select: { id: true, name: true },
      })
    : [];

  const porDia = indexarPorChave(tarefas);
  const andamento = andamentoDoDia(tarefas.map((t) => t.status));

  const href = (troca: { p?: Periodo; d?: string; v?: Vista }) => {
    const q = new URLSearchParams();
    q.set("periodo", troca.p ?? periodo);
    q.set("data", troca.d ?? ancora);
    q.set("vista", troca.v ?? vista);
    // OS FILTROS VIAJAM JUNTO. Esta URL é montada do zero, então sem estas
    // duas linhas a seta de mês e a troca de vista apagariam o recorte que a
    // pessoa acabou de escolher — e o seletor ainda mostraria a marca, porque
    // ele lê a URL. O caminho de ida (`useFilterQuery`) já preserva estes.
    if (marca) q.set("marca", marca);
    if (vendedora) q.set("vendedora", vendedora);
    return `/vendas/tarefas?${q.toString()}`;
  };

  return (
    <div className="space-y-4">
      {/* CABEÇALHO: navegação à esquerda, recortes à direita — a mesma divisão
          do Cronograma, porque é a mesma pergunta feita na mesma ordem. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* As setas só existem na vista de CALENDÁRIO. O quadro mostra a fila
            inteira, sem recorte de período, e deixar "Dezembro 2026 ‹ ›" em
            cima dele prometia um filtro que não existe.

            SEM BOTÃO "HOJE" (retirado a pedido do dono em 03/12/2026): a volta
            para hoje é o próprio link do menu, porque a tela sem `?data` já
            abre na data corrente (ver `ancoraDaQuery`). */}
        <div className={cn("flex items-center gap-2", vista === "quadro" && "hidden")}>
          <Link
            href={href({ d: deslocar(periodo, ancora, -1) })}
            aria-label="Período anterior"
            className="rounded-lg border border-border p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </Link>
          <h2 className="min-w-[11rem] text-base font-bold">{rotuloDaVisao(periodo, ancora)}</h2>
          <Link
            href={href({ d: deslocar(periodo, ancora, 1) })}
            aria-label="Próximo período"
            className="rounded-lg border border-border p-1.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <AgendamentosFiltros
            defaultMarca={marca ?? ""}
            defaultVendedora={vendedora}
            vendedoras={vendedoras}
          />
          {/* VISTA e PERÍODO com a mesma moldura: são controles irmãos, e dar
              molduras diferentes obriga a reaprender cada um. */}
          <div className="flex items-center gap-1 rounded-lg border border-border p-1">
            {(
              [
                { chave: "calendario" as const, rotulo: "Calendário", Icone: CalendarDays },
                { chave: "quadro" as const, rotulo: "Quadro", Icone: LayoutGrid },
              ]
            ).map(({ chave, rotulo, Icone }) => (
              <Link
                key={chave}
                href={href({ v: chave })}
                aria-current={vista === chave ? "page" : undefined}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium transition-colors",
                  vista === chave
                    ? "bg-vendas text-vendas-fg"
                    : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                <Icone className="h-3.5 w-3.5" aria-hidden />
                {rotulo}
              </Link>
            ))}
          </div>

          {vista === "calendario" && (
            <div className="flex items-center gap-1 rounded-lg border border-border p-1">
              {PERIODOS.map((p) => (
                <Link
                  key={p.chave}
                  href={href({ p: p.chave })}
                  aria-current={periodo === p.chave ? "page" : undefined}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm font-medium transition-colors",
                    periodo === p.chave
                      ? "bg-vendas text-vendas-fg"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {p.rotulo}
                </Link>
              ))}
            </div>
          )}

          {/* O QUADRO traz o seu próprio "Nova tarefa", que abre o formulário
              dele. Dois botões iguais lado a lado só fariam o usuário escolher
              entre dois caminhos para a mesma coisa. */}
          {vista === "calendario" && <NovaTarefa chave={ancora} />}
        </div>
      </div>

      {/* ACOMPANHAMENTO do recorte inteiro. Uma linha, não um painel: a
          pergunta ("quanto do período já saiu?") tem uma resposta só, e um
          cartão para ela roubaria altura da grade, que é a tela. */}
      {vista === "calendario" && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-2.5">
          <p className="text-sm">
            <span className="font-bold">{andamento.concluidas}</span>
            <span className="text-muted-foreground">
              {" "}
              de {andamento.total} {andamento.total === 1 ? "tarefa" : "tarefas"} concluída
              {andamento.concluidas === 1 ? "" : "s"}
            </span>
          </p>
          <div className="h-1.5 min-w-[6rem] flex-1 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-emerald-500 transition-[width]"
              style={{ width: `${andamento.pct}%` }}
            />
          </div>
          <span className="text-sm font-semibold tabular-nums">{andamento.pct}%</span>
        </div>
      )}

      {vista === "quadro" ? (
        <TasksBoard
          cards={tarefas.map(
            (t): TaskCard => ({
              id: t.id,
              title: t.title,
              scheduledOn: t.chave,
              startTime: t.startTime,
              endTime: t.endTime,
              category: t.category,
              notes: t.notes,
              status: t.status as TaskCard["status"],
              ownerName: t.ownerName,
              deCandidatura: t.deCandidatura,
              censurado: t.censurado,
            }),
          )}
          canManage
          hoje={chaveDeHoje}
        />
      ) : periodo === "mes" ? (
        <GradeDoMes
          dias={dias}
          ancora={ancora}
          chaveDeHoje={chaveDeHoje}
          porDia={porDia}
        />
      ) : (
        <GradeDeHoras dias={dias} chaveDeHoje={chaveDeHoje} porDia={porDia} tarefas={tarefas} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------- mês */

function GradeDoMes({
  dias,
  ancora,
  chaveDeHoje,
  porDia,
}: {
  dias: string[];
  ancora: string;
  chaveDeHoje: string;
  porDia: Map<string, TarefaDaAgenda[]>;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="grid grid-cols-7 border-b border-border bg-secondary/40">
        {COLUNAS.map((c, i) => (
          <div
            key={c}
            className="px-2 py-2 text-center text-xs font-semibold uppercase tracking-wide text-muted-foreground"
          >
            {/* O nome inteiro só a partir de `sm`: em sete colunas no celular,
                "Segunda" quebra a célula em duas linhas de cabeçalho. */}
            <span className="hidden sm:inline">{c}</span>
            <span className="sm:hidden">{CURTAS[i]}</span>
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {dias.map((chave) => {
          const doMes = doMesDaAncora(chave, ancora);
          const ehHoje = chave === chaveDeHoje;
          const lista = porDia.get(chave) ?? [];
          const a = andamentoDoDia(lista.map((t) => t.status));
          return (
            <div
              key={chave}
              className={cn(
                "group/dia flex flex-col gap-1 border-b border-r border-border p-1.5 [&:nth-child(7n)]:border-r-0",
                ALTURA_MES,
                // O mês vizinho entra apagado, e não fora: a grade precisa de
                // semanas inteiras, e buraco na primeira linha não é calendário.
                !doMes && "bg-secondary/30",
              )}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className={cn(
                    "flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-semibold",
                    ehHoje
                      ? "bg-vendas text-vendas-fg"
                      : doMes
                        ? "text-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {Number(chave.slice(8))}
                </span>
                <div className="flex items-center gap-1">
                  {/* O ANDAMENTO DO DIA em número, não em barra: numa célula de
                      7rem a barra seria um fio de 2px que ninguém lê. */}
                  {a.total > 0 && (
                    <span className="text-[0.625rem] font-medium tabular-nums text-muted-foreground">
                      {a.concluidas}/{a.total}
                    </span>
                  )}
                  <NovaTarefaNoDia chave={chave} />
                </div>
              </div>
              <div className="flex flex-col gap-1">
                {lista.map((t) => (
                  <CardDaTarefa key={t.id} tarefa={t} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------ semana e dia */

function GradeDeHoras({
  dias,
  chaveDeHoje,
  porDia,
  tarefas,
}: {
  dias: string[];
  chaveDeHoje: string;
  porDia: Map<string, TarefaDaAgenda[]>;
  tarefas: TarefaDaAgenda[];
}) {
  const horas = faixaDeHoras(tarefas.map((t) => t.startTime));
  // Coluna de hora + uma por dia. `grid-template-columns` inline porque o
  // número de dias muda com o período (1 ou 7), e Tailwind não gera classe
  // para valor calculado em tempo de execução.
  const colunas = `3.5rem repeat(${dias.length}, minmax(0, 1fr))`;

  /** As tarefas do dia numa hora; `null` é a faixa "Sem horário". */
  const naHora = (chave: string, h: number | null) =>
    (porDia.get(chave) ?? []).filter((t) => horaDoCard(t.startTime) === h);

  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card">
      <div className="min-w-[44rem]">
        {/* Cabeçalho dos dias */}
        <div className="grid border-b border-border bg-secondary/40" style={{ gridTemplateColumns: colunas }}>
          <div />
          {dias.map((chave) => {
            const ehHoje = chave === chaveDeHoje;
            return (
              <div key={chave} className="border-l border-border px-2 py-2 text-center">
                <p className="text-[0.625rem] font-semibold uppercase tracking-wide text-muted-foreground">
                  {dias.length === 1 ? COLUNAS[diaDaSemana(chave)] : CURTAS[diaDaSemana(chave)]}
                </p>
                <p
                  className={cn(
                    "mx-auto mt-0.5 flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-sm font-bold",
                    ehHoje && "bg-vendas text-vendas-fg",
                  )}
                >
                  {Number(chave.slice(8))}
                </p>
              </div>
            );
          })}
        </div>

        {/* SEM HORÁRIO, no topo — é a linha "dia inteiro" do Google Calendar.
            `startTime` é opcional desde que o modelo nasceu, e sem esta faixa
            toda tarefa sem hora sumiria da semana e do dia. */}
        <div className="grid border-b border-border" style={{ gridTemplateColumns: colunas }}>
          <div className="px-1.5 py-2 text-right text-[0.625rem] font-medium text-muted-foreground">
            Sem horário
          </div>
          {dias.map((chave) => (
            <div key={chave} className="group/dia min-h-[2.5rem] border-l border-border p-1">
              <div className="flex flex-col gap-1">
                {naHora(chave, null).map((t) => (
                  <CardDaTarefa key={t.id} tarefa={t} />
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* As horas */}
        {horas.map((h) => (
          <div
            key={h}
            className="grid border-b border-border last:border-b-0"
            style={{ gridTemplateColumns: colunas }}
          >
            <div className="px-1.5 pt-1 text-right text-[0.625rem] font-medium tabular-nums text-muted-foreground">
              {rotuloDaHora(h)}
            </div>
            {dias.map((chave) => (
              <div
                key={chave}
                className={cn(
                  "group/dia min-h-[3rem] border-l border-border p-1",
                  chave === chaveDeHoje && "bg-vendas/5",
                )}
              >
                <div className="mb-1 flex justify-end">
                  <NovaTarefaNoDia chave={chave} />
                </div>
                <div className="flex flex-col gap-1">
                  {naHora(chave, h).map((t) => (
                    <CardDaTarefa key={t.id} tarefa={t} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
