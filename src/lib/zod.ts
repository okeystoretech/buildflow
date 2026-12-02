import { z } from "zod";

/**
 * O zod, em português. Todo schema do projeto importa daqui, e não de "zod".
 *
 * POR QUE UM MÓDULO, E NÃO UMA LINHA NO LAYOUT. `z.config` mexe num global do
 * zod, então ele precisa ter rodado ANTES do primeiro parse. Pôr a chamada no
 * `layout.tsx` parece suficiente e não é: uma Server Action chega por POST sem
 * renderizar o layout, e o `instrumentation.ts` cobre a subida do servidor, não
 * o grafo de módulos de cada bundle. Importando daqui, a configuração roda no
 * momento em que o módulo do schema é carregado — antes de o schema sequer ser
 * construído, e em qualquer runtime que o carregue.
 *
 * O QUE ISTO MUDA NA TELA: as mensagens que nenhum schema nomeou. Elas saíam em
 * inglês — "Invalid input: expected int, received number" na quantidade do
 * pedido — porque o padrão do zod é inglês. Agora saem em pt-BR.
 *
 * O QUE ISTO NÃO MUDA, e é de propósito: a mensagem escrita no schema continua
 * ganhando, e o `EM_PORTUGUES` do Relatório Semanal também — a ordem é schema,
 * depois mapa do parse, depois locale. O locale é o último recurso, não um
 * substituto dos dois. É por isso que "Preencha este campo." continua sendo o
 * que a gestora lê no campo vazio, em vez do texto mais longo do locale.
 *
 * Nada mais deve ser acrescentado aqui: este módulo é o zod, em português, e
 * só.
 */
z.config(z.locales.ptBR());

export { z };
