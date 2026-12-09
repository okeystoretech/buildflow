import { FUSO_NEGOCIO } from "@/lib/rank-window";
import { formatPhone, isValidPhone, normalizePhone } from "@/lib/phone";
import { WHOLESALE_CONTENT } from "@/lib/wholesale-content";

/**
 * Textos da apresentação agendada pela lojista na LP de atacado.
 *
 * Função pura, sem Prisma e sem rede, pelo mesmo motivo do
 * notifications/messages.ts: é texto que chega numa pessoa e precisa de um
 * script que confira ele sem subir banco. A Server Action monta a tarefa e a
 * notificação a partir daqui.
 *
 * Toda data é lida no fuso do negócio. presentationAt é um instante, e formatar
 * ele com o relógio do processo, que é UTC no container, mostraria pra vendedora
 * um horário três horas antes do que a lojista escolheu: o mesmo erro que a
 * coluna existe pra não cometer.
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

/** "14:00" no fuso do negócio, o formato que DailyTask.startTime guarda. */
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
 * O que a coluna "Agendou" da fila de candidaturas mostra, nos quatro casos.
 *
 * Existe como função pura, e não como ternário na célula, porque os quatro casos
 * se parecem e três deles vêm de dados antigos que ninguém tem na frente ao ler
 * o código:
 *
 *   data           -> o compromisso existe. Mostra quando, e a marca de
 *                     confirmada quando a cliente confirmou.
 *   sem data, true -> respondeu "sim" e não escolheu horário. Não acontece pelo
 *                     formulário público, porque a validação exige o par, mas
 *                     "Sim" sozinho aqui afirmaria compromisso que não existe.
 *   sem data, false-> disse que não tem disponibilidade. "Não" é a resposta
 *                     dela, e é informação.
 *   sem data, null -> ninguém perguntou: candidatura importada de planilha ou
 *                     anterior a 12/11/2026, quando a pergunta nasceu. Tem que
 *                     ser travessão, nunca "Não", que seria a tela afirmando
 *                     pra analista uma recusa que a lojista nunca deu. É o
 *                     mesmo motivo do wantsPresentation ser anulável.
 *
 * A data vem primeiro de propósito: havendo data, ela é o fato, mesmo que a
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
      // === true e não truthy: nulo é "ninguém perguntou ainda".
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
  /** Corpo do card: o que a vendedora precisa pra ligar. */
  notas: string;
  /** Texto do sininho, o Notification.message. */
  notificacao: string;
  /** Corpo do push, que chega com o app fechado. */
  push: string;
}

/**
 * O título não carrega a data. O card já sabe em que dia está.
 *
 * Carregou até 02/12/2026, como remendo: DailyTask não tinha coluna de data, o
 * quadro era um kanban do dia corrente, e uma apresentação marcada pra daqui a
 * duas semanas aparecia hoje mostrando só "14:00". Escrever a data no título era
 * o único jeito do card não mentir.
 *
 * O DailyTask.scheduledOn acabou com isso: no calendário a célula é o dia, e na
 * visão de quadro o card imprime a própria data. Repetir a data no título só
 * roubava a largura do nome, que é o que a vendedora procura na célula.
 *
 * Na notificação e no push a data continua escrita. Os dois são lidos longe da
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
    // O sininho não diz o nome da lojista, de propósito, e o push diz.
    //
    // A diferença é o tempo de vida. O push sai no instante do agendamento, pra
    // dona de então, que é da ferramenta de atacado por definição. Notification
    // fica: o sino mostra as 30 últimas, e a vendedora pode sair da ferramenta
    // depois, trocada pra Varejo ou pra outro setor. A rota /api/notifications
    // confere só a sessão e não tem como saber quais mensagens são de atacado
    // pra esconder apenas essas, então o nome gravado aqui sobrevive à guarda do
    // card e reabre o vazamento do lado dela. Dia e hora bastam pra ela abrir a
    // agenda e ver o resto.
    //
    // shortcut: as linhas de Notification já gravadas continuam com o nome, até
    // saírem das 30 últimas de cada vendedora. Quando alguém sair da ferramenta
    // de atacado com apresentações recentes, apagar as notificações de
    // apresentação dela em updateUser.
    notificacao: `Nova apresentação de atacado em ${dia} às ${hora}.`,
    push: `${nome} — ${dia} às ${hora}`,
  };
}

/**
 * O que o card conta, e pra quem.
 *
 * O textosDaApresentacao escreve o nome da lojista no título e o WhatsApp dela
 * nas notas, porque é isso que a vendedora precisa ler pra atender. Mas título e
 * notas viajam pra tela sem passar pelo bloco de contato, que já tem guarda: a
 * decisão 17 tira o Financeiro da ferramenta de atacado e o bloco some pra ele,
 * e o telefone continuava legível um clique adiante, na caixa de notas da ficha.
 * A guarda do contato mudava o vazamento de lugar em vez de fechar ele. Esta
 * função é a mesma guarda, aplicada aos dois campos que sobraram.
 *
 * Pura e com checagem de propósito: a regra anterior vivia solta dentro do map
 * da página, que é Server Component e checagem nenhuma alcança.
 */
