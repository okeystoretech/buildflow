// Checagem da disponibilidade do Comercial para apresentacoes.
// Rodar com: npx tsx scripts/checks/disponibilidade.ts
//
// O QUE ESTA EM JOGO. Esta conta roda em dois lugares que NAO podem divergir:
// o calendario do formulario publico, onde a lojista escolhe, e a validacao do
// envio, onde o servidor decide. Divergindo, o dia sai verde na tela e o envio
// recusa — ou, pior, o contrario: a lojista marca um horario em que a
// vendedora ja esta em outro compromisso, e o conflito so aparece no dia.
//
// Por isso as checagens daqui sao da FUNCAO PURA, nao da tela: e a funcao que
// os dois lados chamam.
import {
  DURACAO_SLOT,
  LIMIAR_QUASE,
  SLOTS,
  disponibilidadeDaEquipe,
  disponibilidadeDoDia,
  ehDiaUtil,
  primeiraSugestao,
  slotValido,
  slotsLivres,
} from "../../src/lib/disponibilidade";
import { minutosDoRelogio } from "../../src/lib/agenda";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

/* ---------------------------------------------------- o relogio em minutos */

check("meia-noite e zero", minutosDoRelogio("00:00"), 0);
check("08:30 sao 510 minutos", minutosDoRelogio("08:30"), 510);
check("17:30 sao 1050 minutos", minutosDoRelogio("17:30"), 1050);
// NaN em comparacao e sempre falso: um compromisso ilegivel passaria a nao
// ocupar horario nenhum, calado. Tem de ser `null`.
check("texto que nao e relogio devolve null", minutosDoRelogio("as 9"), null);
check("hora fora do relogio devolve null", minutosDoRelogio("24:00"), null);
check("minuto fora do relogio devolve null", minutosDoRelogio("09:60"), null);
check("sem horario devolve null", minutosDoRelogio(null), null);

/* ------------------------------------------------------------ a grade fixa */

// O EXPEDIENTE DO DONO: pronto as 08:30, almoco as 11:30, volta as 12:30, sai
// as 17:30. Se alguem mexer nos slots, estas quatro checagens dizem o que
// quebrou — nao basta "a lista mudou".
check("sao oito slots por dia util", SLOTS.length, 8);
check("o primeiro abre as 08:30", SLOTS[0], "08:30");
check("o ultimo comeca as 16:30", SLOTS[SLOTS.length - 1], "16:30");
// O ultimo da manha termina as 11:30, quando ela sai para almocar.
check("a manha nao invade o almoco", minutosDoRelogio("10:30")! + DURACAO_SLOT, minutosDoRelogio("11:30"));
// E o ultimo do dia termina as 17:30, quando ela vai embora.
check("a tarde nao passa da saida", minutosDoRelogio("16:30")! + DURACAO_SLOT, minutosDoRelogio("17:30"));
// Nenhum slot cai dentro do almoco (11:30-12:30).
check(
  "nenhum slot comeca durante o almoco",
  SLOTS.filter((s) => {
    const m = minutosDoRelogio(s)!;
    return m >= minutosDoRelogio("11:30")! && m < minutosDoRelogio("12:30")!;
  }),
  [],
);

/* --------------------------------------------------------- dia util ou nao */

check("segunda e dia util", ehDiaUtil("2026-12-07"), true);
check("sexta e dia util", ehDiaUtil("2026-12-11"), true);
check("sabado nao e", ehDiaUtil("2026-12-12"), false);
check("domingo nao e", ehDiaUtil("2026-12-13"), false);

/* ------------------------------------------------------- o que ocupa o que */

check("dia sem compromisso tem os oito livres", slotsLivres([]).length, 8);

