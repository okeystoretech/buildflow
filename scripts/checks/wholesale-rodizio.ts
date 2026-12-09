/**
 * Checagem do rodízio das candidaturas do link geral.
 *
 * Aqui eu confiro a conta e as fronteiras. É o que decide de quem é o lead.
 * Errei o sinal, tirei a candidatura de quem ainda está no prazo. Errei o
 * módulo, `undefined` volta e a atribuição falha calada, com a lojista já tendo
 * preenchido tudo.
 *
 * Rode com: npx tsx scripts/checks/wholesale-rodizio.ts
 */
import {
  RODIZIO_PASSO_MS,
  voltasDoRodizio,
  donaDoRodizio,
  WHERE_RODIZIO,
} from "../../src/lib/wholesale-rodizio";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  console.log(`${ok ? "ok" : "FALHOU"} ${nome}`);
  if (!ok) {
    falhas++;
    console.log(`  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

const chegada = new Date("2026-10-17T10:00:00.000Z");
const depois = (ms: number) => new Date(chegada.getTime() + ms);

check("o passo e de 24h", RODIZIO_PASSO_MS, 86_400_000);

// --- a fronteira do dia, que e o coracao da regra ---------------------------
// As 23h59 do primeiro dia a candidatura segue sendo da primeira vendedora. O
// dia prometido nao se completou. Arredondar para cima tirava o lead da mao de
// quem ainda esta no prazo.
check("no instante da chegada: 0 voltas", voltasDoRodizio(chegada, chegada), 0);
check("1 ms antes de completar 1 dia: 0 voltas", voltasDoRodizio(chegada, depois(RODIZIO_PASSO_MS - 1)), 0);
check("exatamente 1 dia: 1 volta", voltasDoRodizio(chegada, depois(RODIZIO_PASSO_MS)), 1);
check("1 ms depois de 1 dia: 1 volta", voltasDoRodizio(chegada, depois(RODIZIO_PASSO_MS + 1)), 1);
check("2 dias: 2 voltas", voltasDoRodizio(chegada, depois(2 * RODIZIO_PASSO_MS)), 2);
check("30 dias: 30 voltas", voltasDoRodizio(chegada, depois(30 * RODIZIO_PASSO_MS)), 30);

// Relogio torto (createdAt no futuro) nao pode virar volta negativa. Indice
// negativo no JavaScript devolve `undefined`, e a atribuicao morre calada.
check("chegada no futuro: 0 voltas, nunca negativo", voltasDoRodizio(depois(RODIZIO_PASSO_MS), chegada), 0);
check("data invalida: 0 voltas", voltasDoRodizio(new Date(NaN), chegada), 0);

// --- de quem e a candidatura ------------------------------------------------
const ativas = ["ana", "bia", "cris"] as const;

check("indice 0, dia 0 -> a primeira", donaDoRodizio(0, 0, ativas), "ana");
check("indice 0, dia 1 -> a seguinte", donaDoRodizio(0, 1, ativas), "bia");
check("indice 0, dia 2 -> a terceira", donaDoRodizio(0, 2, ativas), "cris");
// Sem teto de voltas, decisao do dono: passou por todas, recomeca do inicio.
check("indice 0, dia 3 -> volta para a primeira", donaDoRodizio(0, 3, ativas), "ana");
check("indice 0, dia 300 -> continua rodando", donaDoRodizio(0, 300, ativas), "ana");

// Candidaturas que chegam em sequencia caem em vendedoras diferentes. Quem
// garante isso e a SEQUENCE do banco, e e por ela que o indice existe.
check("tres chegadas seguidas no mesmo dia nao repetem a dona", [
  donaDoRodizio(0, 0, ativas),
  donaDoRodizio(1, 0, ativas),
  donaDoRodizio(2, 0, ativas),
], ["ana", "bia", "cris"]);
check("a quarta chegada recomeca o ciclo", donaDoRodizio(3, 0, ativas), "ana");

// Indice grande continua dando volta certa. A SEQUENCE nao reinicia.
check("indice 1000, dia 0", donaDoRodizio(1000, 0, ativas), ativas[1000 % 3]);

// --- os casos de borda que derrubam em producao -----------------------------
check("sem vendedora ativa: null, nao erro", donaDoRodizio(0, 5, []), null);
check("uma vendedora so: sempre ela", donaDoRodizio(7, 99, ["ana"]), "ana");
// Soma negativa nao pode devolver undefined. `%` de negativo da negativo no
// JavaScript, e array[-1] e undefined, que vira sellerId undefined.
check("soma negativa nao devolve undefined", donaDoRodizio(-5, 0, ativas) !== undefined, true);
check("soma negativa cai dentro do array", ativas.includes(donaDoRodizio(-5, 0, ativas) as never), true);

// --- o WHERE do rodizio ----------------------------------------------------
// Isto e tripwire, nao teste de comportamento. Nao prova que a reconciliacao
// esta certa; prova que ninguem apagou uma condicao sem perceber.
//
// As tres condicoes decidem quem o rodizio move, e viviam soltas dentro de um
// `where` do Prisma, que e SQL. Por isso nenhuma das 60 checagens desta base,
// todas de funcao pura, encostava nelas. Um refactor que apagasse
// `presentationAt: null` passaria pelo portao inteiro calado e ressuscitaria o
// defeito da §12.1: o lead girava para longe da vendedora que tinha o
// compromisso na agenda, ela perdia a candidatura da fila e recebia "sem
// permissao" ao confirmar a apresentacao.
// Chave por chave, e nao o objeto inteiro. `check` compara por
// `JSON.stringify`, que depende da ordem das chaves. Reordenar as tres linhas
// e no-op para o Prisma, e no objeto inteiro deixaria o portao vermelho
// mostrando dois JSON com as mesmas chaves. Vermelho que nao diz por que nao
// serve.
check("o where do rodizio olha o indice", WHERE_RODIZIO.rodizioIndice, { not: null });
check("o where do rodizio olha o decidedAt", WHERE_RODIZIO.decidedAt, null);
check("o where do rodizio olha o presentationAt", WHERE_RODIZIO.presentationAt, null);
// E so essas tres. Condicao a mais estreita quem o rodizio move, e passa sem
// vermelho se a checagem olhar apenas as que ela conhece.
check("o where do rodizio nao tem condicao a mais", Object.keys(WHERE_RODIZIO).sort(), [
  "decidedAt",
  "presentationAt",
  "rodizioIndice",
]);
// Congelado porque as duas consultas de `reconciliarRodizio` compartilham o
// objeto: a leitura e o where do updateMany. Sem isto, uma mutacao acidental
// numa delas mudaria a regra da outra calada.
// O `typeof` esta junto de proposito. `Object.isFrozen(undefined)` devolve
// `true`, e sozinha esta linha passaria com o export apagado. Checagem que so
// aprova e tripwire desarmado.
check(
  "o where do rodizio e um objeto congelado",
  typeof WHERE_RODIZIO === "object" && WHERE_RODIZIO !== null && Object.isFrozen(WHERE_RODIZIO),
  true,
);
// O de dentro tambem. `Object.freeze` e raso e `{ ...WHERE_RODIZIO }` e copia
// rasa, entao as duas consultas da reconciliacao compartilham este objeto.
check(
  "o filtro do indice tambem e congelado",
  Object.isFrozen(WHERE_RODIZIO.rodizioIndice),
  true,
);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("wholesale-rodizio: todas as checagens passaram.");