export function cardFoiCensurado(
  deCandidatura: boolean,
  daFerramentaDeAtacado: boolean,
): boolean {
  return deCandidatura && !daFerramentaDeAtacado;
}

/**
 * Apagar a hora de uma apresentação não é remarcar, e por isso é recusado.
 *
 * O campo Início fica editável no card censurado de propósito: o aviso promete
 * que "o dia, a hora e a categoria continuam seus", e trocar 14:30 por 09:30 é
 * remarcar, o compromisso continua existindo numa hora. Apagar é outra coisa.
 *
 * O índice único parcial que impede duas apresentações da mesma vendedora no
 * mesmo horário é (userId, scheduledOn, startTime) WHERE leadId IS NOT NULL, e
 * no Postgres nulos são distintos num índice único: com a hora nula a linha sai
 * de baixo da própria proteção. Junto disso, o intervaloDe passa a tratar o card
 * como tarefa de dia inteiro, então o formulário público volta a oferecer aquela
 * hora, enquanto WholesaleLead.presentationAt continua dizendo 14:30. O desfecho
 * é duas lojistas marcadas com a mesma vendedora na mesma hora, e ninguém
 * avisado.
 *
 * undefined não é apagamento: é a coluna que o cliente não mandou, e o veto do
 * card censurado depende exatamente dessa diferença. Só o null é recusado.
 */
export function apresentacaoPerdeuOHorario(
  deCandidatura: boolean,
  startTime: string | null | undefined,
): boolean {
  return deCandidatura && startTime === null;
}

/**
 * Ler censurado e não poder escrever são o mesmo fato, e por isso é a mesma
 * função que decide os dois: textoDoCardPara aqui e updateTask no servidor. Duas
 * funções separadas divergiriam na primeira correção, e a divergência tem nome.
 * É o buraco abaixo.
 *
 * O buraco: o formulário da ficha é semeado com o que a tela mostra. Censurado,
 * um clique em Salvar gravava o título neutro e a nota vazia por cima do nome e
 * do WhatsApp da lojista, pra todo mundo, inclusive pra Gestão e pra próxima
 * dona. Antes da censura o mesmo clique era ida e volta inofensiva: a censura da
 * leitura transformou um no-op em apagamento irreversível.
 *
 * O compromisso fica. Quem tem a apresentação na agenda precisa saber que tem
 * algo marcado naquela hora, mesmo sem poder ver de quem é, porque apagar o card
 * inteiro criaria um buraco silencioso no dia dela. Sai quem é a lojista e como
 * falar com ela, e fica que existe uma apresentação de atacado.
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
 * O link que abre a conversa com a lojista, com a mensagem já escrita.
 *
 * wa.me é o único caminho: não existe API aberta pra mandar mensagem pelo
 * WhatsApp de alguém, e nem se quer, porque quem fala com a lojista é a
 * vendedora. O link abre o aplicativo no número dela com o texto pronto no
 * campo, e ela revisa, anexa o vídeo e envia. O anexo é à mão porque wa.me só
 * leva texto.
 *
 * O "55" é acrescentado aqui, e esta é a parte que erra em silêncio: o banco
 * guarda o telefone sem código de país, porque o normalizePhone tira o 55 de
 * propósito (ver o comentário lá), e wa.me/8599605484 sem o 55 abre conversa com
 * um número de outro país ou não abre nenhuma. Não dá erro na tela, e a
 * vendedora só descobre quando a mensagem não chega.
 *
 * Telefone ilegível devolve null e a ficha esconde o botão. Link quebrado que
 * abre o WhatsApp em branco faz a vendedora achar que mandou.
 */
export function linkDoWhatsApp(telefone: string, mensagem: string): string | null {
  const digitos = normalizePhone(telefone);
  if (!isValidPhone(digitos)) return null;
  return `https://wa.me/55${digitos}?text=${encodeURIComponent(mensagem)}`;
}

/**
 * A mensagem que a vendedora manda pra confirmar a apresentação.
 *
 * Escrita pra ser enviada como está na maioria das vezes, e editável sempre:
 * quem abre o WhatsApp vê o texto no campo, não enviado. Primeira pessoa e nome
 * da vendedora porque quem recebe é uma pessoa que se candidatou, não um
 * protocolo, e sem o nome a lojista não sabe quem fala.
 *
 * Sem emoji e sem formatação. O encodeURIComponent leva tudo, mas o *negrito* do
 * WhatsApp aparece cru no campo antes de enviar, e emoji em link longo é a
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