// O caso que o `<` estrito resolve: reuniao que TERMINA as 09:30 nao pode
// ocupar o slot que COMECA as 09:30. Com `<=` a agenda perderia um slot a
// cada reuniao.
check(
  "compromisso que termina na virada nao ocupa o slot seguinte",
  slotsLivres([{ startTime: "08:30", endTime: "09:30" }]),
  ["09:30", "10:30", "12:30", "13:30", "14:30", "15:30", "16:30"],
);
check(
  "...e o slot que ele cobre sai da lista",
  slotsLivres([{ startTime: "08:30", endTime: "09:30" }]).includes("08:30"),
  false,
);

// Sem `endTime` vale UMA HORA: supor que nao ocupa nada ofereceria o horario
// a lojista; supor o dia inteiro apagaria a agenda por um campo em branco.
check(
  "compromisso sem fim ocupa uma hora",
  slotsLivres([{ startTime: "13:30", endTime: null }]),
  ["08:30", "09:30", "10:30", "12:30", "14:30", "15:30", "16:30"],
);

// Compromisso que atravessa varios slots tira todos.
check(
  "reuniao de tres horas tira tres slots",
  slotsLivres([{ startTime: "13:30", endTime: "16:30" }]),
  ["08:30", "09:30", "10:30", "12:30", "16:30"],
);

// Encaixe parcial tambem ocupa: 14:00-14:15 cai dentro do slot das 13:30.
check(
  "compromisso curto no meio do slot ocupa o slot",
  slotsLivres([{ startTime: "14:00", endTime: "14:15" }]).includes("13:30"),
  false,
);

// Tarefa de dia inteiro vive na faixa "Sem horario" do calendario e nao
// disputa hora com ninguem.
check("tarefa sem horario nao ocupa nada", slotsLivres([{ startTime: null, endTime: null }]).length, 8);

// Horario ilegivel NAO pode virar "nao ocupa nada" em silencio... mas tambem
// nao tem como saber que hora e. A escolha e nao ocupar, e esta checagem
// existe para a escolha ficar escrita.
check("horario ilegivel nao ocupa nada", slotsLivres([{ startTime: "manha", endTime: null }]).length, 8);

// Fim antes do comeco (digitacao trocada) cai no palpite de uma hora, em vez
// de virar intervalo negativo que nao cruza com slot nenhum.
check(
  "fim antes do comeco ainda ocupa uma hora",
  slotsLivres([{ startTime: "15:30", endTime: "09:00" }]).includes("15:30"),
  false,
);

// Fora do expediente nao mexe em slot nenhum.
check("compromisso as 07:00 nao tira slot", slotsLivres([{ startTime: "07:00", endTime: "08:00" }]).length, 8);
check("compromisso as 18:00 nao tira slot", slotsLivres([{ startTime: "18:00", endTime: "19:00" }]).length, 8);
// ...mas o que invade o comeco do expediente tira.
check(
  "compromisso das 08:00 as 09:00 tira o primeiro slot",
  slotsLivres([{ startTime: "08:00", endTime: "09:00" }]).includes("08:30"),
  false,
);

/* ------------------------------------------------------------- as tres cores */

check("dia vazio e verde", disponibilidadeDoDia("2026-12-07", []).estado, "livre");
check(
  "dia com tres livres ainda e verde",
  disponibilidadeDoDia("2026-12-07", [{ startTime: "08:30", endTime: "13:30" }]).estado,
  "livre",
);
// LIMIAR_QUASE = 2: o amarelo tem de chegar com dois, nao com um, para a
// lojista trocar de dia antes de sobrar so o horario que nao serve.
check(
  "dois livres e amarelo",
  disponibilidadeDoDia("2026-12-07", [{ startTime: "08:30", endTime: "15:30" }]).estado,
  "quase",
);
check(
  "um livre ainda e amarelo",
  disponibilidadeDoDia("2026-12-07", [{ startTime: "08:30", endTime: "16:30" }]).estado,
  "quase",
);
check(
  "nenhum livre e vermelho",
  disponibilidadeDoDia("2026-12-07", [{ startTime: "08:30", endTime: "17:30" }]).estado,
  "cheio",
);
check("o limiar do amarelo e dois", LIMIAR_QUASE, 2);

