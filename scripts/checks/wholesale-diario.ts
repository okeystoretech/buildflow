// Checagem do diário da candidatura: a frase de cada evento.
// Rodar com: npx tsx scripts/checks/wholesale-diario.ts
//
// O que está em jogo: esta é a trilha que responde "quem mudou isso, e quando".
// O diário tem TRÊS eixos (status, compra e vendedora) e o CHECK
// `evento_e_status_ou_compra` garante que cada linha é de um só — mas garantir
// a forma no banco não impede a tela de ler a linha pelo eixo errado. Frase
// trocada num registro de auditoria é pior que registro nenhum: ninguém
// desconfia dela.
import { WholesaleLeadStatus, WholesalePurchaseState } from "@prisma/client";
import { fraseDoEvento, STATUS, COMPRA } from "../../src/lib/wholesale-diario";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

const VAZIO = {
  fromStatus: null,
  toStatus: null,
  fromPurchase: null,
  toPurchase: null,
  fromSeller: null,
  toSeller: null,
};
const nomes = new Map([
  ["u1", "Arliane Araujo"],
  ["u2", "Darliane Araujo"],
]);

// --- o eixo do status ---
check(
  "status: de onde para onde",
  fraseDoEvento({ ...VAZIO, fromStatus: "EM_ANALISE", toStatus: "APROVADO" }, nomes),
  "Status: Em análise → Aprovado",
);
check(
  "status com motivo de reprovacao: o motivo entra na frase",
  fraseDoEvento(
    { ...VAZIO, fromStatus: "EM_ANALISE", toStatus: "REPROVADO", rejectionCode: "R12" },
    nomes,
  ),
  "Status: Em análise → Reprovado (motivo R12)",
);
// Status fora do enum conhecido nao pode virar frase vazia nem quebrar: o enum
// tem o valor LEGADO `COMPROU`, e o diario tem linhas REAIS com ele.
check(
  "status legado continua legivel",
  fraseDoEvento({ ...VAZIO, fromStatus: "APROVADO", toStatus: "COMPROU" }, nomes),
  "Status: Aprovado → Comprou",
);

// --- o eixo da compra ---
check(
  "compra: de onde para onde",
  fraseDoEvento({ ...VAZIO, fromPurchase: "CADENCIA", toPurchase: "COMPROU" }, nomes),
  "Compra: Cadência → Comprou",
);

// --- o eixo da vendedora ---
check(
  "vendedora: de quem para quem, por nome",
  fraseDoEvento({ ...VAZIO, fromSeller: "u1", toSeller: "u2" }, nomes),
  "Vendedora: Arliane Araujo → Darliane Araujo",
);
// `fromSeller` nulo e LEGITIMO: e a candidatura que nao tinha dona e ganhou a
// primeira. E o braco assimetrico do CHECK, e a frase nao pode dizer
// "null -> alguem".
check(
  "vendedora sem dona anterior: a primeira dona",
  fraseDoEvento({ ...VAZIO, fromSeller: null, toSeller: "u2" }, nomes),
  "Vendedora: sem vendedora → Darliane Araujo",
);
// Vendedora APAGADA da equipe: o id nao resolve para nome nenhum, e o diario
// tem de sobreviver a quem saiu — e a razao de `fromSeller`/`toSeller` nao
// terem FK para `User`. Frase com o id cru e feia; frase vazia apaga a
// historia. Fica o rotulo honesto.
check(
  "vendedora apagada: rotulo em vez de id cru",
  fraseDoEvento({ ...VAZIO, fromSeller: "u9", toSeller: "u2" }, nomes),
  "Vendedora: vendedora removida → Darliane Araujo",
);

// --- a linha que nao deveria existir ---
// O CHECK do banco impede, mas a tela le linhas ANTIGAS tambem, e um dia o
// CHECK ganha um quarto braco. Devolver `null` deixa o chamador esconder a
// linha em vez de mostrar uma frase meia-boca.
check("linha sem eixo nenhum: null", fraseDoEvento({ ...VAZIO }, nomes), null);
// Dois eixos na mesma linha nao acontece hoje. A ORDEM decide, e ela e a mesma
// dos bracos do CHECK: status, compra, vendedora.
check(
  "dois eixos: ganha o primeiro, na ordem do CHECK",
  fraseDoEvento({ ...VAZIO, fromStatus: "EM_ANALISE", toStatus: "APROVADO", toSeller: "u2" }, nomes),
  "Status: Em análise → Aprovado",
);

// --- os rotulos contra os ENUMS, que e o tripwire ------------------------
// Sem isto, um sexto valor de status imprimiria a CONSTANTE CRUA
// ("AGUARDANDO_DOCUMENTO") numa trilha de auditoria, e nenhuma checagem
// ficaria vermelha — o `?? e.fromStatus` do modulo degrada em silencio de
// proposito, para nao apagar a linha. Degradar calado e certo em producao e
// errado no portao: e aqui que o valor novo tem de doer. Mesmo movimento que
// `STATUS_VIVOS` ja faz para as listas de opcao.
check(
  "todo status do enum tem rotulo",
  Object.values(WholesaleLeadStatus).filter((v) => !STATUS[v]),
  [],
);
check(
  "todo estado de compra do enum tem rotulo",
  Object.values(WholesalePurchaseState).filter((v) => !COMPRA[v]),
  [],
);
// E nenhum rotulo a mais: chave que nao existe no enum e rotulo que nunca sai
// na tela, e quem le o mapa acha que o valor existe.
check(
  "nenhum rotulo de status sobrando",
  Object.keys(STATUS).filter((k) => !(k in WholesaleLeadStatus)),
  [],
);
check(
  "nenhum rotulo de compra sobrando",
  Object.keys(COMPRA).filter((k) => !(k in WholesalePurchaseState)),
  [],
);

// E os dois mapas CONGELADOS. `const` prende o nome, nao o objeto: exportados,
// o raio de uma escrita perdida passou de um modulo para qualquer importador —
// e um rotulo trocado em memoria falsifica uma trilha de auditoria sem deixar
// rastro. Mesmo movimento que `WHERE_RODIZIO`.
check("os rotulos de status estao congelados", Object.isFrozen(STATUS), true);
check("os rotulos de compra estao congelados", Object.isFrozen(COMPRA), true);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("wholesale-diario: todas as checagens passaram.");
