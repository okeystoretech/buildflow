import { diaDaSemana, minutosDoRelogio } from "@/lib/agenda";

/**
 * A DISPONIBILIDADE DO COMERCIAL para apresentações, em slots de uma hora.
 *
 * Só a conta: nada de Prisma, nada de componente — como `agenda.ts`, e pelo
 * mesmo motivo. Esta conta roda em DOIS lugares que não podem divergir: o
 * calendário do formulário público (onde a lojista escolhe) e a validação do
 * envio (onde o servidor decide). Se cada um tivesse a sua versão, o dia
 * ficaria verde na tela e o envio recusaria — ou, pior, o contrário.
 *
 * O EXPEDIENTE veio do dono: "pronto para atender às 08:30, almoça às 11:30,
 * volta às 12:30 e vai embora às 17:30". Traduzido em slots inteiros que
 * cabem dentro dele, sem encostar no almoço nem passar da saída, dá OITO por
 * dia: 08:30, 09:30 e 10:30 de manhã; 12:30 a 16:30 de tarde. O último
 * termina exatamente às 17:30.
 *
 * SEGUNDA A SEXTA. Sábado e domingo não são "cheios", são FECHADOS — a
 * diferença importa na tela, porque vermelho num sábado diz "tentei e não
 * consegui" quando a verdade é que ninguém trabalha ali.
 */

/** O começo de cada slot de uma hora. Oito por dia útil. */
export const SLOTS = [
  "08:30",
  "09:30",
  "10:30",
  "12:30",
  "13:30",
  "14:30",
  "15:30",
  "16:30",
] as const;

/** Duração de um slot, em minutos. */
export const DURACAO_SLOT = 60;

/**
 * Com quantos slots livres o dia já conta como APERTADO (amarelo).
 *
 * Dois, e não um: o amarelo existe para a lojista preferir outro dia ANTES de
 * descobrir que o único horário restante não serve para ela. Com um só, o
 * aviso chegaria tarde demais para ter serventia.
 */
export const LIMIAR_QUASE = 2;

/** Verde, amarelo, vermelho-suave, ou dia em que não se atende. */
export type EstadoDoDia = "livre" | "quase" | "cheio" | "fechado";

/**
 * O que ocupa a agenda: qualquer tarefa da vendedora, não só apresentação.
 *
 * Reunião, follow-up e visita técnica ocupam a pessoa do mesmo jeito. Contar
 * só apresentação ofereceria à lojista um horário em que a vendedora já está
 * em outro compromisso — e o conflito só apareceria no dia.
 */
export interface Compromisso {
  startTime: string | null;
  endTime: string | null;
}

export interface DiaDisponivel {
  /** "AAAA-MM-DD". */
  chave: string;
  /** Os começos de slot ainda livres, na ordem do dia. */
  livres: string[];
  /** Quantos slots o dia tem ao todo: 8 num dia útil, 0 no fim de semana. */
  total: number;
  estado: EstadoDoDia;
}

/** Segunda a sexta. `diaDaSemana` devolve 0=segunda … 6=domingo. */
export function ehDiaUtil(chave: string): boolean {
  return diaDaSemana(chave) <= 4;
}

/**
 * O intervalo `[início, fim)` que um compromisso ocupa, em minutos.
 *
 * Sem `endTime` o compromisso vale UMA HORA. É o palpite que erra para o lado
 * seguro: supor que uma tarefa sem fim não ocupa nada ofereceria aquele
 * horário à lojista, e supor um dia inteiro apagaria a agenda da vendedora
 * por causa de um campo que ela deixou em branco.
 *
 * `endTime` anterior ao início (digitação trocada) cai no mesmo palpite, em
 * vez de virar um intervalo negativo que não cruza com slot nenhum.
 */
function intervaloDe(c: Compromisso): { de: number; ate: number } | null {
  const de = minutosDoRelogio(c.startTime);
  // Sem horário é tarefa de "dia inteiro" na agenda: aparece na faixa "Sem
  // horário" do calendário e não disputa hora com ninguém.
  if (de === null) return null;
  const fim = minutosDoRelogio(c.endTime);
  return { de, ate: fim !== null && fim > de ? fim : de + DURACAO_SLOT };
}

/**
 * Os slots que sobraram, dados os compromissos daquele dia.
 *
 * Sobreposição é `inicioA < fimB && fimA > inicioB` — estritamente menor dos
 * dois lados, para que compromisso que TERMINA às 09:30 não ocupe o slot que
 * COMEÇA às 09:30. Com `<=` a agenda perderia um slot a cada reunião.
 */
