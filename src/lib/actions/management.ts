"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireRoleAction, hashPassword } from "@/lib/auth";
import { actionOk, actionError, type ActionResult } from "@/types/action";
import { delegateDe } from "@/lib/entidade-permitida";
import { deleteUploadedFile } from "@/lib/image";
import { normalizePhone, isValidPhone } from "@/lib/phone";
import type { Role, PaymentDisposition, SalesModel, OrderStatus } from "@prisma/client";

/**
 * Entidades simples com apenas "name" — e a lista que o runtime confere.
 *
 * O tipo sai DESTE array. Escrito a mao, como estava, ele era so do compilador:
 * as quatro actions abaixo faziam `(prisma as any)[entity]` sem conferir nada
 * em tempo de execucao. Ver `delegateDe` e §13.2 de 2026-12-07.
 */
const SIMPLE_ENTITIES = ["store", "orderType", "shippingMethod", "paymentMethod", "bank"] as const;
type SimpleEntity = (typeof SIMPLE_ENTITIES)[number];

/**
 * Desativar e excluir alcancam duas tabelas a mais que criar e renomear.
 *
 * `operation` e renomeada por `renameOperation` (tem codigo e nome, campos
 * separados) e `paymentStatusOption` e criada por `finCreatePaymentStatus`
 * (tem `disposition`) — nenhuma das duas cabe no caminho generico de criar e
 * renomear, mas as duas se desativam e se excluem como qualquer cadastro.
 */
const SIMPLE_ENTITIES_EXTRA = [...SIMPLE_ENTITIES, "operation", "paymentStatusOption"] as const;

const CADASTRO_INVALIDO = "Cadastro inválido.";

export async function createSimple(
  entity: SimpleEntity,
  name: string,
): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    // PERMISSAO -> LISTA BRANCA -> REGRA DE NEGOCIO, sempre nesta ordem.
    const tabela = delegateDe(prisma, entity, SIMPLE_ENTITIES);
    if (!tabela) return actionError(CADASTRO_INVALIDO);
    if (!name.trim()) return actionError("Nome obrigatorio.");
    await tabela.create({ data: { name: name.trim() } });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao criar.");
  }
}

export async function toggleSimple(
  entity: (typeof SIMPLE_ENTITIES_EXTRA)[number],
  id: string,
  active: boolean,
): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    const tabela = delegateDe(prisma, entity, SIMPLE_ENTITIES_EXTRA);
    if (!tabela) return actionError(CADASTRO_INVALIDO);
    await tabela.update({ where: { id }, data: { active } });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao atualizar.");
  }
}

// Renomeia entidade simples (e operacao via campos separados em outra action).
export async function renameSimple(
  entity: SimpleEntity,
  id: string,
  name: string,
): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    const tabela = delegateDe(prisma, entity, SIMPLE_ENTITIES);
    if (!tabela) return actionError(CADASTRO_INVALIDO);
    if (!name.trim()) return actionError("Nome obrigatório.");
    await tabela.update({ where: { id }, data: { name: name.trim() } });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao renomear.");
  }
}

// Exclui entidade simples (bloqueia se houver pedidos vinculados, quando aplicavel).
export async function deleteSimple(
  entity: (typeof SIMPLE_ENTITIES_EXTRA)[number],
  id: string,
): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    // ANTES do mapa `fk`: com um `entity` desconhecido, `fk[entity]` vinha
    // `undefined`, o `if` abaixo era pulado inteiro e o `delete` seguia direto.
    // Era esse `undefined` o furo, nao o mapa.
    const tabela = delegateDe(prisma, entity, SIMPLE_ENTITIES_EXTRA);
    if (!tabela) return actionError(CADASTRO_INVALIDO);
    // checa vinculo com pedidos para entidades que o possuem
    const fk: Record<string, string | null> = {
      store: "storeId", orderType: "orderTypeId", operation: "operationId",
      shippingMethod: "shippingMethodId", paymentMethod: "paymentMethodId",
      paymentStatusOption: "paymentStatusId", bank: null,
    };
    const field = fk[entity];
    if (field) {
      const count = await prisma.order.count({ where: { [field]: id } as any });
      if (count > 0) return actionError(`Não é possível excluir: ${count} pedido(s) vinculado(s). Desative em vez de excluir.`);
    }
    await tabela.delete({ where: { id } });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao excluir.");
  }
}

export async function renameOperation(
  id: string,
  code: string,
  name: string,
): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    if (!code.trim() || !name.trim()) return actionError("Código e nome obrigatórios.");
    await prisma.operation.update({ where: { id }, data: { code: code.trim(), name: name.trim() } });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao editar operação.");
  }
}

