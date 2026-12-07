/**
 * Checagem da lista branca do nome da tabela.
 *
 * Sete Server Actions recebiam o NOME DA TABELA do cliente e faziam
 * `(prisma as any)[entity]` sem conferir nada em tempo de execucao. O tipo
 * `"paymentMethod" | "bank" | ...` desaparece na compilacao, e Server Action e
 * um endpoint: uma conta FINANCEIRO mandava `entity: "user"` e apagava a conta
 * da Gestao. Ver §13.1 de 2026-12-07.
 *
 * O CLIENTE AQUI E FALSO, e e isso que torna a checagem verdadeira: ele tem
 * `user`, `order` e `wholesaleLead` dentro. Se a guarda fosse frouxa, estes
 * casos devolveriam o delegate em vez de `null` — com um falso que so tem as
 * tabelas permitidas, um `delegateDe` sem lista branca nenhuma passaria.
 *
 * Rode com: npx tsx scripts/checks/entidade-permitida.ts
 */
import { delegateDe } from "../../src/lib/entidade-permitida";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  console.log(`${ok ? "ok" : "FALHOU"} ${nome}`);
  if (!ok) {
    falhas++;
    console.log(`  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

const PERMITIDAS = ["paymentMethod", "bank", "paymentStatusOption"] as const;

// O falso carrega as tabelas PROIBIDAS de proposito — ver o cabecalho.
const falso: Record<string, unknown> = {
  paymentMethod: "A",
  bank: "B",
  paymentStatusOption: "C",
  user: "U",
  order: "O",
  wholesaleLead: "W",
};

// --- o caminho feliz -------------------------------------------------------
check("entidade da lista devolve o delegate", delegateDe(falso, "bank", PERMITIDAS), "B");
check("a primeira da lista", delegateDe(falso, "paymentMethod", PERMITIDAS), "A");
check("a ultima da lista", delegateDe(falso, "paymentStatusOption", PERMITIDAS), "C");

// --- o defeito da §13.1, caso por caso -------------------------------------
// Estas tres existem no cliente real. Era por elas que o `delete` arbitrario
// passava, e e por isso que elas estao no falso.
check("user recusa mesmo existindo no cliente", delegateDe(falso, "user", PERMITIDAS), null);
check("order recusa mesmo existindo no cliente", delegateDe(falso, "order", PERMITIDAS), null);
check("wholesaleLead recusa (carrega CASCADE para DailyTask)", delegateDe(falso, "wholesaleLead", PERMITIDAS), null);

// --- nao-texto nao pode estourar -------------------------------------------
// O que chega e o que o navegador mandou. Um `throw` aqui viraria 500 numa
// tela de cadastro em vez de uma recusa legivel.
check("numero recusa", delegateDe(falso, 1, PERMITIDAS), null);
check("objeto recusa", delegateDe(falso, {}, PERMITIDAS), null);
check("array recusa", delegateDe(falso, ["bank"], PERMITIDAS), null);
check("null recusa", delegateDe(falso, null, PERMITIDAS), null);
check("undefined recusa", delegateDe(falso, undefined, PERMITIDAS), null);
check("string vazia recusa", delegateDe(falso, "", PERMITIDAS), null);
check("booleano recusa", delegateDe(falso, true, PERMITIDAS), null);

// --- as fronteiras que abrem a lista sem ninguem perceber ------------------
// Nao normaliza: aceitar variacao de caixa seria alargar a lista em silencio.
check("caixa diferente recusa", delegateDe(falso, "Bank", PERMITIDAS), null);
check("espaco em volta recusa", delegateDe(falso, " bank", PERMITIDAS), null);
// Nomes que TODO objeto JavaScript herda. Sem a lista branca antes do acesso,
// o indice devolveria uma funcao do prototipo em vez de `undefined`.
check("constructor recusa", delegateDe(falso, "constructor", PERMITIDAS), null);
check("__proto__ recusa", delegateDe(falso, "__proto__", PERMITIDAS), null);
check("toString recusa", delegateDe(falso, "toString", PERMITIDAS), null);
check("lista vazia recusa tudo", delegateDe(falso, "bank", [] as readonly string[]), null);

// Na lista e AUSENTE no cliente: recusa em vez de devolver `undefined`, que
// la na action viraria "cannot read property delete of undefined" — um 500 em
// vez de uma recusa.
check("na lista e ausente no cliente recusa", delegateDe({}, "bank", PERMITIDAS), null);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("\nok — a lista branca do nome da tabela.");
