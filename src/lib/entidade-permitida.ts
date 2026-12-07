/**
 * O NOME DA TABELA VINDO DO CLIENTE, e a unica porta por onde ele entra.
 *
 * Sete Server Actions de cadastro (`finance.ts`, `management.ts`) recebem o
 * nome da tabela como parametro para servirem a quatro paineis com um handler
 * so. O tipo `"paymentMethod" | "bank" | ...` nas assinaturas delas nao e
 * defesa nenhuma: TypeScript desaparece na compilacao, e Server Action e um
 * endpoint HTTP cujo nome o navegador da usuaria conhece. Uma conta FINANCEIRO
 * mandava `entity: "user"` e apagava a conta da Gestao (§13.1 de 2026-12-07).
 *
 * POR QUE ESTA FUNCAO DEVOLVE O DELEGATE, e nao um booleano: assim o acesso
 * por nome ao cliente do Prisma acontece AQUI e em nenhum outro lugar da base.
 * Com uma funcao que so responde "pode?", a guarda vira um `if` copiado sete
 * vezes e o acesso continua espalhado — e o oitavo chamador esquece o `if`.
 * Com esta, nao existe caminho do nome ate a tabela que nao passe pela lista.
 *
 * E a razao do unico `as any` que sobra: o cliente do Prisma nao tem tipo que
 * expresse "o delegate de um nome escolhido em tempo de execucao". Ele fica
 * confinado a estas linhas, atras da lista branca, em vez de aparecer em sete
 * actions diante de um valor que ninguem conferiu.
 */
export function delegateDe<T extends string>(
  cliente: unknown,
  entity: unknown,
  permitidas: readonly T[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any | null {
  // A LISTA BRANCA VEM ANTES DO ACESSO, e nao depois. Invertida, um `entity`
  // como "constructor" ou "__proto__" ja teria devolvido uma funcao herdada do
  // prototipo antes de qualquer conferencia.
  //
  // Comparacao por identidade, sem `trim` nem caixa: normalizar aceitaria
  // " Bank" como "bank" e alargaria a lista sem ninguem decidir isso.
  if (typeof entity !== "string") return null;
  if (!(permitidas as readonly string[]).includes(entity)) return null;

  if (typeof cliente !== "object" || cliente === null) return null;
  // `Object.hasOwn` e nao `in`: a lista branca ja barra os nomes herdados, e
  // esta linha garante que a tabela e PROPRIA do cliente — dois cintos na
  // mesma cadeira, porque o preco de errar aqui e um `delete` arbitrario.
  if (!Object.hasOwn(cliente, entity)) return null;

  const delegate = (cliente as Record<string, unknown>)[entity];
  // Nome na lista mas sem delegate atras: recusa, em vez de devolver
  // `undefined` e deixar a action estourar "cannot read property delete of
  // undefined" — um 500 onde cabia uma recusa legivel.
  if (delegate === undefined || delegate === null) return null;
  return delegate;
}