export function slotsLivres(compromissos: Compromisso[]): string[] {
  const ocupados = compromissos
    .map(intervaloDe)
    .filter((i): i is { de: number; ate: number } => i !== null);

  return SLOTS.filter((slot) => {
    const de = minutosDoRelogio(slot)!;
    const ate = de + DURACAO_SLOT;
    return !ocupados.some((o) => o.de < ate && o.ate > de);
  });
}

/** O dia inteiro: quantos slots sobraram e de que cor ele sai na tela. */
export function disponibilidadeDoDia(
  chave: string,
  compromissos: Compromisso[],
): DiaDisponivel {
  if (!ehDiaUtil(chave)) {
    return { chave, livres: [], total: 0, estado: "fechado" };
  }
  const livres = slotsLivres(compromissos);
  const estado: EstadoDoDia =
    livres.length === 0 ? "cheio" : livres.length <= LIMIAR_QUASE ? "quase" : "livre";
  return { chave, livres, total: SLOTS.length, estado };
}

/**
 * O dia visto pela EQUIPE: uma lista de compromissos por vendedora.
 *
 * O slot está livre se ALGUMA delas está livre nele — união, não interseção.
 * É a regra que o dono escolheu para o link geral ("da equipe no link geral"),
 * e ela existe por um motivo de implementação: no link geral a dona do lead só
 * é sorteada no ENVIO (rodízio), então na hora em que a lojista escolhe o
 * horário ainda não há agenda de quem atender. Interseção pintaria quase tudo
 * de vermelho com seis vendedoras; união oferece o que a equipe consegue
 * cumprir. Quem garante a promessa é o envio, que passa a vez para a próxima
 * vendedora livre quando o rodízio cai numa ocupada.
 *
 * SEM VENDEDORA NENHUMA o dia sai LIVRE, não cheio. Isso só acontece quando
 * não há nenhuma vendedora de atacado ativa — problema interno, que não pode
 * virar um calendário todo vermelho na cara de quem quer se candidatar. A
 * candidatura entra sem dona e a Gestão distribui, como já acontece hoje.
 */
export function disponibilidadeDaEquipe(
  chave: string,
  porVendedora: Compromisso[][],
): DiaDisponivel {
  if (!ehDiaUtil(chave)) return { chave, livres: [], total: 0, estado: "fechado" };
  if (porVendedora.length === 0) return disponibilidadeDoDia(chave, []);

  const uniao = new Set<string>();
  for (const compromissos of porVendedora) {
    for (const slot of slotsLivres(compromissos)) uniao.add(slot);
  }
  // Reordenado pela grade, não pela ordem de inserção: a lista é lida como
  // horário do dia, e a sugestão pega o primeiro dela.
  const livres = SLOTS.filter((s) => uniao.has(s));
  const estado: EstadoDoDia =
    livres.length === 0 ? "cheio" : livres.length <= LIMIAR_QUASE ? "quase" : "livre";
  return { chave, livres, total: SLOTS.length, estado };
}

/**
 * O par (dia, horário) que o formulário já deixa escolhido ao abrir.
 *
 * É a regra que o dono pediu: "analisar se há atividades durante o dia e
 * sugerir um horário livre primeiramente, mas permitir que o usuário altere".
 * Sugerir é só isso — o campo continua editável, e nada aqui impede a lojista
 * de ir para outro dia.
 *
 * O PRIMEIRO livre da lista, que já vem em ordem de calendário: a lojista que
 * aceita a sugestão marca o quanto antes, que é o que a vendedora quer.
 */
export function primeiraSugestao(dias: DiaDisponivel[]): { chave: string; hora: string } | null {
  for (const d of dias) {
    if (d.livres.length > 0) return { chave: d.chave, hora: d.livres[0] };
  }
  return null;
}

/**
 * Este horário é um slot legítimo? Confere a FORMA, não a ocupação.
 *
 * Separado de propósito: a forma (dia útil, horário na grade) é verdade
 * estável e pode ser conferida sem ir ao banco; a ocupação muda a cada
 * segundo e exige a consulta. O envio usa as duas, nesta ordem, para não
 * consultar o banco por causa de um "03:40 de domingo".
 */
export function slotValido(chave: string, hora: string): boolean {
  return ehDiaUtil(chave) && (SLOTS as readonly string[]).includes(hora);
}
