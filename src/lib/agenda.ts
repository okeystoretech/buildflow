import { FUSO_NEGOCIO, instanteNoFuso } from "@/lib/rank-window";

/**
 * A AGENDA DE TAREFAS como CALENDÁRIO.
 *
 * Só a conta: nada de Prisma, nada de componente. É o mesmo arranjo de
 * `cronograma.ts`, e por um motivo prático — a grade (quais dias a visão
 * mostra, para onde a seta anda, o que o cabeçalho escreve) é REAPROVEITADA
 * de lá. Aquelas funções trabalham sobre chaves "AAAA-MM-DD", que são datas
 * sem fuso, então servem aos dois calendários sem herdar nada de conteúdo.
 *
 * O QUE **NÃO** VEM DE LÁ é a conversão instante -> dia, e essa é a diferença
 * que importa. O Cronograma lê `scheduledAt` em UTC (ver `dataEHoraDaAtividade`);
 * a tarefa é marcada no fuso do NEGÓCIO, e uma às 22:00 de Brasília é 01:00Z do
 * dia seguinte. Lida em UTC, ela apareceria na célula de amanhã, dentro de um
 * calendário que a pessoa abriu para ver hoje.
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
 * A hora de um instante, "HH:MM", no fuso do negócio. O PAR de `chaveDoDia`.
 *
 * Existe porque as duas metades de "agora" têm de vir do MESMO relógio. Marcar
 * a tarefa com o dia daqui e a hora do navegador produz um par que nunca
 * existiu: 22:30 de Brasília gravado como dia 07 às 01:30 cai na linha da 01h
 * da véspera na grade. `tasks-board.tsx` já tinha tropeçado nisso pelo lado do
 * dia e resolveu tomando o hoje do servidor.
 *
 * `hour12: false` e não `hourCycle`: em alguns ambientes o primeiro devolve
 * "24:00" para a meia-noite, que o regex "HH:MM" do schema recusaria. O
 * `en-GB` entrega "00:00", e a checagem prende isso.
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
 * O instante que a coluna `scheduledOn` guarda para uma chave: meia-noite no
 * fuso do negócio. É o par exato de `chaveDoDia` — `chaveDoDia(instanteDoDia(k))`
 * devolve `k` para toda chave válida, e é isso que a checagem prende.
 */
export function instanteDoDia(chave: string): Date {
  const [ano, mes, dia] = chave.split("-").map(Number);
  return instanteNoFuso(ano, mes, dia);
}

/**
 * O recorte a pedir ao banco: `[primeiro dia, dia seguinte ao último)`.
 *
 * Meia aberta no fim, e não `lte` no último dia: `scheduledOn` é um instante, e
 * um `lte` na meia-noite do último dia devolveria só as tarefas gravadas
 * exatamente à meia-noite — ou seja, todas, por acaso, enquanto a gravação for
 * sempre meia-noite. No dia em que alguém gravar uma hora ali, o último dia da
 * visão esvaziaria sozinho.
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
 * Lê a CHAVE, não a posição na lista. A vista de dia desenha uma coluna só, e
 * indexar o rótulo pela posição escrevia "SEGUNDA" em cima de toda quarta-feira
 * — foi o que apareceu na tela em 02/12/2026. A semana começa na segunda
 * porque é assim que `diasDaVisao` monta o recorte.
 */
export function diaDaSemana(chave: string): number {
  const [a, m, d] = chave.split("-").map(Number);
  return (new Date(Date.UTC(a, m - 1, d)).getUTCDay() + 6) % 7;
}

/* ------------------------------------------------------------ grade de horas */

/**
 * Primeira e última hora que a grade de semana/dia mostra sem dado nenhum.
 *
 * 07h–19h porque o Comercial atende das 08:30 às 17:30, com uma hora de folga
 * de cada lado para o que escapa. Começar às 06h e ir até as 22h desenharia
 * sete linhas vazias por dia e espremeria o expediente inteiro num terço da
 * tela — e a tarefa fora do expediente continua aparecendo, porque a faixa
 * alarga pelo dado (ver `faixaDeHoras`).
 */
export const HORA_PADRAO_INICIO = 7;
export const HORA_PADRAO_FIM = 19;

/**
 * A hora de um `startTime` "HH:MM", ou `null` quando não há horário.
 *
 * Texto ilegível devolve `null` em vez de `NaN`: a coluna é texto livre desde
 * que o modelo nasceu, e um `NaN` aqui viraria índice de linha inexistente —
 * o card simplesmente não desenharia, sem erro nenhum para denunciar.
 */
