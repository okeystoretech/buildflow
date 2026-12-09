import { WholesaleBrand } from "@prisma/client";
import { SELECT_BRANDS } from "@/lib/select-brand";

// Quem vê o quê na agenda. Mora aqui, e não dentro da page, por um motivo
// chato: page.tsx é Server Component e vem com Prisma, sessão e React
// pendurados, e o scripts/checks só sabe rodar função pura. Enquanto isso
// morou lá, a única prova de que a vendedora não bisbilhota a agenda da
// colega era eu abrir o navegador e tentar na unha. Virou checagem.

/** Marca da URL, ou null se não for uma das nossas. */
// Lista branca porque isso vem do cliente e termina num where do Prisma.
// Um `as WholesaleBrand` aqui seria eu mentindo pro TypeScript e deixando
// "DROP TABLE" descer achando que é nome de marca.
export const marcaDaQuery = (m: string | undefined): WholesaleBrand | null =>
  SELECT_BRANDS.includes(m as WholesaleBrand) ? (m as WholesaleBrand) : null;

/**
 * Monta o where da agenda: de quem são as tarefas e de qual marca.
 *
 * O ?vendedora= da URL só vale pra Gestão. Esconder o seletor na tela não é
 * segurança, é decoração. Quem recusa é aqui. Sem esta linha, bastava a
 * vendedora digitar o id da colega na barra de endereço.
 *
 * Marca vira filtro na relação (lead: { brand }), que em relação anulável só
 * casa quem tem candidatura. Ou seja: escolher marca some com a tarefa
 * escrita à mão, que é justamente o combinado, e sai de graça. Nada de OR.
 */
export function escopoDaAgenda(args: {
  isGestao: boolean;
  /** Dono da sessão. */
  userId: string;
  /** O ?vendedora= cru, do jeito que veio. */
  vendedoraDaQuery: string;
  marca: WholesaleBrand | null;
}) {
  const { isGestao, userId, vendedoraDaQuery, marca } = args;
  // Um lugar só decide o dono. Antes eram dois ifs de isGestao que se
  // cobriam: sabotei um, a checagem passou verde. Trava que só funciona
  // em dupla é trava que ninguém vê quebrar.
  const dono = isGestao ? vendedoraDaQuery || null : userId;
  return {
    ...(dono ? { userId: dono } : {}),
    ...(marca ? { lead: { brand: marca } } : {}),
  };
}
