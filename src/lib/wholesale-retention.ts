/**
 * Retenção das candidaturas de atacado (LGPD Arts. 15 e 16).
 *
 * O Art. 16 diz que o dado pessoal é eliminado quando a finalidade se cumpre. A
 * finalidade aqui é "analisar a sua candidatura a revenda", e não existia caminho
 * de exclusão nenhum no sistema: nem automático, nem manual. Uma candidatura de
 * 2026 ficaria no banco em 2031, com foto da loja e CNPJ.
 *
 * Ancoragem no envio, não na decisão. 90 dias contados do createdAt, porque é
 * exatamente o que o rodapé da LP promete pra lojista: "guardados por até 90 dias
 * a contar do envio". As duas pontas leem RETENCAO_DIAS, e o
 * scripts/checks/wholesale-content.ts prende que continuem iguais. Uma página que
 * promete 90 e um job que apaga em 180 é a página mentindo, e é o tipo de
 * divergência que ninguém percebe porque as duas metades parecem certas lidas em
 * separado.
 *
 * A importada da planilha não expurga (decisão do dono, 12/11/2026).
 *
 * Os 90 dias são a promessa que o rodapé da LP faz pra quem preenche a LP:
 * "guardados por até 90 dias a contar do envio". A candidatura que a Gestão
 * carrega da planilha antiga não foi coletada por esse caminho e não tem essa
 * promessa. O prazo dela é outro assunto, fora deste arquivo.
 *
 * E a regra antiga tornava a importação inútil e destrutiva ao mesmo tempo:
 * planilha histórica é, por definição, de mais de 90 dias, então toda linha
 * carregada já nascia vencida e sumia na passada seguinte do expurgo, com as
 * fotos, sem aviso nenhum. A Gestão importava, via os dados na tela, e na volta
 * encontrava a tela como estava antes. Era isto o "os dados revertem para a
 * versão anterior" reportado em 12/11/2026.
 *
 * O que não mudou: a exclusão manual da Gestão continua alcançando qualquer
 * candidatura, importada inclusive, no apagarCandidatura de
 * actions/wholesale-leads.ts. O que saiu foi o automático, não o direito de
 * apagar. Se amanhã o prazo da planilha for decidido, ele entra aqui.
 *
 * shortcut: candidatura aprovada também é apagada no dia 90 contado do envio.
 * Aprovada no dia 85, o contato da lojista desaparece em 5 dias, porque a
 * aprovação não cria Customer (decisão da spec) e o contato vive só aqui. Upgrade
 * quando a aprovação for mexida: ela passa a gravar o que o negócio precisa
 * guardar, numa tabela com finalidade própria declarada, e aí este prazo não
 * precisa esticar. Caminho escolhido pelo dono em 16/10/2026, opção C: o prazo
 * fica, o conserto é na aprovação, e fica pra depois. Esticar os 90 dias seria o
 * conserto errado, porque guardaria todo mundo mais tempo pra resolver o caso de
 * quem foi aprovado.
 */
import { prisma } from "@/lib/prisma";
import { deleteUploadedFile } from "@/lib/image";

/** Dias que uma candidatura fica guardada, do envio. Decisão do dono, 16/10/2026. */
export const RETENCAO_DIAS = 90;

/**
 * A fronteira: candidatura criada antes deste instante está vencida.
 *
 * Pura e com agora injetado pro script poder conferir o cálculo sem esperar 90
 * dias. Estritamente anterior, com <, nunca <=: no instante exato do limite o
 * prazo prometido ainda está sendo cumprido, e arredondar pra dentro apagaria um
 * dia antes do que a página diz.
 */
export function limiteDeRetencao(agora: Date): Date {
  return new Date(agora.getTime() - RETENCAO_DIAS * 24 * 60 * 60 * 1000);
}

