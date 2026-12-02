// Checagem do teto das listas de schema, e da traducao das mensagens padrao.
// Rodar com: npx tsx scripts/checks/teto-das-listas.ts
//
// O QUE ESTA EM JOGO, E POR QUE ESTA CHECAGEM SOBREVIVEU A UMA REESCRITA.
//
// No zod 3 o `.max()` de um array era conferido DEPOIS de validar cada
// elemento (CVE-2023-54404 / GHSA-mrhx-c7xc-m3w5): o limite rodava no fim da
// varredura, entao nao impedia varredura nenhuma. Medido naquela versao, 2,5
// milhoes de itens contra um `.max(50)` custavam 1.514 ms e +564 MB de heap,
// num processo unico que serve pedidos, financeiro e logistica juntos.
//
// O projeto contornava isso com um helper (`listaLimitada`) que fatiava a
// lista antes. O zod 4.6.6 consertou a raiz, o helper foi apagado e os
// `.max()` voltaram a ser escritos direto no schema. Medido no zod 4.6.7: os
// mesmos 2,5 milhoes levam 1 ms e +0 MB, porque o teto corta antes de o zod
// tocar em qualquer elemento.
//
// Esta checagem e o que impede essa conquista de ser desfeita em silencio. Ela
// falha se o custo voltar ao patamar de antes — o que aconteceria se alguem
// baixasse o zod de volta para a linha 3.x.
import { z } from "../../src/lib/zod";
import { createOrderSchema } from "../../src/lib/validations/order";
import { secaoSchema, EM_PORTUGUES } from "../../src/lib/relatorio-semanal-schemas";
import { atividadeSchema, FORMATOS, PLATAFORMAS } from "../../src/lib/cronograma-schemas";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  if (obtido !== esperado) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${String(esperado)}\n  obtido  =${String(obtido)}`);
  }
}

/* --------------------------------------------- o teto limita de verdade */

const itens = z.array(z.object({ ref: z.string().min(1) })).max(50, "Máximo de 50 itens.");

// UMA LISTA ABSURDA NAO PODE GERAR UMA ISSUE POR ELEMENTO: era isso que
// consumia a memoria. Com o teto conferido antes da varredura, o numero de
// issues fica em 1, nunca na casa do payload.
const bomba = Array.from({ length: 300_000 }, () => ({}));
const rb = itens.safeParse(bomba);
const issuesDaBomba = rb.success ? 0 : rb.error.issues.length;
check("lista absurda nao gera uma issue por elemento", issuesDaBomba < 100, true);
check(
  "...e a recusa e a do teto",
  rb.success ? "" : rb.error.issues.some((i) => i.code === "too_big"),
  true,
);

// E TEM DE SER RAPIDO. O teto de 500 ms e folgado de proposito (maquina de CI
// e mais lenta) e ainda assim pega a regressao: o comportamento do zod 3 era
// 3x isso para 300 mil itens, e pior conforme a lista cresce.
const t = Date.now();
itens.safeParse(Array.from({ length: 300_000 }, () => ({})));
const ms = Date.now() - t;
check(`lista absurda resolve em menos de 500ms (levou ${ms}ms)`, ms < 500, true);

/* ----------------------------------- o que precisa seguir funcionando igual */

const ok = itens.safeParse([{ ref: "a" }, { ref: "b" }]);
check("lista legitima passa", ok.success, true);
check(
  "...e os dados chegam intactos",
  JSON.stringify(ok.success ? ok.data : null),
  '[{"ref":"a"},{"ref":"b"}]',
);

const r51 = itens.safeParse(Array.from({ length: 51 }, () => ({ ref: "x" })));
check("51 itens com teto 50 e recusado", r51.success, false);
check("...com a mensagem do teto", r51.success ? "" : r51.error.issues[0].message, "Máximo de 50 itens.");

// O `path` do erro de um ELEMENTO e o que a tela usa para marcar o campo certo.
const elemento = itens.safeParse([{ ref: "" }]);
check(
  "erro dentro de um elemento mantem o path",
  elemento.success ? "" : JSON.stringify(elemento.error.issues[0].path),
  '[0,"ref"]',
);

/* ------------------------------------- os schemas reais, campo por campo */

// Pedido: as duas listas do createOrderSchema.
const pedidoBase = {
  orderNumber: "1",
  storeId: "s",
  originStoreId: "o",
  orderTypeId: "t",
  operationId: "op",
  customerId: "c",
  shippingMethodId: "sm",
  orderValue: 10,
  // `comprovanteExigido` manda em pedido com valor e sem tipo que dispense o
  // anexo, entao o fixture base tem de trazer um — senao o `.refine` do
  // comprovante reprova o pedido e a checagem mediria a coisa errada.
  paymentProofsBase64: ["data:image/webp;base64,x"],
};
const comItens = createOrderSchema.safeParse({
  ...pedidoBase,
  campaignItems: [{ campaignId: "c1", reference: "REF", quantity: 1, value: 2 }],
});
check("pedido com 1 item de campanha passa", comItens.success, true);

const itensDemais = createOrderSchema.safeParse({
  ...pedidoBase,
  campaignItems: Array.from({ length: 51 }, () => ({
    campaignId: "c1",
    reference: "REF",
    quantity: 1,
    value: 2,
  })),
});
check("pedido com 51 itens de campanha e recusado", itensDemais.success, false);
check(
  "...com a mensagem que a tela mostra",
  itensDemais.success ? "" : (itensDemais.error.flatten().fieldErrors.campaignItems ?? []).join(""),
  "Máximo de 50 itens de campanha.",
);

const comprovantesDemais = createOrderSchema.safeParse({
  ...pedidoBase,
  paymentProofsBase64: Array.from({ length: 6 }, () => "data:image/webp;base64,x"),
});
check("pedido com 6 comprovantes e recusado", comprovantesDemais.success, false);
check(
  "...com a mensagem que a tela mostra",
  comprovantesDemais.success
    ? ""
    : (comprovantesDemais.error.flatten().fieldErrors.paymentProofsBase64 ?? []).join(""),
  "Máximo de 5 comprovantes.",
);

// Relatorio semanal: as quatro secoes. A pauta tem teto proprio (20).
const pauta = (n: number) => ({
  kind: "agenda" as const,
  reportId: "r1",
  rows: Array.from({ length: n }, (_, i) => ({ id: `a${i}`, answer: "ok" })),
});
check("pauta com 20 linhas passa", secaoSchema.safeParse(pauta(20)).success, true);
check("pauta com 21 linhas e recusada", secaoSchema.safeParse(pauta(21)).success, false);

const metricas = (n: number) => ({
  kind: "metric" as const,
  reportId: "r1",
  rows: Array.from({ length: n }, () => ({
    channel: "Instagram",
    metric: "Alcance",
    previous: 1,
    current: 2,
  })),
});
check("metricas com 60 linhas passa", secaoSchema.safeParse(metricas(60)).success, true);
check("metricas com 61 linhas e recusada", secaoSchema.safeParse(metricas(61)).success, false);

// Cronograma: `formats` e o unico com `.min(1)`, e e a mensagem de lista que o
// usuario de fato consegue ver.
const atividade = (formats: string[], platforms?: string[]) => ({
  title: "Post",
  date: "2026-12-02",
  time: "10:00",
  funnel: "TOFU",
  formats,
  ...(platforms ? { platforms } : {}),
});
check("atividade sem formato nenhum e recusada", atividadeSchema.safeParse(atividade([])).success, false);
const semFormato = atividadeSchema.safeParse(atividade([]));
check(
  "...com a mensagem que a tela mostra",
  semFormato.success ? "" : (semFormato.error.flatten().fieldErrors.formats ?? []).join(""),
  "Escolha ao menos um formato.",
);
check("atividade com 1 formato passa", atividadeSchema.safeParse(atividade([FORMATOS[0]])).success, true);
check(
  "atividade com 8 formatos e recusada",
  atividadeSchema.safeParse(atividade(Array(8).fill(FORMATOS[0]))).success,
  false,
);
check(
  "atividade com 4 plataformas e recusada",
  atividadeSchema.safeParse(atividade([FORMATOS[0]], Array(4).fill(PLATAFORMAS[0]))).success,
  false,
);

/* ------------------------------- as mensagens padrao, traduzidas */

// AS MENSAGENS PADRAO DO ZOD SAEM EM INGLES ("Invalid input: expected number,
// received undefined"). Sem o EM_PORTUGUES, e isso que a gestora le na reuniao
// de sexta. Estas checagens prendem as tres saidas dele, e falham se alguem
// mexer no mapa sem perceber que ele le `issue.input` — no zod 3 ele lia uma
// string `issue.received` que nao existe mais.
const numerico = z.object({ n: z.number() });
const emPt = (dado: unknown) => {
  const r = numerico.safeParse(dado, { error: EM_PORTUGUES });
  return r.success ? "" : r.error.issues[0].message;
};
check("campo numerico ausente", emPt({}), "Preencha este campo.");
check("campo numerico null", emPt({ n: null }), "Preencha este campo.");
check("campo numerico NaN", emPt({ n: Number("abc") }), "Informe um número válido.");
check("tipo trocado cai no generico", emPt({ n: "texto" }), "Dados inválidos.");

// E A PRECEDENCIA: mensagem escrita no schema tem de GANHAR do mapa, senao
// todo texto cuidadoso dos schemas vira "Dados inválidos." de uma vez so.
const comMensagemPropria = secaoSchema.safeParse(
  { kind: "metric", reportId: "r1", rows: [{ channel: "", metric: "Alcance", previous: 1, current: 2 }] },
  { error: EM_PORTUGUES },
);
check(
  "mensagem do schema ganha do mapa",
  comMensagemPropria.success ? "" : comMensagemPropria.error.issues[0].message,
  "Toda métrica precisa de um canal.",
);

/* --------------------------- as tres camadas, na ordem certa */

// AS MENSAGENS SAEM EM TRES CAMADAS, e cada uma tem de ganhar da seguinte:
// o texto escrito no schema, depois o mapa do parse (EM_PORTUGUES), depois o
// locale pt-BR configurado em src/lib/zod.ts. Se a ordem inverter, o texto
// cuidadoso dos schemas some atras de uma mensagem generica — e isso nao quebra
// o `tsc` nem o build.
//
// A terceira camada e conferida por AUSENCIA DE INGLES, nao pelo texto exato:
// a traducao e do zod, e prender a frase dele aqui faria um `npm update` de
// correcao quebrar o portao sem nada estar errado. O que importa e que o
// usuario nao leia "Invalid input: expected...".
const semNada = secaoSchema.safeParse({ kind: "metric", rows: [{ channel: "Instagram", metric: "Alcance" }] });
const msgDoLocale = semNada.success ? "" : semNada.error.issues[0].message;
check(
  `o locale pt-BR esta ativo (mensagem padrao nao sai em ingles): ${msgDoLocale}`,
  /^Invalid input|^Too (big|small)|^Unrecognized/.test(msgDoLocale),
  false,
);
check("...e ela nao esta vazia", msgDoLocale.length > 0, true);

// A camada do meio continua por cima da de baixo.
const mesmoCasoComMapa = secaoSchema.safeParse(
  { kind: "metric", rows: [{ channel: "Instagram", metric: "Alcance" }] },
  { error: EM_PORTUGUES },
);
check(
  "o mapa do parse ganha do locale",
  mesmoCasoComMapa.success ? "" : mesmoCasoComMapa.error.issues[0].message,
  "Preencha este campo.",
);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("teto-das-listas: todas as checagens passaram.");
