import { WholesaleBrand } from "@prisma/client";
import { SELECT_BRANDS } from "@/lib/select-brand";

// O RECORTE DOS AGENDAMENTOS, fora da página para poder ser checado.
//
// As duas funções aqui decidem QUAIS TAREFAS a pessoa vê. Elas moravam dentro
// de `vendas/tarefas/page.tsx`, onde nenhuma checagem alcança: um Server
// Component arrasta Prisma, sessão e React atrás de si, e `scripts/checks` só
// roda função pura. Enquanto estavam lá, a única prova de que uma vendedora
// não enxerga a agenda da colega era alguém abrir o navegador e tentar.

/**
 * A marca vinda da URL, ou `null` quando não é uma das marcas conhecidas.
 *
 * LISTA BRANCA e não `as WholesaleBrand`: o valor vem do cliente e vai parar
 * num `where` do Prisma. Texto fora da lista precisa virar "sem filtro", e não
 * descer até o banco para explodir num erro dentro de uma agenda.
 */
export const marcaDaQuery = (m: string | undefined): WholesaleBrand | null =>
  SELECT_BRANDS.includes(m as WholesaleBrand) ? (m as WholesaleBrand) : null;

/**
 * O `where` base da agenda: de quem são as tarefas, e de qual marca.
 *
 * A VENDEDORA DA QUERY SÓ VALE PARA A GESTÃO, e é conferido aqui e não só
 * escondendo o seletor na tela: sem esta regra, uma vendedora mandando
 * `?vendedora=<id da colega>` na mão trocaria o próprio escopo pelo dela.
 *
 * A MARCA entra como filtro na RELAÇÃO: `lead: { brand }` só casa linha que
 * TEM candidatura, então escolher uma marca esconde a tarefa escrita à mão —
 * que é o combinado. Sai de graça da semântica do Prisma para relação
 * anulável, sem um segundo `OR`.
 */
export function escopoDaAgenda(args: {
  isGestao: boolean;
  /** O dono da sessão. */
  userId: string;
  /** O `?vendedora=` cru da URL. */
  vendedoraDaQuery: string;
  marca: WholesaleBrand | null;
}) {
  const { isGestao, userId, vendedoraDaQuery, marca } = args;
  // UM ÚNICO PONTO decide o dono, de propósito. A versão anterior conferia
  // `isGestao` duas vezes — uma aqui e outra no espalhamento —, e as duas se
  // cobriam: sabotar qualquer uma delas sozinha passava pela checagem. Uma
  // trava que só funciona em dupla é uma trava que ninguém sabe que quebrou.
  const dono = isGestao ? vendedoraDaQuery || null : userId;
  return {
    ...(dono ? { userId: dono } : {}),
    ...(marca ? { lead: { brand: marca } } : {}),
  };
}
