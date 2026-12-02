import { z } from "zod";

/**
 * Lista com teto que o teto REALMENTE limita.
 *
 * O PROBLEMA QUE ISTO RESOLVE. No zod 3 o `.max()` de um array roda DEPOIS de
 * validar cada elemento (CVE-2023-54404 / GHSA-mrhx-c7xc-m3w5): o limite é
 * conferido no fim da varredura, então ele não impede varredura nenhuma. Um
 * `.max(50)` recebendo 2,5 milhões de itens percorre os 2,5 milhões, monta um
 * objeto de erro para cada um, e só então responde "máximo de 50".
 *
 * Medido nesta versão instalada (zod 3.25.76), 2,5 milhões de `{}` contra um
 * `.max(50)` de objetos: 1.514 ms e +564 MB de heap. O app inteiro — pedidos,
 * financeiro, logística — roda em UM processo, e ele não tem 564 MB de folga.
 * É a mesma falha que o comentário da bomba de descompressão em `src/lib/image.ts`
 * descreve, pela porta das listas em vez da porta das fotos: quem derruba o
 * processo derruba os três setores junto.
 *
 * NÃO HÁ CORREÇÃO NA LINHA 3.x — a issue do v3 (colinhacks/zod#6653) segue
 * aberta, e o conserto saiu no zod 4.6.6, que é major quebrada. Então o teto
 * passa a ser aplicado ANTES de o zod olhar a lista.
 *
 * FATIA EM `teto + 1`, NUNCA EM `teto`. Cortar no teto exato faria a lista
 * grande demais ser aceita EM SILÊNCIO — o `.max()` não estouraria, e um envio
 * de 2 mil itens viraria um pedido com os 50 primeiros sem ninguém ser avisado.
 * Com um a mais, o `.max()` ainda estoura e a mensagem que chega à tela é a
 * mesma de antes desta mudança. O zod valida 51 elementos em vez de 2,5
 * milhões: 82 ms e +19 MB, medidos.
 *
 * O QUE ISTO NÃO RESOLVE: o Next ainda recebe o corpo e transforma o JSON em
 * objetos antes de chamar o zod. Um corpo no teto de 12 MB do
 * `serverActions.bodySizeLimit` vira ~157 MB de objetos só nesse passo, e isso
 * não dá para cortar daqui — aquele limite existe para as duas fotos do
 * atacado. O ganho é tirar a amplificação (pico de ~720 MB para ~180 MB), não
 * eliminar o custo.
 *
 * shortcut: trocar por `.max()` puro quando o projeto subir para zod >= 4.6.6,
 * onde o limite já é conferido antes dos elementos. Até lá, toda lista de
 * schema deste projeto passa por aqui — inclusive as novas.
 */
export function listaLimitada<T extends z.ZodTypeAny>(
  item: T,
  teto: number,
  opts: { msgMax?: string; min?: number; msgMin?: string } = {},
): z.ZodEffects<z.ZodArray<T>, T["_output"][], T["_input"][]> {
  let lista = z.array(item).max(teto, opts.msgMax);
  if (opts.min !== undefined) lista = lista.min(opts.min, opts.msgMin);
  const limitada = z.preprocess(
    (valor) =>
      Array.isArray(valor) && valor.length > teto ? valor.slice(0, teto + 1) : valor,
    lista,
  );
  // O TIPO DE ENTRADA, RECOLOCADO À MÃO. `z.preprocess` declara a entrada como
  // `unknown` — ele aceita qualquer coisa para poder transformá-la. Sem este
  // retorno anotado, `z.input<>` de todo schema com lista passava a ter o campo
  // como `unknown`, e `salvarSecao` (relatorio-semanal.ts) deixava de conferir
  // em tempo de compilação o `rows` que recebe. Conferido com uma sonda: a
  // atribuição de uma string a `rows` compilava.
  //
  // A anotação é VERDADEIRA, e é por isso que o cast é legítimo: o preprocess
  // daqui só FATIA lista grande demais. Ele não converte tipo nenhum, então o
  // que este schema aceita continua sendo exatamente o que o `z.array` aceita.
  return limitada as unknown as z.ZodEffects<z.ZodArray<T>, T["_output"][], T["_input"][]>;
}