/**
 * O WHERE do expurgo, separado pro script poder afirmar ele sem subir banco.
 *
 * As duas cláusulas são a regra inteira, e cada uma tem um dono diferente:
 * createdAt é o prazo da LGPD, importKey: null é o recorte de quem o prazo
 * alcança. Deixar elas inline dentro do findMany foi o que permitiu a segunda
 * faltar por um mês sem nada reclamar.
 *
 * O importKey é nulo exatamente na candidatura que veio do formulário público e
 * preenchido na que veio da planilha, ver chaveDeImportacao. Não tem um terceiro
 * caso.
 */
export function filtroDoExpurgo(agora: Date): {
  createdAt: { lt: Date };
  importKey: null;
} {
  return { createdAt: { lt: limiteDeRetencao(agora) }, importKey: null };
}

/**
 * Apaga uma candidatura: as duas fotos e depois a linha, com o diário junto.
 *
 * A ordem importa, e é a razão disto ser uma função só em vez de estar copiado
 * nos dois chamadores. O arquivo sai antes da linha: apagar a linha primeiro
 * perde o caminho do arquivo, e o arquivo fica órfão no volume pra sempre, um
 * vazamento de dado pessoal que consulta nenhuma mostra. O expurgo diário e a
 * exclusão manual da Gestão precisam obedecer a mesma ordem, e uma regra de LGPD
 * escrita duas vezes é uma regra que diverge na primeira correção.
 *
 * O deleteUploadedFile já se recusa a sair da raiz de uploads e já ignora arquivo
 * ausente, então chamar duas vezes não quebra.
 *
 * Devolve quantos arquivos saíram. Lança se o banco recusar, e quem chama decide
 * se isso derruba a operação, no caso da exclusão manual, ou se conta a falha e
 * segue, no caso do expurgo em lote.
 */
export async function apagarCandidatura(lead: {
  id: string;
  instagramImagePath: string | null;
  storeImagePath: string | null;
}): Promise<number> {
  let arquivos = 0;
  for (const caminho of [lead.instagramImagePath, lead.storeImagePath]) {
    if (!caminho) continue;
    await deleteUploadedFile(caminho);
    arquivos++;
  }
  // O diário de decisões aponta pra candidatura, então sai junto, no mesmo
  // movimento, senão sobra um evento órfão falando de um lead que não existe.
  await prisma.$transaction([
    prisma.wholesaleLeadEvent.deleteMany({ where: { leadId: lead.id } }),
    prisma.wholesaleLead.delete({ where: { id: lead.id } }),
  ]);
  return arquivos;
}

export interface ResultadoDoExpurgo {
  apagados: number;
  arquivosApagados: number;
}

/**
 * Apaga as candidaturas vencidas e as duas fotos de cada uma, pelo
 * apagarCandidatura, a mesma rotina que a exclusão manual da Gestão usa.
 *
 * Vencida aqui é o que o filtroDoExpurgo diz: velha o bastante e vinda do
 * formulário público. A importada da planilha fica, ver o topo do arquivo.
 *
 * Uma transação por candidatura, não uma pra todas: o expurgo é higiene, e um
 * registro problemático não deve impedir os outros 300 de serem apagados. O catch
 * conta a falha em vez de derrubar a rotina.
 */
export async function expurgarCandidaturasVencidas(
  agora: Date = new Date(),
): Promise<ResultadoDoExpurgo> {
  const vencidas = await prisma.wholesaleLead.findMany({
    where: filtroDoExpurgo(agora),
    select: { id: true, instagramImagePath: true, storeImagePath: true },
  });

  let apagados = 0;
  let arquivosApagados = 0;

  for (const lead of vencidas) {
    try {
      arquivosApagados += await apagarCandidatura(lead);
      apagados++;
    } catch {
      // Conta como não apagado e segue. A próxima execução tenta de novo, porque
      // o WHERE continua casando enquanto a linha existir.
    }
  }

  return { apagados, arquivosApagados };
}
