// Checagem dos textos da apresentação agendada na LP de atacado.
// Rodar com: npx tsx scripts/checks/wholesale-presentation.ts
//
// O que está em jogo: estes textos viram o CARD da tarefa e o PUSH que chega no
// celular da vendedora. Ela não confere o banco — ela lê o card e vai. Hora
// formatada no fuso errado manda a vendedora três horas fora do compromisso, e
// esse é exatamente o erro que a coluna `presentationAt` existe para evitar.
import {
  textosDaApresentacao,
  dataDaApresentacao,
  horaDaApresentacao,
  rotuloDeAgendamento,
  textoDoCardPara,
  cardFoiCensurado,
  apresentacaoPerdeuOHorario,
} from "../../src/lib/wholesale-presentation";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

// 17:30Z = 14:30 em Brasília (UTC-3). É o instante que `validarApresentacao`
// produz a partir de "14:30" digitado pela lojista.
const QUANDO = new Date("2027-03-10T17:30:00.000Z");

check("data no fuso do negócio", dataDaApresentacao(QUANDO), "10/03/2027");
check("hora no fuso do negócio", horaDaApresentacao(QUANDO), "14:30");

// A VIRADA DO DIA é o caso que separa os dois fusos. 02:00Z do dia 11 é
// 23:00 do dia 10 em Brasília: formatado em UTC, o card diria o dia errado.
const VIRADA = new Date("2027-03-11T02:00:00.000Z");
check("virada do dia: data de Brasília", dataDaApresentacao(VIRADA), "10/03/2027");
check("virada do dia: hora de Brasília", horaDaApresentacao(VIRADA), "23:00");

const t = textosDaApresentacao({
  contactName: "  Ana Souza  ",
  brand: "OKEY",
  phone: "85988887777",
  quando: QUANDO,
});

// A DATA NÃO PODE ESTAR NO TÍTULO. Quem guarda o dia é `DailyTask.scheduledOn`,
// e quem o mostra é a célula do calendário (ou a linha de data do card no
// quadro). Repetida aqui, ela empurra o NOME para fora da célula.
check("título não repete a data", t.titulo.includes("10/03/2027"), false);
check("título não repete a hora", t.titulo.includes("14:30"), false);
check("título traz o nome, sem os espaços da digitação", t.titulo.includes("— Ana Souza"), true);
check("título não guarda espaço em branco da borda", t.titulo, t.titulo.trim());

check("startTime no formato HH:MM que a coluna guarda", t.horario, "14:30");
check("horário casa com o formatador", t.horario, horaDaApresentacao(QUANDO));

check("telefone formatado para ligar", t.notas.includes("(85) 98888-7777"), true);
check("notas dizem de qual marca veio", t.notas.includes("OKEY"), true);

const lov = textosDaApresentacao({ ...{ contactName: "Bia", phone: "85988887777", quando: QUANDO }, brand: "LOV_CLUB" });
check("Lov Club pelo nome de exibição, não pelo enum", lov.notas.includes("Lov Club"), true);
check("nenhum texto vaza o enum cru", lov.notas.includes("LOV_CLUB"), false);

// O push é lido fora de contexto — na tela de bloqueio, sem o card ao lado —,
// então ele diz QUEM e QUANDO. Chega no instante do agendamento, para a dona
// de então, que é da ferramenta de atacado por definição.
check("push diz quem", t.push.includes("Ana Souza"), true);
check("push diz o dia", t.push.includes("10/03/2027"), true);
check("push diz a hora", t.push.includes("14:30"), true);