// FIM DE SEMANA E FECHADO, NAO CHEIO. Vermelho num sabado diz "tentei e nao
// consegui" quando a verdade e que ninguem trabalha ali.
const sabado = disponibilidadeDoDia("2026-12-12", []);
check("sabado e fechado", sabado.estado, "fechado");
check("sabado nao oferece slot nenhum", sabado.livres, []);
check("sabado nao tem total", sabado.total, 0);

/* -------------------------------------------------------------- a equipe */

// UNIAO, nao intersecao: o slot esta livre se ALGUMA vendedora esta livre nele.
// Com intersecao, seis vendedoras pintariam quase tudo de vermelho.
check(
  "uma ocupada e outra livre deixa o slot livre",
  disponibilidadeDaEquipe("2026-12-07", [
    [{ startTime: "08:30", endTime: "09:30" }],
    [],
  ]).livres.includes("08:30"),
  true,
);
check(
  "slot ocupado por TODAS sai da lista",
  disponibilidadeDaEquipe("2026-12-07", [
    [{ startTime: "08:30", endTime: "09:30" }],
    [{ startTime: "08:00", endTime: "10:00" }],
  ]).livres.includes("08:30"),
  false,
);
// A lista e lida como horario do dia: tem de sair na ordem da grade, nao na
// ordem em que as vendedoras entraram no Set.
check(
  "a uniao sai na ordem do dia",
  disponibilidadeDaEquipe("2026-12-07", [
    [{ startTime: "08:30", endTime: "16:30" }],
    [{ startTime: "09:30", endTime: "17:30" }],
  ]).livres,
  ["08:30", "16:30"],
);
// Problema interno (nenhuma vendedora ativa) nao pode virar calendario todo
// vermelho na cara de quem quer se candidatar.
check("sem vendedora nenhuma o dia fica livre", disponibilidadeDaEquipe("2026-12-07", []).estado, "livre");
check("...com os oito slots", disponibilidadeDaEquipe("2026-12-07", []).livres.length, 8);
check("fim de semana continua fechado para a equipe", disponibilidadeDaEquipe("2026-12-13", [[]]).estado, "fechado");

/* ------------------------------------------------------------- a sugestao */

// A regra do dono: sugerir um horario livre primeiro, deixando trocar.
const dias = [
  disponibilidadeDoDia("2026-12-12", []), // sabado: fechado, tem de ser pulado
  disponibilidadeDoDia("2026-12-14", [{ startTime: "08:30", endTime: "17:30" }]), // cheio
  disponibilidadeDoDia("2026-12-15", [{ startTime: "08:30", endTime: "13:30" }]),
];
check("a sugestao pula o fim de semana e o dia cheio", primeiraSugestao(dias), {
  chave: "2026-12-15",
  hora: "13:30",
});
check("sem dia nenhum livre nao ha sugestao", primeiraSugestao([sabado]), null);
check("lista vazia nao quebra", primeiraSugestao([]), null);

/* ---------------------------------------------- a forma, que o envio confere */

check("slot da grade num dia util vale", slotValido("2026-12-11", "14:30"), true);
// E O QUE FECHA A PORTA DOS FUNDOS: antes disto, quem mandasse o POST direto
// marcava domingo as 03:40 e a tarefa nascia assim na agenda da vendedora.
check("domingo as 03:40 nao vale", slotValido("2026-12-13", "03:40"), false);
check("hora fora da grade num dia util nao vale", slotValido("2026-12-11", "14:00"), false);
check("hora do almoco nao vale", slotValido("2026-12-11", "11:30"), false);
check("slot bom em dia nao util nao vale", slotValido("2026-12-12", "14:30"), false);
check("texto qualquer nao vale", slotValido("2026-12-11", "qualquer"), false);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("disponibilidade: todas as checagens passaram.");