export async function createOperation(args: {
  code: string;
  name: string;
}): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    if (!args.code.trim() || !args.name.trim()) return actionError("Código e nome obrigatórios.");
    await prisma.operation.create({ data: { code: args.code.trim(), name: args.name.trim() } });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao criar operação.");
  }
}

export async function createPaymentStatus(args: {
  name: string;
  disposition: PaymentDisposition;
}): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    if (!args.name.trim()) return actionError("Nome obrigatório.");
    await prisma.paymentStatusOption.create({
      data: { name: args.name.trim(), disposition: args.disposition },
    });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao criar status.");
  }
}

/**
 * Resolve o telefone que vai para o banco.
 *
 * Espelha a regra do pixKey: so o MOTORISTA tem telefone hoje, entao nos
 * demais perfis grava null (inclusive limpando um valor antigo, caso o perfil
 * do usuario tenha mudado). Vazio tambem vira null; preenchido e invalido
 * derruba a operacao em vez de gravar um numero que ninguem conseguiria usar.
 *
 * Retorna { error } quando invalido — quem chama devolve como actionError.
 */
function resolvePhone(role: Role, raw: string | null | undefined): { value: string | null } | { error: string } {
  if (role !== "MOTORISTA") return { value: null };
  const digitos = normalizePhone(raw ?? "");
  if (digitos === "") return { value: null };
  if (!isValidPhone(digitos)) {
    return { error: "Telefone inválido. Informe DDD + número (ex.: (11) 98888-7777)." };
  }
  return { value: digitos };
}

/**
 * A LOJA DE ORIGEM PRINCIPAL, resolvida uma vez para criar e editar.
 *
 * Existe porque `originStores` e uma relacao N-N: ela diz QUAIS lojas a pessoa
 * opera, nunca em que ordem. A apuracao da meta por loja precisa de UMA
 * ("apenas a primeira loja de origem", 13/11/2026), e a segunda loja segue
 * servindo so ao acompanhamento de pedidos.
 *
 * Com UMA loja nao ha escolha a fazer — ela E a principal, e perguntar seria
 * um campo obrigatorio com uma opcao. Com DUAS, o sistema NAO escolhe: um
 * palpite aqui joga o faturamento da vendedora na loja errada e nada quebra
 * para avisar.
 */
function resolvePrimaryStore(
  role: Role,
  originStoreIds: string[],
  primaryOriginStoreId?: string | null,
): { value: string | null } | { error: string } {
  if (role !== "VENDAS" || originStoreIds.length === 0) return { value: null };
  if (originStoreIds.length === 1) return { value: originStoreIds[0] };
  const escolhida = primaryOriginStoreId?.trim() || "";
  if (!escolhida) {
    return { error: "Marque qual das Lojas de Origem é a principal (a que responde pela meta)." };
  }
  if (!originStoreIds.includes(escolhida)) {
    return { error: "A Loja de Origem principal precisa ser uma das lojas selecionadas." };
  }
  return { value: escolhida };
}

export async function createUser(args: {
  name: string;
  email: string;
  password: string;
  role: Role;
  salesModel?: SalesModel | null;
  originStoreIds?: string[];
  // Qual das Lojas de Origem responde pela META (ver resolvePrimaryStore).
  primaryOriginStoreId?: string | null;
  // Chave PIX — só para MOTORISTA (ignorada nos demais perfis).
  pixKey?: string | null;
  // Telefone — só para MOTORISTA (ignorado nos demais perfis).
  phone?: string | null;
}): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    if (!args.name.trim() || !args.email.trim() || args.password.length < 6) {
      return actionError("Preencha nome, e-mail e senha (mín. 6 caracteres).");
    }
    // Vendedor obrigatoriamente tem modelo de venda (Varejo/Atacado).
    if (args.role === "VENDAS" && !args.salesModel) {
      return actionError("Selecione o Modelo de Venda (Varejo ou Atacado) para o vendedor.");
    }
    // Lojas de Origem: apenas para VENDAS, no maximo 2 (doc 3.1).
    const originStoreIds = args.role === "VENDAS" ? (args.originStoreIds ?? []) : [];
    if (originStoreIds.length > 2) {
      return actionError("Selecione no máximo 2 Lojas de Origem.");
    }
    // Unicidade do login SEM diferenciar maiusculas/minusculas: o login e
    // resolvido de forma case-insensitive, entao "Livia#BF" e "livia#bf" nao
    // podem coexistir (tornariam o login ambiguo).
    const exists = await prisma.user.findFirst({
      where: { email: { equals: args.email.trim(), mode: "insensitive" } },
    });
    if (exists) return actionError("Já existe usuário com este login.");
    const phone = resolvePhone(args.role, args.phone);
    if ("error" in phone) return actionError(phone.error);
    const principal = resolvePrimaryStore(args.role, originStoreIds, args.primaryOriginStoreId);
    if ("error" in principal) return actionError(principal.error);
    await prisma.user.create({
      data: {
        name: args.name.trim(),
        email: args.email.trim(),
        password: await hashPassword(args.password),
        role: args.role,
        salesModel: args.role === "VENDAS" ? args.salesModel : null,
        // PIX apenas para MOTORISTA; nos demais perfis grava null.
        pixKey: args.role === "MOTORISTA" ? (args.pixKey?.trim() || null) : null,
        // Telefone apenas para MOTORISTA, normalizado (so digitos).
        phone: phone.value,
        originStores: originStoreIds.length
          ? { connect: originStoreIds.map((id) => ({ id })) }
          : undefined,
        primaryOriginStoreId: principal.value,
      },
    });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao criar usuário.");
  }
}

