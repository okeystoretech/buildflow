import { FUSO_NEGOCIO } from "@/lib/rank-window";
import { formatPhone, isValidPhone, normalizePhone } from "@/lib/phone";
import { WHOLESALE_CONTENT } from "@/lib/wholesale-content";

/**
 * Textos da apresentação agendada pela lojista na LP de atacado.
 *
 * Função PURA (sem Prisma, sem rede) pelo mesmo motivo de
 * `notifications/messages.ts`: é texto que chega a uma pessoa e precisa de um
 * script que o confira sem subir banco. A Server Action monta a tarefa e a
 * notificação a partir daqui.
 *
 * TODA data é lida no fuso do NEGÓCIO. `presentationAt` é um instante, e
 * formatá-lo com o relógio do processo (UTC no container) mostraria à
 * vendedora um horário três horas antes do que a lojista escolheu — o mesmo
 * erro que a própria coluna existe para não cometer.
 */

/** "20/11/2026" no fuso do negócio. */
export function dataDaApresentacao(quando: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: FUSO_NEGOCIO,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(quando);
}

/** "14:00" no fuso do negócio — o formato que `DailyTask.startTime` guarda. */
export function horaDaApresentacao(quando: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: FUSO_NEGOCIO,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(quando);
}

export interface RotuloDeAgendamento {
  /** O texto da célula. Nunca vazio. */
  texto: string;
  /** Se a marca de confirmada vai ao lado do texto. */
  confirmada: boolean;
}

/**
 * O que a coluna "Agendou" da fila de candidaturas mostra, em QUATRO casos.
 *
 * Existe como função pura, e não como ternário na célula, porque os quatro
 * casos se parecem e três deles vêm de dados ANTIGOS que ninguém tem na frente
 * ao ler o código:
 *
 *   data           -> o compromisso existe. Mostra quando, e a marca de
 *                     confirmada quando a cliente confirmou.
 *   sem data, true -> respondeu "sim" e não escolheu horário. Não acontece pelo
 *                     formulário público (a validação exige o par), mas "Sim"
 *                     sozinho aqui afirmaria um compromisso que não existe.
 *   sem data, false-> disse que não tem disponibilidade. "Não" é a resposta
 *                     dela, e é informação.
 *   sem data, null -> NINGUÉM PERGUNTOU: candidatura importada de planilha ou
 *                     anterior a 12/11/2026, quando a pergunta nasceu. Tem de
 *                     ser travessão, nunca "Não" — seria a tela afirmando à
 *                     analista uma recusa que a lojista nunca deu, que é o
 *                     mesmo motivo de `wantsPresentation` ser anulável.
 *
 * A DATA VEM PRIMEIRO de propósito: havendo data, ela é o fato, mesmo que a
 * resposta gravada ao lado esteja incoerente.
 */
export function rotuloDeAgendamento(lead: {
  /** Já formatado no fuso do negócio pela página. */
  presentationLabel: string | null;
  presentationConfirmed: boolean | null;
  wantsPresentation: boolean | null;
}): RotuloDeAgendamento {
  if (lead.presentationLabel) {
    return {
      texto: lead.presentationLabel,
      // `=== true` e não truthy: nulo é "ninguém perguntou ainda".
      confirmada: lead.presentationConfirmed === true,
    };
  }
  if (lead.wantsPresentation === true) return { texto: "Sem data", confirmada: false };
  if (lead.wantsPresentation === false) return { texto: "Não", confirmada: false };
  return { texto: "—", confirmada: false };
}

export interface TextosApresentacao {
  /** Título do card no quadro de Tarefas. */
  titulo: string;
  /** "HH:MM" para `DailyTask.startTime`. */
  horario: string;
  /** Etiqueta do card. */
  categoria: string;
  /** Corpo do card: o que a vendedora precisa para ligar. */
  notas: string;
  /** Texto do sininho (`Notification.message`). */
  notificacao: string;
  /** Corpo do push, que chega com o app fechado. */
  push: string;
}

/**
 * O título NÃO carrega a data. O card já sabe em que dia está.
 *
 * Carregou até 02/12/2026, como remendo: `DailyTask` não tinha coluna de data,
 * o quadro era um kanban do dia corrente, e uma apresentação marcada para
 * daqui a duas semanas aparecia HOJE mostrando só "14:00". Escrever a data no
 * título era o único jeito de o card não mentir.
 *
 * `DailyTask.scheduledOn` acabou com isso: no calendário a célula é o dia, e
 * na visão de quadro o card imprime a própria data. Repetir a data no título
 * só roubava a largura do NOME, que é o que a vendedora procura na célula.
 *
 * Na notificação e no push a data continua escrita: os dois são lidos longe da
 * tela, sem card nem célula ao lado.
 */