export function horaDoCard(startTime: string | null): number | null {
  const min = minutosDoRelogio(startTime);
  return min === null ? null : Math.floor(min / 60);
}

/**
 * O mesmo "HH:MM" em MINUTOS desde a meia-noite, ou `null` se for ilegível.
 *
 * É a forma com que se compara horário sem errar: "09:30" e "10:00" viram 570
 * e 600, e a conta de sobreposição (`disponibilidade.ts`) vira subtração. A
 * mesma recusa de `horaDoCard` — texto livre que não é relógio devolve `null`,
 * nunca `NaN`, porque `NaN` em comparação é sempre `false` e um compromisso
 * ilegível passaria a NÃO ocupar horário nenhum, em silêncio.
 */
export function minutosDoRelogio(hhmm: string | null): number | null {
  if (!hhmm) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * As horas que a grade desenha: 07h–19h, ALARGADAS pelo que existe no dia.
 *
 * A faixa fixa seria mais simples e perderia tarefa: uma marcada para as 05:00
 * não teria linha onde morar e sumiria da semana inteira — o calendário
 * mostraria um dia vazio que não está vazio. Alargar é a única opção que não
 * esconde dado, e é mais barata que rolar 24 linhas por padrão, que é o que o
 * Google Calendar faz com uma barra de rolagem que não temos aqui.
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
 * "09:00" -> "9h", "08:30" -> "8:30", "14:00" -> "14h".
 *
 * Só para o CHIP do mês, onde a célula de um dia tem ~110px na tela de quem
 * usa isto: ali "09:00 " come quase metade da largura e sobra "Ligar para…"
 * para o título. Hora redonda é a maioria das tarefas, e cortar os dois
 * zeros devolve esse espaço. Nas grades de semana e dia a hora não aparece
 * no chip — a LINHA já é a hora.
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
 * Quanto do dia já saiu, para o ACOMPANHAMENTO.
 *
 * Pura e exportada para ser conferida por script pelo mesmo motivo de
 * `taxaDeConversao`: é uma divisão com denominador que pode ser zero, e o
 * resultado vai para uma barra — um `NaN` ali desenha uma barra vazia que
 * parece "nada concluído", e não "nada a concluir".
 */
export function andamentoDoDia(status: string[]): AndamentoDoDia {
  const total = status.length;
  const concluidas = status.filter((s) => s === "CONCLUIDA").length;
  return { total, concluidas, pct: total === 0 ? 0 : Math.round((concluidas / total) * 100) };
}

/* ------------------------------------------------------------- aparência */

/**
 * O rótulo e as cores de cada etapa, UMA VEZ.
 *
 * Mora aqui, e não no componente, porque DUAS telas desenham a mesma etapa: o
 * calendário e a visão de quadro que ele preservou. Com o mapa dentro de um
 * dos dois, "Fazendo" seria âmbar num e outra coisa no outro — e ninguém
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
 * O COMPROMISSO QUE VEIO DE FORA, em azul.
 *
 * Nasce do formulário público: tem lojista do outro lado, hora combinada com
 * ela e nenhuma chance de ser remarcado por conta própria. O resto da agenda a
 * vendedora escreveu sozinha e remarca quando quiser. Misturados na mesma cor,
 * o único card da semana com outra pessoa esperando some entre dez lembretes.
 *
 * O AZUL SUBSTITUI a cor de etapa, e não se soma a ela: dois chips coloridos
 * numa célula de 110px viram ruído. A etapa continua dita pelo PONTO (que
 * segue vindo de `STATUS_META`), pelo risco em "Concluída" e pelo `sr-only` —
 * ou seja, por três sinais que não dependem de enxergar a cor do fundo.
 *
 * Aqui, e não no componente, pela mesma razão de `STATUS_META`: o calendário e
 * o quadro desenham o mesmo card.
 */
export const APRESENTACAO = {
  label: "Apresentação",
  chip: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40",
  /**
   * No quadro o card é uma placa com borda neutra, e o azul entra como FAIXA
   * LATERAL — não como borda inteira: medido na tela, um aro azul de 1px ao
   * redor de uma placa escura não se distingue do aro cinza das outras. A
   * faixa de 4px se lê de relance numa coluna rolando.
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