// O SININHO NÃO DIZ QUEM, e esta é a diferença que custou caro.
//
// `Notification` FICA: o sino mostra as 30 últimas, e a vendedora pode sair da
// ferramenta de atacado depois (trocada para Varejo, ou para outro setor). A
// rota /api/notifications confere apenas a sessão — não tem como saber quais
// mensagens são de atacado para esconder só essas. Com o nome gravado, o perfil
// de quem a agenda acabou de proteger lia o nome da lojista no sino, um clique
// ao lado do card onde ele tinha sido tirado.
//
// O dia e a hora ficam: eles dizem o que ela precisa saber para abrir a
// agenda, e não identificam a lojista.
check("sininho NÃO diz quem", t.notificacao.includes("Ana Souza"), false);
check("sininho diz o dia", t.notificacao.includes("10/03/2027"), true);
check("sininho diz a hora", t.notificacao.includes("14:30"), true);
check("sininho diz que é de atacado, para ela saber onde olhar", t.notificacao.includes("atacado"), true);

// --- a coluna "Agendou" da fila -------------------------------------------
// O caso que importa: NULO NAO E "NAO". Candidatura importada de planilha e
// toda candidatura anterior a 12/11/2026 tem nulo nas tres colunas, e escrever
// "Nao" ali seria a tela afirmando a analista uma recusa que a lojista nunca
// deu. E o mesmo motivo de `wantsPresentation` ser anulavel no schema.
check(
  "ninguem perguntou vira travessao, nunca Nao",
  rotuloDeAgendamento({
    presentationLabel: null,
    presentationConfirmed: null,
    wantsPresentation: null,
  }),
  { texto: "—", confirmada: false },
);
check(
  "quem recusou mostra Nao",
  rotuloDeAgendamento({
    presentationLabel: null,
    presentationConfirmed: null,
    wantsPresentation: false,
  }),
  { texto: "Não", confirmada: false },
);
// "Sim" sem data nao pode virar "Sim": afirmaria um compromisso sem hora.
check(
  "disse sim e nao marcou hora nao afirma compromisso",
  rotuloDeAgendamento({
    presentationLabel: null,
    presentationConfirmed: null,
    wantsPresentation: true,
  }),
  { texto: "Sem data", confirmada: false },
);
// Havendo data, ela e o fato — e a marca so aparece com `true`.
check(
  "agendada e ainda nao confirmada mostra a data sem marca",
  rotuloDeAgendamento({
    presentationLabel: "15/12/2026 às 14:00",
    presentationConfirmed: null,
    wantsPresentation: true,
  }),
  { texto: "15/12/2026 às 14:00", confirmada: false },
);
check(
  "confirmada mostra a data com marca",
  rotuloDeAgendamento({
    presentationLabel: "15/12/2026 às 14:00",
    presentationConfirmed: true,
    wantsPresentation: true,
  }),
  { texto: "15/12/2026 às 14:00", confirmada: true },
);
check(
  "a cliente disse que nao vem: a data fica, a marca nao",
  rotuloDeAgendamento({
    presentationLabel: "15/12/2026 às 14:00",
    presentationConfirmed: false,
    wantsPresentation: true,
  }),
  { texto: "15/12/2026 às 14:00", confirmada: false },
);
// A data vence a resposta incoerente ao lado: ha compromisso marcado.
check(
  "data com resposta incoerente ao lado ainda mostra a data",
  rotuloDeAgendamento({
    presentationLabel: "15/12/2026 às 14:00",
    presentationConfirmed: null,
    wantsPresentation: false,
  }),
  { texto: "15/12/2026 às 14:00", confirmada: false },
);

// --- o que o card CONTA, e para quem -------------------------------------
// O bloco de contato da ficha ja some para quem nao e da ferramenta de atacado
// (decisao 17 tira o FINANCEIRO). Mas o TITULO e as NOTAS do card carregam os
// MESMOS dois dados — o nome da lojista e o WhatsApp dela, escritos por
// `textosDaApresentacao` — e chegavam sem nenhuma guarda. Sem esta regra o
// perfil excluido da ferramenta via o telefone da lojista um clique adiante,
// na caixa de notas da ficha: a guarda do contato mudava o vazamento de lugar
// em vez de fecha-lo.
const CARD = {
  title: "Apresentação — Ana Souza",
  notes: "Disponibilidade informada pela lojista na candidatura OKEY.\nWhatsApp: (85) 99605-4848",
};
check(
  "da ferramenta de atacado: le o card inteiro",
  textoDoCardPara(CARD, true, true),
  CARD,
);
check(
  "card que NAO e de candidatura: nunca mexido",
  textoDoCardPara(CARD, false, false),
  CARD,
);
// O compromisso continua visivel na agenda: ela tem uma apresentacao naquela
// hora e precisa saber. O que sai e quem e a lojista e como falar com ela.
check(
  "fora da ferramenta: sobra o compromisso, sai a lojista",
  textoDoCardPara(CARD, true, false),
  { title: "Apresentação de atacado", notes: null },
);
// Nota vazia nao vira a string neutra por acidente: ausente continua ausente.
check(
  "fora da ferramenta e sem notas: notas seguem nulas",
  textoDoCardPara({ title: "Apresentação — Ana", notes: null }, true, false),
  { title: "Apresentação de atacado", notes: null },
);

