import { NextResponse } from "next/server";
import { checkRate } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request-ip";
import { diasDaVisao } from "@/lib/cronograma";
import { chaveDoDia } from "@/lib/agenda";
import { primeiraSugestao } from "@/lib/disponibilidade";
import { disponibilidadeNoPeriodo, vendedorasDeAtacado } from "@/lib/disponibilidade-db";
import { isWellFormedReferralCode } from "@/lib/wholesale-referral";

/**
 * GET /api/atacado/disponibilidade?mes=AAAA-MM-DD&r=<código>
 *
 * Quais horários o Comercial ainda tem livres, mês a mês. É o que pinta os
 * círculos do calendário no formulário público de candidatura.
 *
 * Porta pública, e por isso ela devolve quantidade, nunca conteúdo: dia,
 * horários livres e a cor. Nunca título de tarefa, nome de vendedora, nem
 * quantas candidatas já marcaram. Quem tem o link da LP passa a saber que
 * "quarta de manhã está cheio", que é exatamente o que um calendário de
 * agendamento existe para contar, e é todo o vazamento que ela permite.
 *
 * `?r=<código>` escolhe de quem é a agenda: com código válido, da vendedora
 * que mandou o link; sem ele, a união da equipe. Mesma divisão de
 * `resolveReferral`, pelo mesmo motivo: no link geral a dona só é sorteada no
 * envio, então aqui ainda não há uma agenda só para consultar.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Até onde a lojista pode navegar. O envio tem o seu próprio teto (24 meses). */
const MAX_MESES_A_FRENTE = 12;

export async function GET(req: Request): Promise<Response> {
  // Teto generoso porque trocar de mês é um clique e a tela é de leitura; o
  // que ele impede é alguém varrer um ano de agenda num laço.
  const rate = await checkRate(`disponibilidade:${await getClientIp()}`, {
    max: 60,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return NextResponse.json({ error: "Muitas requisições." }, { status: 429 });
  }

  const url = new URL(req.url);
  const hoje = chaveDoDia(new Date());

  // Âncora do mês pedido. Qualquer coisa que não seja uma chave de data cai
  // em hoje, em vez de virar erro: a tela não tem o que fazer com um 400 aqui.
  const bruto = url.searchParams.get("mes") ?? "";
  const ancora = /^\d{4}-\d{2}-\d{2}$/.test(bruto) ? bruto : hoje;

  // Teto de sanidade, igual ao de `validarApresentacao`: sem ele um laço pede
  // o ano 4021 e paga uma consulta por mês.
  const limite = new Date(`${hoje}T12:00:00.000Z`);
  limite.setMonth(limite.getMonth() + MAX_MESES_A_FRENTE);
  if (ancora > chaveDoDia(limite) || ancora < hoje.slice(0, 8) + "01") {
    return NextResponse.json({ dias: [], sugestao: null, hoje });
  }

  try {
    const equipe = await vendedorasDeAtacado();
    const codigo = url.searchParams.get("r");
    const dona =
      codigo && isWellFormedReferralCode(codigo)
        ? equipe.find((v) => v.referralCode === codigo)
        : undefined;
    const sellerIds = dona ? [dona.id] : equipe.map((v) => v.id);

    // É a mesma grade do Cronograma e da Agenda de Tarefas (`diasDaVisao`):
    // inclui os dias vizinhos que completam a primeira e a última semana, e é
    // por isso que o calendário do formulário não precisa de grade própria.
    const dias = diasDaVisao("mes", ancora);
    const disponiveis = await disponibilidadeNoPeriodo(sellerIds, dias);

    // Dia que já passou não se oferece. A agenda dele pode estar vazia e sairia
    // verde; `validarApresentacao` recusaria no envio, depois de a lojista
    // escolher. Sai como "fechado", que é como o sábado: cinza, sem clique.
    const resposta = disponiveis.map((d) =>
      d.chave < hoje ? { ...d, livres: [], total: 0, estado: "fechado" as const } : d,
    );

    return NextResponse.json({
      dias: resposta,
      sugestao: primeiraSugestao(resposta),
      hoje,
    });
  } catch (err) {
    // Falhar aqui não pode derrubar o formulário: sem calendário a lojista
    // ainda digita a data à mão, e o envio continua conferindo tudo.
    console.error("[atacado] falha ao ler a disponibilidade:", err);
    return NextResponse.json({ error: "Não foi possível ler a agenda." }, { status: 503 });
  }
}
