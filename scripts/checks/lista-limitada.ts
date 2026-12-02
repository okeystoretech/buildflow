// Checagem do teto das listas de schema.
// Rodar com: npx tsx scripts/checks/lista-limitada.ts
//
// O que esta em jogo: no zod 3 o `.max()` de um array e conferido DEPOIS de
// validar cada elemento (CVE-2023-54404), entao o `.max(50)` escrito nos
// schemas nao impedia varredura nenhuma. Medido antes da correcao: 2,5 milhoes
// de itens contra um `.max(50)` custavam 1.514ms e +564MB de heap, num processo
// unico que serve pedidos, financeiro e logistica juntos.
//
// Esta checagem existe para que a correcao nao seja desfeita em silencio: ela
// falha se o custo voltar ao patamar de antes, e falha se qualquer mensagem de
// erro que a tela mostra tiver mudado.
import { z } from "zod";
import { listaLimitada } from "../../src/lib/validations/lista-limitada";
import { createOrderSchema } from "../../src/lib/validations/order";
import { secaoSchema } from "../../src/lib/relatorio-semanal-schemas";
import { atividadeSchema, FORMATOS, PLATAFORMAS } from "../../src/lib/cronograma-schemas";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  if (obtido !== esperado) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${String(esperado)}\n  obtido  =${String(obtido)}`);
  }
}

/* --------------------------------------------- o que a correcao tem de fazer */

const itens = listaLimitada(z.object({ ref: z.string().min(1) }), 50, {
  msgMax: "Máximo de 50 itens.",
});

// O TETO LIMITA DE VERDADE. Uma lista absurda nao pode gerar uma issue por
// elemento: e isso que consumia a memoria. Com o corte em `teto + 1`, o numero
// de issues fica na casa do teto, nunca na casa do payload.
const bomba = Array.from({ length: 300_000 }, () => ({}));
const rb = itens.safeParse(bomba);
const issuesDaBomba = rb.success ? 0 : rb.error.issues.length;
check("lista absurda nao gera uma issue por elemento", issuesDaBomba < 100, true);
check("...e a recusa e a do teto", rb.success ? "" : rb.error.issues.some((i) => i.code === "too_big"), true);

// E tem de ser RAPIDO: o ganho medido e de 1.514ms para ~82ms. O teto de 500ms
// e folgado de proposito (maquina de CI e mais lenta), e ainda assim pega uma
// regressao para o comportamento antigo, que era 3x isso.
const t = Date.now();
itens.safeParse(Array.from({ length: 300_000 }, () => ({})));
const ms = Date.now() - t;
check(`lista absurda resolve em menos de 500ms (levou ${ms}ms)`, ms < 500, true);

/* ----------------------------------- o que precisa seguir funcionando igual */

const ok = itens.safeParse([{ ref: "a" }, { ref: "b" }]);
check("lista legitima passa", ok.success, true);
check("...e os dados chegam intactos", JSON.stringify(ok.success ? ok.data : null), '[{"ref":"a"},{"ref":"b"}]');

// Um a mais que o teto ainda e recusado — o corte em `teto + 1` existe para
// isto. Cortar no teto exato aceitaria a lista grande demais em silencio.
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

// Cronograma: `formats` e o unico com `.min(1)`, e ele precisa sobreviver ao
// preprocess — era o caso que mais facilmente se perderia na troca.
const atividade = (formats: string[], platforms?: string[]) => ({
  title: "Post",
  date: "2026-12-02",
  time: "10:00",
  funnel: "TOFU",
  formats,
  ...(platforms ? { platforms } : {}),
});
check(
  "atividade sem formato nenhum e recusada",
  atividadeSchema.safeParse(atividade([])).success,
  false,
);
const semFormato = atividadeSchema.safeParse(atividade([]));
check(
  "...com a mensagem que a tela mostra",
  semFormato.success ? "" : (semFormato.error.flatten().fieldErrors.formats ?? []).join(""),
  "Escolha ao menos um formato.",
);
check(
  "atividade com 1 formato passa",
  atividadeSchema.safeParse(atividade([FORMATOS[0]])).success,
  true,
);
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

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("lista-limitada: todas as checagens passaram.");