export function textosDaApresentacao(args: {
  contactName: string;
  brand: "OKEY" | "LOV_CLUB";
  phone: string;
  quando: Date;
}): TextosApresentacao {
  const dia = dataDaApresentacao(args.quando);
  const hora = horaDaApresentacao(args.quando);
  const marca = WHOLESALE_CONTENT[args.brand].brandName;
  const nome = args.contactName.trim();

  return {
    titulo: `Apresentação — ${nome}`,
    horario: hora,
    categoria: "Atacado",
    notas:
      `Disponibilidade informada pela lojista na candidatura ${marca}.\n` +
      `WhatsApp: ${formatPhone(args.phone)}`,
    // O SININHO NÃO DIZ O NOME DA LOJISTA, de propósito, e o push diz.
    //
    // A diferença é o TEMPO DE VIDA. O push sai no instante do agendamento,
    // para a dona de então, que é da ferramenta de atacado por definição.
    // `Notification` fica: o sino mostra as 30 últimas, e a vendedora pode sair
    // da ferramenta depois — trocada para Varejo, ou para outro setor. A rota
    // `/api/notifications` confere só a sessão e não tem como saber quais
    // mensagens são de atacado para esconder apenas essas, então o nome
    // gravado aqui sobrevive à guarda do card e reabre o vazamento ao lado
    // dele. Dia e hora bastam para ela abrir a agenda e ver o resto.
    //
    // shortcut: as linhas de `Notification` JÁ gravadas continuam com o nome,
    // até saírem das 30 últimas de cada vendedora. Quando alguém sair da
    // ferramenta de atacado com apresentações recentes, apagar as notificações
    // de apresentação dela em `updateUser`.
    notificacao: `Nova apresentação de atacado em ${dia} às ${hora}.`,
    push: `${nome} — ${dia} às ${hora}`,
  };
}

/**
 * O QUE O CARD CONTA, E PARA QUEM.
 *
 * `textosDaApresentacao` escreve o nome da lojista no título e o WhatsApp dela
 * nas notas, porque é isso que a vendedora precisa ler para atender. Mas título
 * e notas viajam para a tela SEM passar pelo bloco de contato, que já tem
 * guarda: a decisão 17 tira o FINANCEIRO da ferramenta de atacado e o bloco
 * some para ele — e o telefone continuava legível um clique adiante, na caixa
 * de notas da ficha. A guarda do contato mudava o vazamento de lugar em vez de
 * fechá-lo. Esta função é a mesma guarda, aplicada aos dois campos que sobraram.
 *
 * Pura e com checagem de propósito: a regra anterior vivia solta dentro do
 * `map` da página, que é Server Component e nenhuma checagem alcança.
 */
export function cardFoiCensurado(
  deCandidatura: boolean,
  daFerramentaDeAtacado: boolean,
): boolean {
  return deCandidatura && !daFerramentaDeAtacado;
}

/**
 * APAGAR A HORA DE UMA APRESENTAÇÃO NÃO É REMARCAR, e por isso é recusado.
 *
 * O campo Início fica editável no card censurado de propósito: o aviso promete
 * que "o dia, a hora e a categoria continuam seus", e trocar 14:30 por 09:30 é
 * remarcar — o compromisso continua existindo numa hora. Apagar é outra coisa.
 *
 * O índice único parcial que impede duas apresentações da mesma vendedora no
 * mesmo horário é `(userId, scheduledOn, startTime) WHERE leadId IS NOT NULL`,
 * e no Postgres nulos são DISTINTOS num índice único: com a hora nula a linha
 * sai de baixo da própria proteção. Junto disso, `intervaloDe` passa a tratar o
 * card como tarefa de dia inteiro, então o formulário público volta a oferecer
 * aquela hora — enquanto `WholesaleLead.presentationAt` continua dizendo 14:30.
 * O desfecho é duas lojistas marcadas com a mesma vendedora na mesma hora, e
 * ninguém avisado.
 *
 * `undefined` NÃO é apagamento: é a coluna que o cliente não mandou, e o veto
 * do card censurado depende exatamente dessa diferença. Só o `null` é recusado.
 */