// --- quem leu censurado nao pode ESCREVER ---------------------------------
// A censura da leitura virou um buraco de PERDA DE DADO: o formulario da ficha
// e semeado com o que a tela mostra, entao, censurado, um clique em Salvar
// gravava o titulo neutro e a nota vazia POR CIMA do nome e do WhatsApp da
// lojista — para todo mundo, inclusive para a Gestao e para a proxima dona.
// Antes da censura o mesmo clique era ida e volta inofensiva. A mesma regra
// decide as duas coisas, de proposito: ler censurado e nao poder escrever sao
// o mesmo fato, e duas funcoes separadas divergiriam na primeira correcao.
check("da ferramenta: escreve", cardFoiCensurado(true, true), false);
check("card que nao e de candidatura: escreve", cardFoiCensurado(false, false), false);
check("fora da ferramenta, card de candidatura: NAO escreve", cardFoiCensurado(true, false), true);
// A censura e o veto andam juntos: se um dia divergirem, e aqui que aparece.
for (const [deCandidatura, daFerramenta] of [
  [true, true],
  [true, false],
  [false, true],
  [false, false],
] as const) {
  const t = textoDoCardPara({ title: "T", notes: "N" }, deCandidatura, daFerramenta);
  check(
    `censura e veto concordam (${deCandidatura}, ${daFerramenta})`,
    t.notes === null && t.title !== "T",
    cardFoiCensurado(deCandidatura, daFerramenta),
  );
}

// --- apagar a HORA de uma apresentacao nao e remarcar ---------------------
// O campo Inicio fica EDITAVEL no card censurado de proposito — o aviso promete
// que "o dia, a hora e a categoria continuam seus". Trocar a hora e remarcar e
// esta certo. APAGAR e outra coisa: o indice unico parcial que impede duas
// apresentacoes da mesma vendedora no mesmo horario e
// (userId, scheduledOn, startTime) WHERE leadId IS NOT NULL, e no Postgres
// nulos sao DISTINTOS num indice unico — com a hora nula a linha sai de baixo
// da protecao. Pior: `intervaloDe` passa a tratar o card como "dia inteiro", o
// formulario publico volta a oferecer aquela hora, e `WholesaleLead.presentationAt`
// continua dizendo 14:30. Duas lojistas no mesmo horario, sem nenhum aviso.
//
// `undefined` NAO e perda: e a coluna que o cliente nao mandou, e o veto do
// card censurado depende exatamente disso. So o `null` — a pessoa apagou — e
// recusado.
check("apagou a hora de uma apresentacao: recusa", apresentacaoPerdeuOHorario(true, null), true);
check("trocou a hora de uma apresentacao: passa", apresentacaoPerdeuOHorario(true, "09:30"), false);
check("coluna nao enviada nao e apagamento", apresentacaoPerdeuOHorario(true, undefined), false);
// Tarefa manual sem hora e legitima e sempre foi: e a tarefa de "dia inteiro".
check("tarefa manual pode ficar sem hora", apresentacaoPerdeuOHorario(false, null), false);
check("tarefa manual com hora, idem", apresentacaoPerdeuOHorario(false, "09:30"), false);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("wholesale-presentation: todas as checagens passaram.");
