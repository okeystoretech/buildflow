// Checagem do calendario da agenda.
// Rodar com: npx tsx scripts/checks/agenda.ts
//
// O que esta em jogo e em que celula o card aparece. Erro aqui nao derruba tela
// nenhuma. So poe o compromisso da vendedora no dia errado, que e a unica coisa
// que um calendario realmente nao pode fazer.
import {
  APRESENTACAO,
  andamentoDoDia,
  etapaAnterior,
  proximaEtapa,
  STATUS_META,
  chaveDoDia,
  horaDoDia,
  diaDaSemana,
  faixaDeHoras,
  horaCurta,
  horaDoCard,
  instanteDoDia,
  recorteEmInstantes,
} from "../../src/lib/agenda";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

// --- a ida e volta chave <-> instante ---------------------------------------
// E o par que a tela inteira usa: a action grava instanteDoDia(chave) e a grade
// procura por chaveDoDia(instante). Se os dois discordarem, a tarefa e gravada
// num dia e desenhada em outro.
for (const chave of ["2026-01-01", "2026-02-28", "2026-12-02", "2027-03-10", "2026-10-18"]) {
  check(`ida e volta de ${chave}`, chaveDoDia(instanteDoDia(chave)), chave);
}

// A meia-noite do fuso do negocio e 03:00Z, e e isso que a coluna guarda.
// A hora do mesmo instante, par do chaveDoDia. Quem marca uma tarefa "agora"
// precisa das duas metades no mesmo relogio. Dia no fuso do negocio e hora no
// do navegador montam um par que nunca existiu: 22:30 de Brasilia virando dia
// 07 as 01:30, que cai na linha da 01h da vespera.
check("hora do instante, no fuso do negocio", horaDoDia(new Date("2026-12-08T01:30:00.000Z")), "22:30");
// A virada do dia e onde os dois fusos se separam: 02:00Z do dia 11 e 23:00 do
// dia 10 aqui, e dia e hora tem que contar a mesma historia.
check("virada do dia: a hora acompanha o dia", horaDoDia(new Date("2027-03-11T02:00:00.000Z")), "23:00");
check("virada do dia: e o dia e o de ca", chaveDoDia(new Date("2027-03-11T02:00:00.000Z")), "2027-03-10");
// Meia-noite exata nao pode virar "24:00", que e o que alguns ambientes fazem
// e o regex "HH:MM" do schema recusa.
check("meia-noite e 00:00, nunca 24:00", horaDoDia(new Date("2026-12-02T03:00:00.000Z")), "00:00");

check("meia-noite em Brasilia e 03:00Z", instanteDoDia("2026-12-02").toISOString(), "2026-12-02T03:00:00.000Z");

// --- a virada do dia, que e a razao deste modulo existir --------------------
// 01:00Z do dia 3 e 22:00 do dia 2 em Brasilia. Lido em UTC, do jeito que o
// Cronograma de Conteudo le o scheduledAt dele, o card ia pra celula de amanha.
check(
  "22:00 de Brasilia fica no dia 2, nao no 3",
  chaveDoDia(new Date("2026-12-03T01:00:00.000Z")),
  "2026-12-02",
);
// A borda do outro lado: 02:59Z do dia 2 ainda e 23:59 do dia 1.
check(
  "23:59 de Brasilia fica no dia 1, nao no 2",
  chaveDoDia(new Date("2026-12-02T02:59:00.000Z")),
  "2026-12-01",
);
// E 03:00Z ja virou.
check("03:00Z e o dia novo", chaveDoDia(new Date("2026-12-02T03:00:00.000Z")), "2026-12-02");

// --- o recorte do banco -----------------------------------------------------
// Aberto no fim: o lt e a meia-noite do dia seguinte ao ultimo da visao. Senao
// o ultimo dia da grade esvazia no dia em que alguem gravar uma hora ali.
const r = recorteEmInstantes("2026-12-01", "2026-12-31");
check("recorte comeca na meia-noite do primeiro dia", r.gte.toISOString(), "2026-12-01T03:00:00.000Z");
check("recorte termina DEPOIS do ultimo dia", r.lt.toISOString(), "2027-01-01T03:00:00.000Z");

// --- a hora do card ---------------------------------------------------------
check("hora de 14:30", horaDoCard("14:30"), 14);
check("hora de 00:05", horaDoCard("00:05"), 0);
check("sem horario", horaDoCard(null), null);
check("vazio nao e meia-noite", horaDoCard(""), null);
// Texto livre desde que o modelo nasceu, entao lixo tem que virar null e nunca
// NaN. NaN e indice de linha que nao existe: o card nao desenha e fica calado.
check("texto ilegivel nao vira NaN", horaDoCard("as 14h"), null);
check("hora fora do relogio e recusada", horaDoCard("24:00"), null);
check("minuto fora do relogio e recusado", horaDoCard("10:60"), null);

