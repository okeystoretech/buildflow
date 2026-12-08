// Checagem do recorte dos Agendamentos: de quem são as tarefas que a tela mostra.
// Rodar com: npx tsx scripts/checks/agenda-escopo.ts
//
// O QUE ESTÁ EM JOGO: este objeto é o `where` da consulta da agenda. Se o
// `?vendedora=` da URL chegar ao `userId` vindo de quem não é da Gestão, uma
// vendedora passa a ver os compromissos da colega — nomes de lojistas,
// horários e telefones — digitando um id na barra de endereço. A tela esconde
// o seletor dela, mas esconder não é recusar, e esconder é o que uma correção
// futura mais provavelmente vai achar que basta.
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

// --- a vendedora não sai da própria agenda ---------------------------------
check(
  "vendedora sem pedido nenhum: só as dela",
  escopoDaAgenda({ isGestao: false, userId: EU, vendedoraDaQuery: "", marca: null }),
  { userId: EU },
);
// ESTA É A LINHA QUE IMPORTA. Mandar o id da colega na URL não troca o dono.
check(
  "vendedora pedindo a agenda da colega: continua sendo a dela",
  escopoDaAgenda({ isGestao: false, userId: EU, vendedoraDaQuery: COLEGA, marca: null }),
  { userId: EU },
);
// E nem pedindo o vazio ela vê tudo: o vazio é o que a Gestão usa para "todas".
check(
  "vendedora pedindo vazio não vira 'todas'",
  escopoDaAgenda({ isGestao: false, userId: EU, vendedoraDaQuery: "", marca: null }),
  { userId: EU },
);
// Com marca escolhida o dono CONTINUA preso — o filtro só estreita.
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

// --- a marca esconde a tarefa escrita à mão --------------------------------
// `lead: { brand }` numa relação ANULÁVEL só casa linha que TEM candidatura.
// É daqui que sai o combinado "escolher marca some com a tarefa manual": não
// há um `OR` escrito em lugar nenhum, é a semântica do Prisma. Trocar por
// `leadId: { not: null }` + brand daria o mesmo resultado e mais código; trocar
// por um `OR` traria a tarefa manual de volta sem ninguém notar.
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

// --- a lista branca da marca -----------------------------------------------
// O valor vem da URL e desce até um `where`. Fora da lista é "sem filtro", e
// nunca o texto cru: `as WholesaleBrand` mente para o TypeScript, e em runtime
// o Prisma receberia "DROP" como se fosse marca.
check("marca conhecida passa", marcaDaQuery("OKEY"), "OKEY");
check("a outra marca conhecida passa", marcaDaQuery("LOV_CLUB"), "LOV_CLUB");
check("marca inventada vira null", marcaDaQuery("NAO_EXISTE"), null);
check("marca vazia vira null", marcaDaQuery(""), null);
check("marca ausente vira null", marcaDaQuery(undefined), null);
// Minúscula NÃO passa: o enum do Prisma é o que está no banco, e aceitar
// "okey" aqui obrigaria a normalizar em todo chamador futuro.
check("a marca com outra caixa vira null", marcaDaQuery("okey"), null);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("agenda-escopo: todas as checagens passaram.");