/**
 * Edita um usuario existente (Gestao).
 * A SENHA e opcional: se vier vazia, a senha atual e mantida.
 */
export async function updateUser(args: {
  id: string;
  name: string;
  email: string;
  password?: string; // vazio/undefined = nao altera
  role: Role;
  salesModel?: SalesModel | null;
  originStoreIds?: string[];
  // Qual das Lojas de Origem responde pela META (ver resolvePrimaryStore).
  primaryOriginStoreId?: string | null;
  // Chave PIX — só para MOTORISTA (ignorada nos demais perfis).
  pixKey?: string | null;
  // Telefone — só para MOTORISTA (ignorado nos demais perfis).
  phone?: string | null;
}): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);

    const user = await prisma.user.findUnique({ where: { id: args.id } });
    if (!user) return actionError("Usuário não encontrado.");

    if (!args.name.trim() || !args.email.trim()) {
      return actionError("Preencha nome e usuário.");
    }
    // Se informou senha nova, ela precisa ter o tamanho minimo.
    const novaSenha = args.password?.trim();
    if (novaSenha && novaSenha.length < 6) {
      return actionError("A nova senha deve ter no mínimo 6 caracteres.");
    }
    // Vendedor obrigatoriamente tem modelo de venda (Varejo/Atacado).
    if (args.role === "VENDAS" && !args.salesModel) {
      return actionError("Selecione o Modelo de Venda (Varejo ou Atacado) para o vendedor.");
    }
    // Lojas de Origem: apenas para VENDAS, no maximo 2 (doc 3.1).
    // "set" substitui todas as associacoes; para nao-VENDAS zera.
    const originStoreIds = args.role === "VENDAS" ? (args.originStoreIds ?? []) : [];
    if (originStoreIds.length > 2) {
      return actionError("Selecione no máximo 2 Lojas de Origem.");
    }

    // O login (email) deve continuar unico.
    // Comparacao case-insensitive (o login e resolvido sem diferenciar caixa).
    const email = args.email.trim();
    if (email.toLowerCase() !== user.email.toLowerCase()) {
      const exists = await prisma.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
      });
      if (exists) return actionError("Já existe usuário com este login.");
    }

    // Trocar PAPEL ou SENHA precisa derrubar as sessões já emitidas. O JWT vale
    // 7 dias, entao sem o incremento um rebaixamento de perfil nao teria efeito
    // ate o token expirar, e uma troca de senha por suspeita de invasao nao
    // expulsaria quem estivesse com o cookie. Mesma mecanica do toggleUser.
    const revogarSessoes = args.role !== user.role || Boolean(novaSenha);

    const phone = resolvePhone(args.role, args.phone);
    if ("error" in phone) return actionError(phone.error);
    const principal = resolvePrimaryStore(args.role, originStoreIds, args.primaryOriginStoreId);
    if ("error" in principal) return actionError(principal.error);

    await prisma.user.update({
      where: { id: args.id },
      data: {
        name: args.name.trim(),
        email,
        role: args.role,
        salesModel: args.role === "VENDAS" ? args.salesModel : null,
        // PIX apenas para MOTORISTA; nos demais perfis limpa (null).
        pixKey: args.role === "MOTORISTA" ? (args.pixKey?.trim() || null) : null,
        // Telefone apenas para MOTORISTA, normalizado (so digitos).
        phone: phone.value,
        // Substitui todas as Lojas de Origem atreladas (set).
        originStores: { set: originStoreIds.map((id) => ({ id })) },
        // Reescrito SEMPRE: tirar a loja principal da selecao tem de limpar o
        // vinculo, senao a vendedora seguiria apurando numa loja que ela nao
        // opera mais.
        primaryOriginStoreId: principal.value,
        // Só regrava a senha quando uma nova foi informada.
        ...(novaSenha ? { password: await hashPassword(novaSenha) } : {}),
        ...(revogarSessoes ? { tokenVersion: { increment: 1 } } : {}),
      },
    });

    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao editar usuário.");
  }
}

