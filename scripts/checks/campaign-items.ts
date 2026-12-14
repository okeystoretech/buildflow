// Checagem das regras dos ITENS DE CAMPANHA (CRUD do Histórico de Vendas).
// Rodar com: npx tsx scripts/checks/campaign-items.ts
//
// O que esta em jogo: o valor e a quantidade destes itens sao a pontuacao do
// Ranking > Performance na Campanha. Item aceito sem referencia, com quantidade
// zero ou com valor fora da faixa entra direto na disputa entre vendedoras; e
// agregado derivado errado (campaignId/itemCount) faz o Rank discordar da tela
// que o alimenta.
import {
  normalizeCampaignItem,
  aggregateCampaignFields,
  pecasDaCampanha,
  pedidosDaCampanha,
  sumCampaignValue,
  campaignItemAuditNote,
  MAX_REFERENCE_LENGTH,
  MAX_ITEM_QUANTITY,
  MAX_ITEM_VALUE,
} from "../../src/lib/campaign-items";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}
function checkErro(nome: string, res: ReturnType<typeof normalizeCampaignItem>) {
  if (res.ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=recusa\n  obtido  =aceito ${JSON.stringify(res.item)}`);
  }
}

const base = { campaignId: "camp1", reference: "REF-102", quantity: 2, value: 150.5 };

// --- o caminho feliz ---
check("item valido", normalizeCampaignItem(base), { ok: true, item: base });
check(
  "referencia normalizada (espacos colapsados e aparados)",
  normalizeCampaignItem({ ...base, reference: "  REF   102  " }),
  { ok: true, item: { ...base, reference: "REF 102" } },
);
check(
  "valor arredondado para centavos",
  normalizeCampaignItem({ ...base, value: 10.005 }),
  { ok: true, item: { ...base, value: 10.01 } },
);
check(
  "valor zero e aceito (peca de campanha sem valor lancado)",
  normalizeCampaignItem({ ...base, value: 0 }),
  { ok: true, item: { ...base, value: 0 } },
);
check(
  "valor como string (vem de input text)",
  normalizeCampaignItem({ ...base, value: "150.50" }),
  { ok: true, item: base },
);

// --- o que NAO pode entrar ---
checkErro("sem campanha", normalizeCampaignItem({ ...base, campaignId: "" }));
checkErro("campanha so com espacos", normalizeCampaignItem({ ...base, campaignId: "   " }));
checkErro("sem referencia", normalizeCampaignItem({ ...base, reference: "" }));
checkErro("referencia so com espacos", normalizeCampaignItem({ ...base, reference: "   " }));
checkErro(
  "referencia acima do limite",
  normalizeCampaignItem({ ...base, reference: "R".repeat(MAX_REFERENCE_LENGTH + 1) }),
);
checkErro("quantidade zero", normalizeCampaignItem({ ...base, quantity: 0 }));
checkErro("quantidade negativa", normalizeCampaignItem({ ...base, quantity: -3 }));
checkErro("quantidade fracionaria", normalizeCampaignItem({ ...base, quantity: 1.5 }));
checkErro("quantidade nao numerica", normalizeCampaignItem({ ...base, quantity: "duas" }));
checkErro(
  "quantidade acima do limite",
  normalizeCampaignItem({ ...base, quantity: MAX_ITEM_QUANTITY + 1 }),
);
checkErro("valor negativo", normalizeCampaignItem({ ...base, value: -1 }));
checkErro("valor nao numerico", normalizeCampaignItem({ ...base, value: "abc" }));
checkErro("valor acima do limite", normalizeCampaignItem({ ...base, value: MAX_ITEM_VALUE + 1 }));

// --- limites exatos: o teto E aceito, o passo alem nao ---
check(
  "referencia no limite exato",
  normalizeCampaignItem({ ...base, reference: "R".repeat(MAX_REFERENCE_LENGTH) }).ok,
  true,
);
check(
  "quantidade no limite exato",
  normalizeCampaignItem({ ...base, quantity: MAX_ITEM_QUANTITY }).ok,
  true,
);
check("valor no limite exato", normalizeCampaignItem({ ...base, value: MAX_ITEM_VALUE }).ok, true);

// --- agregados legados do pedido (campaignId / itemCount) ---
check("agregado de lista vazia", aggregateCampaignFields([]), { campaignId: null, itemCount: 0 });
check(
  "agregado usa a campanha do PRIMEIRO item e soma as quantidades",
  aggregateCampaignFields([
    { campaignId: "camp1", quantity: 2 },
    { campaignId: "camp2", quantity: 3 },
  ]),
  { campaignId: "camp1", itemCount: 5 },
);
check(
  "agregado de um unico item",
  aggregateCampaignFields([{ campaignId: "camp9", quantity: 7 }]),
  { campaignId: "camp9", itemCount: 7 },
);

// --- soma de valores: centavos por dentro, sem erro de ponto flutuante ---
check("soma vazia", sumCampaignValue([]), 0);
check("soma exata de centavos", sumCampaignValue([{ value: 0.1 }, { value: 0.2 }]), 0.3);
check(
  "soma de tres itens",
  sumCampaignValue([{ value: 150.5 }, { value: 49.5 }, { value: 100 }]),
  300,
);

// --- nota de auditoria ---
// O Intl separa "R$" do numero com espaco INSEPARAVEL (U+00A0), nao com espaco
// comum. As notas vao gravadas assim no historico do pedido; se a expectativa
// usasse espaco comum, a checagem falharia por um caractere invisivel.
const NB = " ";
const item = { campaignName: "Setembro", reference: "REF-102", quantity: 2, value: 150.5 };
check(
  "nota de adicao",
  campaignItemAuditNote("add", item),
  `Item de campanha adicionado: REF-102 x2 — R$${NB}150,50 (Setembro)`,
);
check(
  "nota de exclusao",
  campaignItemAuditNote("remove", item),
  `Item de campanha excluído: REF-102 x2 — R$${NB}150,50 (Setembro)`,
);
check(
  "nota de edicao lista so o que mudou",
  campaignItemAuditNote("update", { ...item, quantity: 5 }, item),
  "Item de campanha editado (REF-102): quantidade 2 -> 5",
);
check(
  "nota de edicao com varias mudancas",
  campaignItemAuditNote("update", { ...item, quantity: 5, value: 200 }, item),
  `Item de campanha editado (REF-102): quantidade 2 -> 5; valor R$${NB}150,50 -> R$${NB}200,00`,
);
check(
  "nota de edicao que nao mudou nada descreve o item",
  campaignItemAuditNote("update", item, item),
  `Item de campanha editado: REF-102 x2 — R$${NB}150,50 (Setembro)`,
);
check(
  "nota de edicao ignora diferenca abaixo do centavo",
  campaignItemAuditNote("update", { ...item, value: 150.504 }, item),
  `Item de campanha editado: REF-102 x2 — R$${NB}150,50 (Setembro)`,
);
check(
  "nota de edicao registra a troca de campanha",
  campaignItemAuditNote("update", { ...item, campaignName: "Outubro" }, item),
  "Item de campanha editado (REF-102): campanha Setembro -> Outubro",
);

// --- pecasDaCampanha: o recorte por campanha dentro de um pedido ---
// Esta e a conta que o Dashboard errava. `itemCount` soma os itens de TODAS as
// campanhas do pedido e o pedido e carimbado com a campanha do primeiro item,
// entao a campanha do primeiro item recebia as pecas das outras e as outras
// ficavam sem elas. O Relatorio de Campanha, que sempre contou item a item,
// discordava do painel na mesma venda.
const pedidoMisto = {
  itemCount: 67, // o que o par legado grava: 42 + 25, de duas campanhas
  campaignItems: [
    { campaignId: "pg30", quantity: 40 },
    { campaignId: "outra", quantity: 25 },
    { campaignId: "pg30", quantity: 2 },
  ],
};
check("pedido misto conta so as pecas da campanha pedida", pecasDaCampanha(pedidoMisto, "pg30"), 42);
check("pedido misto nao esconde as pecas da outra campanha", pecasDaCampanha(pedidoMisto, "outra"), 25);
// A soma por campanha tem de fechar com o itemCount: nenhuma peca pode sumir
// nem ser contada duas vezes quando o painel soma todas as campanhas.
check(
  "a soma das campanhas fecha com o itemCount",
  pecasDaCampanha(pedidoMisto, "pg30") + pecasDaCampanha(pedidoMisto, "outra"),
  pedidoMisto.itemCount,
);
check(
  "campanha sem item no pedido nao herda peca alheia",
  pecasDaCampanha(pedidoMisto, "terceira"),
  0,
);
check(
  "pedido de uma campanha so bate com o itemCount",
  pecasDaCampanha({ itemCount: 5, campaignItems: [{ campaignId: "pg30", quantity: 5 }] }, "pg30"),
  5,
);
// Pedido antigo, anterior aos CampaignItem: o itemCount e a unica fonte que
// existe, e ali nao ha mistura possivel.
check("pedido legado sem itens cai no itemCount", pecasDaCampanha({ itemCount: 9 }, "pg30"), 9);
check("pedido legado com lista vazia cai no itemCount", pecasDaCampanha({ itemCount: 9, campaignItems: [] }, "pg30"), 9);
check("pedido sem campanha nenhuma conta zero", pecasDaCampanha({ itemCount: null, campaignItems: [] }, "pg30"), 0);

// --- pedidosDaCampanha: QUAIS pedidos entram na campanha ---
// A armadilha gemea, e a mais silenciosa. Contar as pecas certas nao adianta se
// a campanha nem enxerga o pedido: o painel buscava pela relacao
// Campaign.orders, que e o Order.campaignId, e so a campanha do PRIMEIRO item
// via o pedido misto. Corrigir so a contagem fez a peca sumir em vez de ficar
// no lugar errado — pior, porque some sem contradizer nenhuma outra tela.
const misto = {
  id: "misto",
  campaignId: "pg30", // o carimbo: campanha do primeiro item
  campaignItems: [{ campaignId: "pg30" }, { campaignId: "outra" }, { campaignId: "pg30" }],
};
const soPg30 = { id: "soPg30", campaignId: "pg30", campaignItems: [{ campaignId: "pg30" }] };
const legado = { id: "legado", campaignId: "pg30", campaignItems: [] };
const semCampanha = { id: "semCampanha", campaignId: null, campaignItems: [] };
const universo = [misto, soPg30, legado, semCampanha];

const ids = (campaignId: string) => pedidosDaCampanha(universo, campaignId).map((o) => o.id);

check("a campanha do carimbo pega o pedido misto", ids("pg30"), ["misto", "soPg30", "legado"]);
// O assert que faltava: antes, este dava [] e as pecas da OUTRA sumiam.
check("a campanha SEM o carimbo tambem pega o pedido misto", ids("outra"), ["misto"]);
check("campanha sem item nenhum no mes nao pega nada", ids("terceira"), []);
// Pedido legado: o carimbo e a unica fonte, e so responde por quem carimbou.
check("o legado entra pelo carimbo", pedidosDaCampanha([legado], "pg30").map((o) => o.id), ["legado"]);
check("o legado nao entra em outra campanha", pedidosDaCampanha([legado], "outra"), []);
// Pedido COM itens ignora o carimbo: se o carimbo apontasse para uma campanha
// sem item no pedido (dado torto), seguir o carimbo creditaria peca zero a ela
// e esconderia as peças de quem as tem.
check(
  "pedido com itens ignora o carimbo divergente",
  pedidosDaCampanha([{ id: "torto", campaignId: "pg30", campaignItems: [{ campaignId: "outra" }] }], "pg30"),
  [],
);
check("pedido fora de campanha nao entra em nenhuma", ids("pg30").includes("semCampanha"), false);

if (falhas > 0) {
  console.log(`
${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("Itens de campanha: todas as checagens passaram.");