export function apresentacaoPerdeuOHorario(
  deCandidatura: boolean,
  startTime: string | null | undefined,
): boolean {
  return deCandidatura && startTime === null;
}

/**
 * LER CENSURADO E NAO PODER ESCREVER SAO O MESMO FATO, e por isso é a mesma
 * função que decide os dois: `textoDoCardPara` aqui e `updateTask` no
 * servidor. Duas funções separadas divergiriam na primeira correção, e a
 * divergência tem nome — é o buraco abaixo.
 *
 * O buraco: o formulário da ficha é semeado com o que a TELA mostra. Censurado,
 * um clique em Salvar gravava o título neutro e a nota vazia POR CIMA do nome e
 * do WhatsApp da lojista — para todo mundo, inclusive para a Gestão e para a
 * próxima dona. Antes da censura o mesmo clique era ida e volta inofensiva: a
 * censura da leitura transformou um no-op em apagamento irreversível.
 *
 * O COMPROMISSO FICA. Quem tem a apresentação na agenda precisa saber que tem
 * algo marcado naquela hora, mesmo sem poder ver de quem é — apagar o card
 * inteiro criaria um buraco silencioso no dia dela. Sai quem é a lojista e como
 * falar com ela; fica que existe uma apresentação de atacado.
 */
export function textoDoCardPara(
  card: { title: string; notes: string | null },
  deCandidatura: boolean,
  daFerramentaDeAtacado: boolean,
): { title: string; notes: string | null } {
  if (!cardFoiCensurado(deCandidatura, daFerramentaDeAtacado)) {
    return { title: card.title, notes: card.notes };
  }
  return { title: "Apresentação de atacado", notes: null };
}

/**
 * O LINK QUE ABRE A CONVERSA COM A LOJISTA, com a mensagem já escrita.
 *
 * `wa.me` é o único caminho: não existe API aberta para mandar mensagem pelo
 * WhatsApp de alguém, e nem se quer — quem fala com a lojista é a vendedora.
 * O link abre o aplicativo no número dela com o texto pronto no campo; ela
 * revisa, anexa o vídeo e envia. O anexo é à mão porque `wa.me` só leva texto.
 *
 * O "55" É ACRESCENTADO AQUI, e esta é a parte que erra em silêncio: o banco
 * guarda o telefone sem código de país (`normalizePhone` tira o 55 de propósito,
 * ver o comentário lá), e `wa.me/8599605484` sem o 55 abre conversa com um
 * número de outro país ou não abre nenhuma. Não há erro na tela: a vendedora
 * só descobre quando a mensagem não chega.
 *
 * Telefone ilegível devolve `null`, e a ficha esconde o botão: link quebrado
 * que abre o WhatsApp em branco faz a vendedora achar que mandou.
 */
export function linkDoWhatsApp(telefone: string, mensagem: string): string | null {
  const digitos = normalizePhone(telefone);
  if (!isValidPhone(digitos)) return null;
  return `https://wa.me/55${digitos}?text=${encodeURIComponent(mensagem)}`;
}

/**
 * A mensagem que a vendedora manda para confirmar a apresentação.
 *
 * Escrita para ser ENVIADA COMO ESTÁ pela maioria das vezes, e editável
 * sempre: quem abre o WhatsApp vê o texto no campo, não enviado. Primeira
 * pessoa e nome da vendedora porque quem recebe é uma pessoa que se
 * candidatou, não um protocolo — e sem o nome a lojista não sabe quem fala.
 *
 * Sem emoji e sem formatação: `encodeURIComponent` leva tudo, mas o `*negrito*`
 * do WhatsApp aparece cru no campo antes de enviar, e emoji em link longo é a
 * primeira coisa que quebra em WebView de Android antigo.
 */
export function mensagemDoWhatsApp(args: {
  contactName: string;
  vendedora: string;
  brand: "OKEY" | "LOV_CLUB";
  quando: Date;
}): string {
  const nome = args.contactName.trim().split(/\s+/)[0];
  const marca = WHOLESALE_CONTENT[args.brand].brandName;
  return (
    `Oi, ${nome}! Aqui é a ${args.vendedora.trim()}, da ${marca}. ` +
    `Nossa apresentação está marcada para ${dataDaApresentacao(args.quando)} às ` +
    `${horaDaApresentacao(args.quando)}. Vou te mandar o vídeo com a nossa coleção. ` +
    `Qualquer coisa, é só me chamar por aqui.`
  );
}
