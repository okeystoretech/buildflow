import type { WholesaleLeadStatus } from "@prisma/client";
import { cn } from "@/lib/utils";
import { STATUS_VIVOS, type PurchaseState } from "@/lib/wholesale-permissions";

/**
 * Chip de status de uma candidatura de atacado.
 *
 * Por que não o StatusBadge de src/components/shared/status-badge.tsx: aquele é
 * tipado em OrderStatus e lê o STATUS_STYLE do order-flow.ts. Candidatura a
 * revenda não é pedido: ela tem enum próprio, o WholesaleLeadStatus, e taxonomia
 * própria. Alargar o StatusBadge pra aceitar os dois enums faria o badge de
 * pedido depender de uma taxonomia que não é dele, e um as OrderStatus pra
 * enganar o tipo esconderia a divergência até o dia em que um dos dois enums
 * ganhasse um status novo. Aí o defeito apareceria como "o chip ficou sem cor", a
 * pista mais inútil possível. Então: chip próprio, pequeno, local a esta tela.
 *
 * Por que as cores não são as dos setores: a paleta deste projeto é lida por
 * setor. É o que o comentário do token servico no tailwind.config.ts registra, ao
 * explicar que um botão "motorista" no meio de Vendas "leria como engano", e é a
 * razão do servico existir como token próprio em vez de reusar o mesmo verde.
 * Chip de status comunica um estado, não um setor, então aqui as cores são
 * semânticas, como o globals.css já faz pro estado do pedido: .card-overdue em
 * vermelho cru, .card-warn em âmbar cru.
 *
 * Acessibilidade: o âmbar leva texto escuro, nunca branco. O globals.css
 * documenta a conta, branco sobre amber-300 (~#fcd34d) "não passa em nenhum
 * critério" de contraste, e por isso o .card-warn força #451a03 (amber-950) sobre
 * o amarelo. Aqui o par é amber-950 sobre amber-400: ~9:1, folgado até pra texto
 * de 12px.
 *
 * Pelo mesmo motivo o verde é emerald-700, não emerald-600: branco sobre
 * emerald-600 dá ~3,8:1, abaixo do 4,5:1 que o WCAG AA pede pra texto normal, e
 * sobre emerald-700 dá ~5,5:1. O chip é texto pequeno, então o piso que vale é o
 * de texto normal, não o de texto grande.
 *
 * chip e dot são dois trabalhos diferentes, como no TRANSPORT_STATUS_STYLE: o
 * chip precisa de contraste do texto contra o próprio fundo, e o ponto, junto da
 * fatia da barra empilhada do painel, precisa se separar do fundo da tela, sem
 * texto nenhum em cima. Por isso "Em análise" é bg-secondary no chip e
 * bg-slate-400 no ponto: um ponto de 8px em bg-secondary sobre o card
 * desapareceria, e a fatia dele na barra sumiria dentro da própria trilha, que
 * também é bg-secondary. Estado invisível num painel se lê como "nenhuma
 * candidatura nesse estado", que é a informação errada.
 */
export const LEAD_STATUS_META: Record<
  WholesaleLeadStatus,
  { label: string; chip: string; dot: string }