export async function toggleUser(id: string, active: boolean): Promise<ActionResult<void>> {  try {
    await requireRoleAction(["GESTAO"]);
    // Ao DESATIVAR, também incrementa tokenVersion: derruba na hora qualquer
    // sessão ativa do usuário (o JWT emitido deixa de casar com o banco).
    await prisma.user.update({
      where: { id },
      data: active ? { active } : { active, tokenVersion: { increment: 1 } },
    });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao atualizar usuário.");
  }
}

export async function deleteUser(id: string): Promise<ActionResult<void>> {
  try {
    const session = await requireRoleAction(["GESTAO"]);
    if (session.userId === id) return actionError("Você não pode excluir o próprio usuário.");
    const orders = await prisma.order.count({ where: { sellerId: id } });
    const deliveries = await prisma.delivery.count({ where: { driverId: id } });
    if (orders > 0 || deliveries > 0) {
      return actionError("Usuário tem pedidos/entregas vinculados. Desative em vez de excluir.");
    }
    // Os caminhos dos vídeos de apresentação, LIDOS ANTES: a linha de
    // `WholesaleVideo` cai por cascade junto com o usuário, e depois dela o
    // caminho do arquivo não existe em lugar nenhum — o vídeo ficaria órfão no
    // volume para sempre, sem nenhuma consulta que o mostre.
    const videos = await prisma.wholesaleVideo.findMany({
      where: { userId: id },
      select: { path: true },
    });

    // Notification tem RESTRICT no banco; apaga as do usuário antes de excluí-lo.
    // SalesGoal cai por cascade automaticamente.
    await prisma.$transaction(async (tx) => {
      await tx.notification.deleteMany({ where: { userId: id } });
      await tx.user.delete({ where: { id } });
    });

    // DEPOIS do commit: a exclusão já foi pedida e feita, e falha de disco não
    // pode transformá-la num erro que sugere que o usuário continua lá. Sem
    // `.catch` porque `deleteUploadedFile` já não rejeita nunca — um `.catch`
    // aqui faria o próximo leitor achar que ela rejeita, e espalhar o dele.
    for (const v of videos) {
      await deleteUploadedFile(v.path);
    }

    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao excluir usuário.");
  }
}

// ===========================================================================
// PRAZOS POR ETAPA (Gestao > Etapas)
// ===========================================================================

/**
 * Define (ou atualiza) o tempo limite em MINUTOS de um status do fluxo.
 * Usado para colorir os cards por tempo de permanência (aviso/alerta).
 * limitMinutes = 0 desliga o alerta daquele status.
 */
export async function setStageTimeLimit(args: {
  status: OrderStatus;
  limitMinutes: number;
}): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    const minutes = Number.isFinite(args.limitMinutes) ? Math.max(0, Math.floor(args.limitMinutes)) : 0;
    await prisma.stageTimeLimit.upsert({
      where: { status: args.status },
      update: { limitMinutes: minutes },
      create: { status: args.status, limitMinutes: minutes },
    });
    revalidatePath("/gestao");
    revalidatePath("/fluxo");
    revalidatePath("/logistica");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao salvar prazo da etapa.");
  }
}

// ===========================================================================
// LOJA DE ORIGEM (conceito novo, cadastravel pela Gestao)
// Tem o campo extra "simplifiedFlow", por isso nao usa o CRUD "simple".
// ===========================================================================

export async function createOriginStore(args: {
  name: string;
  simplifiedFlow: boolean;
}): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    const name = args.name.trim();
    if (!name) return actionError("Informe o nome da Loja de Origem.");
    const exists = await prisma.originStore.findFirst({ where: { name } });
    if (exists) return actionError("Já existe uma Loja de Origem com este nome.");
    await prisma.originStore.create({
      data: { name, simplifiedFlow: !!args.simplifiedFlow },
    });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao criar Loja de Origem.");
  }
}

export async function updateOriginStore(args: {
  id: string;
  name: string;
  simplifiedFlow: boolean;
}): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    const name = args.name.trim();
    if (!name) return actionError("Informe o nome da Loja de Origem.");
    const dup = await prisma.originStore.findFirst({
      where: { name, id: { not: args.id } },
    });
    if (dup) return actionError("Já existe uma Loja de Origem com este nome.");
    await prisma.originStore.update({
      where: { id: args.id },
      data: { name, simplifiedFlow: !!args.simplifiedFlow },
    });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao editar Loja de Origem.");
  }
}

export async function toggleOriginStore(id: string, active: boolean): Promise<ActionResult<void>> {
  try {
    await requireRoleAction(["GESTAO"]);
    await prisma.originStore.update({ where: { id }, data: { active } });
    revalidatePath("/gestao");
    return actionOk(undefined);
  } catch (err) {
    return actionError(err instanceof Error ? err.message : "Erro ao alterar status da Loja de Origem.");
  }
}
