// Checagem do schema da tarefa diária: o que é "limpar o campo".
// Rodar com: npx tsx scripts/checks/task-validation.ts
//
// O que está em jogo: `updateTask` entrega o resultado deste schema direto ao
// `prisma.dailyTask.update`, e lá `undefined` significa NÃO MEXE NA COLUNA. Com
// os opcionais virando `undefined`, apagar o texto das Observações e clicar em
// Salvar fechava o modal sem erro nenhum e o texto antigo voltava no refresh —
// a tela afirmando um salvamento que não aconteceu. `null` é o que apaga de
// verdade, e a diferença entre os dois é invisível na tela: só aqui ela dói.
//
// A outra metade: `undefined` CONTINUA valendo para a coluna que o cliente não
// mandou, e é dela que o veto do card censurado depende. As duas convivem, e é
// esta checagem que impede uma correção futura de trocar uma pela outra.
import { createTaskSchema, updateTaskSchema } from "../../src/lib/validations/task";

let falhas = 0;
// `Object.is` primeiro, `JSON.stringify` como reserva para objeto e lista.
//
// O QUE ISTO **NAO** RESOLVE: comparar contra `undefined` continua cego a
// propriedade que NAO EXISTE — `Object.is(obj.naoExiste, undefined)` e `true`,
// exatamente como o `JSON.stringify` era, porque ler chave ausente devolve
// `undefined` e o JavaScript nao oferece como distinguir os dois dentro de
// `check`. Quem protege contra um `startTime` renomeado nao e o comparador: e
// a asserçao contra `null` logo abaixo, e a contagem de chaves de `ausente`.
// Escrito aqui porque a versao anterior deste comentario afirmava o contrario,
// e um comentario errado autoriza a proxima pessoa a escrever asserçao que nao
// pode falhar.
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = Object.is(obtido, esperado) || JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

const BASE = { title: "Ligar para a cliente", scheduledOn: "2027-03-10" };

// --- limpar o campo tem de APAGAR -----------------------------------------
// Vazio é o que o input manda quando a pessoa seleciona o texto e apaga. É a
// única forma de limpar que a tela oferece: não há botão "remover categoria".
const limpo = createTaskSchema.parse({
  ...BASE,
  startTime: "",
  endTime: "",
  category: "",
  notes: "",
});
check("hora de início apagada vira null, não undefined", limpo.startTime, null);
check("hora de fim apagada vira null", limpo.endTime, null);
check("categoria apagada vira null", limpo.category, null);
check("observações apagadas viram null", limpo.notes, null);
// `null` é o que apaga; `undefined` é o que o Prisma IGNORA. Se um dia alguém
// trocar de volta, é esta linha que diz o que se perde.
check(
  "nenhum opcional apagado continua undefined",
  Object.values(limpo).some((v) => v === undefined),
  false,
);

// --- campo que não veio continua intocado ---------------------------------
// A coluna ausente do payload tem de sair `undefined`, porque é assim que o
// veto do card censurado preserva o nome da lojista: `updateTask` manda
// `undefined` em `title`/`notes` e o Prisma não escreve a coluna. Virar `null`
// aqui apagaria exatamente o dado que o veto existe para proteger.
const ausente = createTaskSchema.parse(BASE);
// A CHAVE NEM EXISTE, e é disso que o Prisma vive.
//
// O Zod OMITE o opcional ausente do objeto de saída — `ausente` tem duas
// chaves, não seis. É por isso que o Prisma não escreve a coluna: não é
// "a chave está lá valendo `undefined`", é "a chave não veio". E é exatamente
// nisso que o veto do card censurado se apoia ao mandar `undefined` em
// `title`/`notes`.
//
// Esta é a asserção que um campo renomeado derruba. As três abaixo, que
// comparam contra `undefined`, NÃO derrubam — `ausente.startTime` e
// `ausente.start_time` são as duas `undefined`. Elas documentam a leitura;
// quem prende o schema é esta e as de `null` acima.
check("o parse sem opcionais devolve só os obrigatórios", Object.keys(ausente).sort(), ["scheduledOn", "title"]);
check(
  "nenhum dos quatro opcionais vira chave presente",
  ["startTime", "endTime", "category", "notes"].filter((k) => k in ausente),
  [],
);
// E no objeto APAGADO as quatro chaves existem, porque `null` é um valor e
// precisa chegar ao Prisma para apagar a coluna. É o contraste que importa.
check(
  "os quatro opcionais existem como chave quando apagados",
  ["startTime", "endTime", "category", "notes"].filter((k) => !(k in limpo)),
  [],
);
check("hora não enviada segue undefined", ausente.startTime, undefined);
check("categoria não enviada segue undefined", ausente.category, undefined);
check("observações não enviadas seguem undefined", ausente.notes, undefined);

// --- o valor preenchido passa inteiro -------------------------------------
const cheio = createTaskSchema.parse({
  ...BASE,
  startTime: "14:30",
  category: "  Visita  ",
  notes: "  levar catálogo  ",
});
check("hora válida passa", cheio.startTime, "14:30");
check("categoria passa sem os espaços da digitação", cheio.category, "Visita");
check("observações passam sem os espaços da digitação", cheio.notes, "levar catálogo");

// --- a dica de censura que vem do cliente ---------------------------------
// `censurado` é o único campo do payload que o servidor aceita do cliente sem
// conferir, e só porque ele é MONOTÔNICO: ele apenas ACRESCENTA veto, nunca o
// remove. Cliente hostil mandando `true` perde a própria edição, que não é
// ataque. Ele existe para fechar a janela em que a Gestão move a vendedora para
// Atacado enquanto ela tem o card censurado aberto: sem a dica, o Salvar
// seguinte passaria o veto do servidor — que olha o estado de AGORA — e
// gravaria o título neutro por cima do nome da lojista.
check("a dica de censura é aceita", updateTaskSchema.parse({ ...BASE, id: "t1", censurado: true }).censurado, true);
check("sem a dica, ela é undefined", updateTaskSchema.parse({ ...BASE, id: "t1" }).censurado, undefined);
// Qualquer coisa que não seja booleano é recusada em vez de virar `true` por
// coerção: a dica decide se um dado real é preservado.
check(
  "dica fora de tipo é recusada, não coagida",
  updateTaskSchema.safeParse({ ...BASE, id: "t1", censurado: "sim" }).success,
  false,
);

// --- o texto longo ainda dá erro ------------------------------------------
// O `transform` fica DEPOIS do `max` de propósito. Trocar a ordem faria o
// vazio virar `null` antes da medida e uma categoria de 500 caracteres passaria
// calada — um comentário dizendo isso não impede ninguém de reordenar.
check(
  "categoria longa demais ainda é recusada",
  createTaskSchema.safeParse({ ...BASE, category: "x".repeat(61) }).success,
  false,
);
check(
  "observações longas demais ainda são recusadas",
  createTaskSchema.safeParse({ ...BASE, notes: "x".repeat(1001) }).success,
  false,
);

// --- e o schema da EDIÇÃO herda tudo isso ---------------------------------
// Toda asserção acima roda contra `createTaskSchema`, mas quem tinha o bug era
// `updateTask`. A herança pelo `.extend` é o que leva a correção até lá, e ela
// mesma não estava presa em lugar nenhum.
const edicao = updateTaskSchema.parse({ ...BASE, id: "t1", startTime: "", category: "", notes: "" });
check("na edição, a hora apagada também vira null", edicao.startTime, null);
check("na edição, a categoria apagada também vira null", edicao.category, null);
check("na edição, as observações apagadas também viram null", edicao.notes, null);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("task-validation: todas as checagens passaram.");