> = {
  /**
   * Amarelo desde 30/10/2026, a pedido do dono. Era bg-secondary, o cinza do
   * card, e numa coluna de status o estado mais comum ficava justamente o único
   * sem cor: "ainda não decidida" lia como "sem informação".
   *
   * Texto escuro sobre o amarelo, pela conta de contraste no topo deste arquivo:
   * yellow-950 sobre yellow-300 dá ~11:1, folgado pra 12px.
   *
   * Fica perto do Cuidado (amber-400), e isso é sabido: são dois amarelos
   * vizinhos na mesma coluna. Cuidado é raro e some do painel, então o par
   * convive. Mas se um dia confundir, é o Cuidado que muda pra laranja, não este,
   * porque "em análise" é o estado que se procura de relance.
   */
  EM_ANALISE: {
    label: "Em análise",
    chip: "bg-yellow-300 text-yellow-950",
    dot: "bg-yellow-400",
  },
  APROVADO: { label: "Aprovado", chip: "bg-emerald-700 text-white", dot: "bg-emerald-600" },
  REPROVADO: {
    label: "Reprovado",
    chip: "bg-destructive text-destructive-foreground",
    dot: "bg-destructive",
  },
  CUIDADO: { label: "Cuidado", chip: "bg-amber-400 text-amber-950", dot: "bg-amber-400" },
  /**
   * Legado, e por isso fora do LEAD_STATUS_ORDER: ninguém pode escolher este
   * status, e ele não é balde de contagem.
   *
   * A entrada fica aqui de propósito. O diário de auditoria tem linhas reais
   * APROVADO -> COMPROU de quando a compra era status, e sem este meta elas
   * cairiam no chip neutro exibindo o texto cru COMPROU. Renderizar o histórico é
   * o único uso que resta.
   */
  COMPROU: { label: "Comprou", chip: "bg-emerald-800 text-white", dot: "bg-emerald-700" },
};

/**
 * Os status vivos na ordem do fluxo, pro seletor do modal, pro filtro da lista e
 * pra barra empilhada do painel.
 *
 * Derivado do STATUS_VIVOS em vez de escrito à mão: era a quarta cópia da mesma
 * lista, e é a única que a tela mostra. Perder o COMPROU daqui é o que tira a
 * opção do filtro, porque o filtros-client.tsx itera esta lista, sem editar mais
 * nada.
 */
export const LEAD_STATUS_ORDER: WholesaleLeadStatus[] = [...STATUS_VIVOS];

/**
 * O eixo de compra, na ordem do funil: amarelo, verde, vermelho.
 *
 * As cores são as pedidas (30/10/2026) e revertem duas decisões anteriores,
 * registradas aqui porque cada uma tinha um motivo:
 *
 *  - A família era teal/sky/slate, só deste eixo, pra "Aprovado" e "Comprou" não
 *    lerem como a mesma informação dita duas vezes nas colunas vizinhas. Agora
 *    Comprou é o mesmo verde do Aprovado, e na prática as duas colunas concordam
 *    quase sempre, porque quem comprou está aprovada, então a repetição confirma
 *    em vez de confundir.
 *  - NAO_COMPROU era neutro, não vermelho, pra não pôr quem simplesmente não
 *    comprou no mesmo visual de quem foi recusada por risco. Em vermelho ele
 *    agora lê como resultado ruim, que é a leitura pedida: a coluna existe pra
 *    Gestão ver de longe onde a venda não aconteceu.
 *
 * Contrastes pela mesma régua do chip de status: yellow-950 sobre yellow-300
 * ~11:1, branco sobre emerald-700 ~5,5:1 e o destructive do tema, todos acima do
 * 4,5:1 do WCAG AA pra texto pequeno.
 */
export const PURCHASE_META: Record<
  PurchaseState,
  { label: string; chip: string; dot: string }
> = {
  CADENCIA: { label: "Cadência", chip: "bg-yellow-300 text-yellow-950", dot: "bg-yellow-400" },
  COMPROU: { label: "Comprou", chip: "bg-emerald-700 text-white", dot: "bg-emerald-600" },
  NAO_COMPROU: {
    label: "Não comprou",
    chip: "bg-destructive text-destructive-foreground",
    dot: "bg-destructive",
  },
};

/**
 * O status chega como string porque é assim que as consultas devolvem ele, no
 * LeadRow.status e no DuplicateAlert.status. Valor desconhecido não quebra a
 * tela: cai no chip neutro com o texto cru, que é mais honesto que um chip
 * colorido exibindo o rótulo errado.
 */
export function LeadStatusChip({
  status,
  className,
}: {
  status: string;
  className?: string;
}) {
  const meta = LEAD_STATUS_META[status as WholesaleLeadStatus];
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
        meta?.chip ?? "bg-secondary text-secondary-foreground",
        className,
      )}
    >
      {meta?.label ?? status}
    </span>
  );
}
