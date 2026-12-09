import { FUSO_NEGOCIO, instanteNoFuso } from "@/lib/rank-window";

/**
 * A agenda de tarefas vista como calendário.
 *
 * Só a conta: sem Prisma, sem componente. Copiei o arranjo do cronograma.ts por
 * preguiça produtiva: a grade (quais dias a visão mostra, pra onde a seta anda,
 * o que o cabeçalho escreve) é reaproveitada de lá. Aquelas funções mexem com
 * chaves "AAAA-MM-DD", que são datas sem fuso, então servem aos dois
 * calendários sem trazer conteúdo nenhum de carona.
 *
 * O que não vem de lá é a conversão instante para dia, e é aí que mora a
 * diferença. O Cronograma lê scheduledAt em UTC (ver dataEHoraDaAtividade). A
 * tarefa é marcada no fuso do negócio, e uma às 22:00 de Brasília é 01:00Z do
 * dia seguinte. Lida em UTC, ela aparece na célula de amanhã dentro de um
 * calendário que a pessoa abriu pra ver hoje.
 */

/** O dia de um instante, "AAAA-MM-DD", no fuso do negócio. */
export function chaveDoDia(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: FUSO_NEGOCIO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * A hora de um instante, "HH:MM", no fuso do negócio. É o par do chaveDoDia.
 *
 * Existe porque as duas metades de "agora" têm que sair do mesmo relógio.
 * Marcar a tarefa com o dia daqui e a hora do navegador monta um par que nunca
 * existiu: 22:30 de Brasília gravado como dia 07 às 01:30 vai pra linha da 01h
 * da véspera. O tasks-board.tsx já tinha tropeçado nisso pelo lado do dia e
 * resolveu pegando o hoje do servidor.
 *
 * hour12: false em vez de hourCycle porque em alguns ambientes o segundo
 * devolve "24:00" pra meia-noite, e o regex "HH:MM" do schema recusa. O en-GB
 * entrega "00:00", e tem checagem prendendo isso.
 */
export function horaDoDia(d: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: FUSO_NEGOCIO,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/**
 * O instante que a coluna scheduledOn guarda pra uma chave: meia-noite no fuso
 * do negócio. É o inverso exato do chaveDoDia. Pra toda chave válida,
 * chaveDoDia(instanteDoDia(k)) devolve k, e é isso que a checagem prende.
 */
export function instanteDoDia(chave: string): Date {
  const [ano, mes, dia] = chave.split("-").map(Number);
  return instanteNoFuso(ano, mes, dia);
}

/**
 * O recorte que vai pro banco: [primeiro dia, dia seguinte ao último).
 *
 * Aberto no fim, não lte no último dia. scheduledOn é um instante, e um lte na
 * meia-noite do último dia pegaria só as tarefas gravadas exatamente à
 * meia-noite. Ou seja: todas, por sorte, enquanto a gravação for sempre
 * meia-noite. No dia em que alguém gravar uma hora ali, o último dia da visão
 * esvazia sozinho e ninguém liga os pontos.
 */
export function recorteEmInstantes(de: string, ate: string): { gte: Date; lt: Date } {
  const fim = instanteDoDia(ate);
  return { gte: instanteDoDia(de), lt: new Date(fim.getTime() + 86_400_000) };
}

/** As tarefas de cada dia, prontas para a grade procurar pela chave. */
export function indexarPorChave<T extends { chave: string }>(itens: T[]): Map<string, T[]> {
  const mapa = new Map<string, T[]>();
  for (const i of itens) {
    const lista = mapa.get(i.chave);
    if (lista) lista.push(i);
    else mapa.set(i.chave, [i]);
  }
  return mapa;
}

/**
 * O dia da semana da chave: 0 = segunda, ..., 6 = domingo.
 *
 * Lê a chave, não a posição na lista. A vista de dia desenha uma coluna só, e
 * indexar o rótulo pela posição escrevia "SEGUNDA" em cima de toda
 * quarta-feira. Foi exatamente o que apareceu na tela em 02/12/2026. A semana
 * começa na segunda porque é assim que o diasDaVisao monta o recorte.
 */
export function diaDaSemana(chave: string): number {
  const [a, m, d] = chave.split("-").map(Number);
  return (new Date(Date.UTC(a, m - 1, d)).getUTCDay() + 6) % 7;
}

/* ------------------------------------------------------------ grade de horas */

/**
 * Primeira e última hora que a grade de semana e dia mostra sem dado nenhum.
 *
 * 07h às 19h porque o Comercial atende das 08:30 às 17:30, com uma hora de
 * folga de cada lado pro que escapa. De 06h às 22h daria sete linhas vazias por
 * dia e espremeria o expediente num terço da tela. A tarefa fora do expediente
 * continua aparecendo, porque a faixa alarga pelo dado (ver faixaDeHoras).
 */
export const HORA_PADRAO_INICIO = 7;
export const HORA_PADRAO_FIM = 19;

/**
 * A hora de um startTime "HH:MM", ou null quando não tem horário.
 *
 * Texto ilegível devolve null em vez de NaN. A coluna é texto livre desde que o
 * modelo nasceu, e um NaN aqui vira índice de linha que não existe: o card
 * simplesmente não desenha, sem um erro sequer pra denunciar.
 */
export function horaDoCard(startTime: string | null): number | null {
  const min = minutosDoRelogio(startTime);
  return min === null ? null : Math.floor(min / 60);
}

/**
 * O mesmo "HH:MM" em minutos desde a meia-noite, ou null se for ilegível.
 *
 * É assim que se compara horário sem errar: "09:30" e "10:00" viram 570 e 600,
 * e a conta de sobreposição (disponibilidade.ts) vira subtração. Mesma recusa
 * do horaDoCard: texto livre que não é relógio devolve null, nunca NaN. NaN em
 * comparação é sempre false, e aí um compromisso ilegível deixaria de ocupar
 * horário nenhum, caladinho.
 */
export function minutosDoRelogio(hhmm: string | null): number | null {
  if (!hhmm) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * As horas que a grade desenha: 07h às 19h, alargadas pelo que existe no dia.
 *
 * Faixa fixa seria mais simples e perderia tarefa: uma marcada pras 05:00 não
 * tem linha onde morar e sai da semana inteira, e o calendário mostra um dia
 * vazio que não está vazio. Alargar é a única opção que não esconde dado, e sai
 * mais barato que rolar 24 linhas por padrão, que é o que o Google Calendar faz
 * com uma barra de rolagem que aqui não existe.
 */
export function faixaDeHoras(startTimes: (string | null)[]): number[] {
  let inicio = HORA_PADRAO_INICIO;
  let fim = HORA_PADRAO_FIM;
  for (const t of startTimes) {
    const h = horaDoCard(t);
    if (h === null) continue;
    if (h < inicio) inicio = h;
    if (h > fim) fim = h;
  }
  const horas: number[] = [];
  for (let h = inicio; h <= fim; h++) horas.push(h);
  return horas;
}

/** "06:00" a partir de 6. */
export const rotuloDaHora = (h: number) => `${String(h).padStart(2, "0")}:00`;

/**
 * "09:00" vira "9h", "08:30" vira "8:30", "14:00" vira "14h".
 *
 * Só pro chip do mês, onde a célula de um dia tem uns 110px na tela de quem usa
 * isto. Ali "09:00 " come quase metade da largura e sobra "Ligar para…" pro
 * título. Hora redonda é a maioria das tarefas, e cortar os dois zeros devolve
 * esse espaço. Nas grades de semana e dia a hora não vai no chip: a linha já é
 * a hora.
 */
export function horaCurta(startTime: string | null): string | null {
  const h = horaDoCard(startTime);
  if (h === null) return null;
  const min = startTime!.slice(3, 5);
  return min === "00" ? `${h}h` : `${h}:${min}`;
}

/* -------------------------------------------------------------- andamento */

export interface AndamentoDoDia {
  total: number;
  concluidas: number;
  /** 0–100, inteiro. Zero tarefas devolve 0, nunca NaN. */
  pct: number;
}

/**
 * Quanto do dia já saiu, pro acompanhamento.
 *
 * Pura e exportada pra ser conferida por script pelo mesmo motivo da
 * taxaDeConversao: é divisão com denominador que pode ser zero, e o resultado
 * vai pra uma barra. NaN ali desenha barra vazia, que se lê como "nada
 * concluído" quando a verdade é "nada a concluir".
 */
export function andamentoDoDia(status: string[]): AndamentoDoDia {
  const total = status.length;
  const concluidas = status.filter((s) => s === "CONCLUIDA").length;
  return { total, concluidas, pct: total === 0 ? 0 : Math.round((concluidas / total) * 100) };
}

/* ------------------------------------------------------------- aparência */

/**
 * O rótulo e as cores de cada etapa, uma vez só.
 *
 * Mora aqui e não no componente porque duas telas desenham a mesma etapa: o
 * calendário e a visão de quadro que ele preservou. Com o mapa dentro de um dos
 * dois, "Fazendo" fica âmbar num e sabe-se lá o quê no outro, e ninguém
 * descobre isso lendo um arquivo só.
 */
export const STATUS_META: Record<
  string,
  { label: string; chip: string; ponto: string; barra: string }
> = {
  A_FAZER: {
    label: "A Fazer",
    chip: "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/40",
    ponto: "bg-slate-500",
    barra: "bg-slate-400",
  },
  FAZENDO: {
    label: "Fazendo",
    chip: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40",
    ponto: "bg-amber-500",
    barra: "bg-amber-500",
  },
  CONCLUIDA: {
    label: "Concluída",
    chip: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40",
    ponto: "bg-emerald-500",
    barra: "bg-emerald-500",
  },
};

/**
 * O compromisso que veio de fora, em azul.
 *
 * Nasce do formulário público: tem lojista do outro lado, hora combinada com
 * ela e zero chance de ser remarcado por conta própria. O resto da agenda a
 * vendedora escreveu sozinha e remarca quando quiser. Na mesma cor, o único
 * card da semana com outra pessoa esperando desaparece entre dez lembretes.
 *
 * O azul substitui a cor de etapa, não soma com ela: dois chips coloridos numa
 * célula de 110px é ruído. A etapa continua dita pelo ponto (que segue vindo do
 * STATUS_META), pelo risco em "Concluída" e pelo sr-only. Três sinais que não
 * dependem de enxergar cor de fundo.
 *
 * Aqui e não no componente pela mesma razão do STATUS_META: o calendário e o
 * quadro desenham o mesmo card.
 */
export const APRESENTACAO = {
  label: "Apresentação",
  chip: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40",
  /**
   * No quadro o card é uma placa com borda neutra, e o azul entra como faixa
   * lateral, não como borda inteira. Olhei na tela: um aro azul de 1px em volta
   * de uma placa escura é indistinguível do aro cinza das outras. A faixa de
   * 4px se lê de relance numa coluna rolando.
   */
  borda: "border-l-4 border-l-blue-500",
};

/** A etapa seguinte na execução, ou `null` em "Concluída". */
export function proximaEtapa(status: string): string | null {
  if (status === "A_FAZER") return "FAZENDO";
  if (status === "FAZENDO") return "CONCLUIDA";
  return null;
}

/** A etapa anterior, para desfazer um avanço errado. `null` em "A Fazer". */
export function etapaAnterior(status: string): string | null {
  if (status === "CONCLUIDA") return "FAZENDO";
  if (status === "FAZENDO") return "A_FAZER";
  return null;
}
