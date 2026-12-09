// De quem são as tarefas que a agenda mostra.
// Rodar com: npx tsx scripts/checks/agenda-escopo.ts
//
// Isto aqui vira o where da consulta. Se o ?vendedora= da URL conseguir virar
// userId na mão de quem não é da Gestão, a vendedora lê a agenda da colega
// inteira (nome de lojista, horário, telefone) só digitando um id na barra de
// endereço. A tela esconde o seletor, e esconder é o que a próxima correção vai
// achar que basta. Por isso a trava é testada aqui e não confiada ao HTML.
import { escopoDaAgenda, marcaDaQuery } from "../../src/lib/agenda-escopo";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

const EU = "user-eu";
const COLEGA = "user-colega";

// --- a vendedora não sai da agenda dela ------------------------------------
check(
  "vendedora sem pedido nenhum: só as dela",
  escopoDaAgenda({ isGestao: false, userId: EU, vendedoraDaQuery: "", marca: null }),
  { userId: EU },
);
// Se só uma linha deste arquivo pudesse existir, seria esta.
check(
  "vendedora pedindo a agenda da colega: continua sendo a dela",
  escopoDaAgenda({ isGestao: false, userId: EU, vendedoraDaQuery: COLEGA, marca: null }),
  { userId: EU },
);
// Nem o vazio ajuda: vazio é o "todas" da Gestão, não um curinga.
check(
  "vendedora pedindo vazio não vira 'todas'",
  escopoDaAgenda({ isGestao: false, userId: EU, vendedoraDaQuery: "", marca: null }),
  { userId: EU },
);
// Filtro de marca estreita, nunca afrouxa. O dono continua preso.
check(
  "o filtro de marca não afrouxa o dono",
  escopoDaAgenda({ isGestao: false, userId: EU, vendedoraDaQuery: COLEGA, marca: "OKEY" }),
  { userId: EU, lead: { brand: "OKEY" } },
);

// --- a Gestão vê todas, ou uma ---------------------------------------------
check(
  "Gestão sem escolha: sem filtro de dono",
  escopoDaAgenda({ isGestao: true, userId: EU, vendedoraDaQuery: "", marca: null }),
  {},
);
check(
  "Gestão escolhendo uma vendedora: a agenda dela",
  escopoDaAgenda({ isGestao: true, userId: EU, vendedoraDaQuery: COLEGA, marca: null }),
  { userId: COLEGA },
);

// --- marca some com a tarefa escrita à mão ---------------------------------
// Não procure o OR, não existe. lead: { brand } em relação anulável só casa
// quem tem candidatura, e é de graça. Dá para escrever leadId: { not: null }
// mais brand e chegar no mesmo lugar com o dobro de código; e dá para alguém
// "consertar" isso com um OR e trazer a tarefa manual de volta sem perceber.
// Daí estes dois checks.
check(
  "marca vira filtro na relação, e é isso que esconde a tarefa manual",
  escopoDaAgenda({ isGestao: true, userId: EU, vendedoraDaQuery: "", marca: "LOV_CLUB" }),
  { lead: { brand: "LOV_CLUB" } },
);
check(
  "sem marca não entra filtro de relação nenhum",
  escopoDaAgenda({ isGestao: true, userId: EU, vendedoraDaQuery: "", marca: null }),
  {},
);

// --- a lista branca -------------------------------------------------------
// Vem da URL e termina num where. Fora da lista vira "sem filtro" e ponto.
// O as WholesaleBrand mente pro TypeScript e em runtime o Prisma engole
// "DROP" achando que é nome de marca.
check("marca conhecida passa", marcaDaQuery("OKEY"), "OKEY");
check("a outra marca conhecida passa", marcaDaQuery("LOV_CLUB"), "LOV_CLUB");
check("marca inventada vira null", marcaDaQuery("NAO_EXISTE"), null);
check("marca vazia vira null", marcaDaQuery(""), null);
check("marca ausente vira null", marcaDaQuery(undefined), null);
// Minúscula não passa. O enum é o que está no banco; aceitar "okey" aqui
// significaria normalizar em todo chamador novo, para sempre.
check("a marca com outra caixa vira null", marcaDaQuery("okey"), null);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("agenda-escopo: todas as checagens passaram.");