// --- o dia da semana --------------------------------------------------------
// O bug que isto fecha: a vista de dia rotulava toda data como "SEGUNDA".
check("segunda e zero", diaDaSemana("2026-11-30"), 0);
check("quarta e dois", diaDaSemana("2026-12-02"), 2);
check("domingo e seis", diaDaSemana("2026-12-06"), 6);
check("virada de ano", diaDaSemana("2027-01-01"), 4);
check("29 de fevereiro bissexto", diaDaSemana("2028-02-29"), 1);

// --- a faixa de horas da grade ---------------------------------------------
const padrao = faixaDeHoras([null, "09:00", "18:00"]);
check("faixa padrao vai das 7 as 19", [padrao[0], padrao[padrao.length - 1], padrao.length], [7, 19, 13]);
// O expediente do Comercial, 08:30 as 17:30, cabe inteiro na faixa padrao.
check("o expediente nao alarga a faixa", faixaDeHoras(["08:30", "17:30"]).length, 13);
// Alarga. Sem isto, tarefa as 05:00 nao tem linha e sai do dia inteiro.
check("a faixa alarga para tras", faixaDeHoras(["05:00"])[0], 5);
check("a faixa alarga para a frente", faixaDeHoras(["23:00"]).slice(-1), [23]);
check("sem tarefa nenhuma ainda desenha o dia", faixaDeHoras([]).length, 13);
check("hora ilegivel nao alarga nada", faixaDeHoras(["as 3 da manha"]).length, 13);

// --- o andamento ------------------------------------------------------------
// Denominador zero. A barra do dia vazio tem que dizer "nada a concluir", e um
// NaN desenha barra vazia, que se le como "nada concluido".
check("dia vazio nao divide por zero", andamentoDoDia([]), { total: 0, concluidas: 0, pct: 0 });
check("metade concluida", andamentoDoDia(["CONCLUIDA", "A_FAZER"]), { total: 2, concluidas: 1, pct: 50 });
check(
  "fazendo NAO conta como concluida",
  andamentoDoDia(["FAZENDO", "FAZENDO", "CONCLUIDA"]),
  { total: 3, concluidas: 1, pct: 33 },
);
check("tudo concluido da 100", andamentoDoDia(["CONCLUIDA"]), { total: 1, concluidas: 1, pct: 100 });

// --- a execucao -------------------------------------------------------------
// A regua anda nos dois sentidos, mas so ate as pontas. Um null mal colocado
// aqui desenha um botao que nao faz nada, ou esconde o que faz.
check("a fazer avanca para fazendo", proximaEtapa("A_FAZER"), "FAZENDO");
check("fazendo avanca para concluida", proximaEtapa("FAZENDO"), "CONCLUIDA");
check("concluida e o fim da regua", proximaEtapa("CONCLUIDA"), null);
check("concluida volta para fazendo", etapaAnterior("CONCLUIDA"), "FAZENDO");
check("a fazer e o comeco da regua", etapaAnterior("A_FAZER"), null);
// Toda etapa tem aparencia. Uma faltando desenha card sem cor nenhuma.
for (const s of ["A_FAZER", "FAZENDO", "CONCLUIDA"]) {
  check(`a etapa ${s} tem rotulo`, typeof STATUS_META[s]?.label, "string");
}

/* ------------------------------------- o azul do compromisso com lojista */

// O azul so serve se for outra cor. Ele substitui a cor de etapa no card, nao
// soma com ela. Se alguem igualar o azul a um dos tres chips de etapa, o card
// da apresentacao volta a se perder entre os lembretes da casa, e tipo nenhum
// pega isso: as duas coisas continuam sendo string de classe.
for (const s of ["A_FAZER", "FAZENDO", "CONCLUIDA"]) {
  check(`o azul difere do chip de ${s}`, APRESENTACAO.chip === STATUS_META[s].chip, false);
}
// Azul de verdade, nao so "diferente". Trocar por outra familia de cor esvazia
// o combinado com o dono sem quebrar nada que um teste veja.
check("o chip e azul", APRESENTACAO.chip.includes("blue-"), true);
check("a borda do quadro e azul", APRESENTACAO.borda.includes("blue-"), true);
// O rotulo e o que o leitor de tela anuncia. Cor nenhuma chega la.
check("o azul tem rotulo em texto", APRESENTACAO.label, "Apresentação");

/* ------------------------------------------------- a hora curta do chip */

check("hora redonda perde os dois zeros", horaCurta("09:00"), "9h");
check("meia hora mantem os minutos", horaCurta("08:30"), "8:30");
check("tarde redonda", horaCurta("14:00"), "14h");
check("meia-noite nao vira vazio", horaCurta("00:00"), "0h");
check("23:45 sobrevive", horaCurta("23:45"), "23:45");
// Sem hora o chip nao desenha nada: null, nunca "null" nem "NaNh".
check("sem horario devolve null", horaCurta(null), null);
check("horario ilegivel devolve null", horaCurta("as 3"), null);
check("hora impossivel devolve null", horaCurta("25:00"), null);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("agenda: todas as checagens passaram.");
