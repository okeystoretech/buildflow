import { NextResponse } from "next/server";
import { createWriteStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canUseWholesaleTool } from "@/lib/wholesale-permissions";
import { MAX_VIDEO_BYTES, MAX_VIDEO_MB, extensaoDoVideo } from "@/lib/apresentacao-video";

/**
 * POST /api/vendas/apresentacao-video?marca=OKEY — define o vídeo da vendedora.
 *
 * ROTA, E NÃO SERVER ACTION, por causa do tamanho. Server Action recebe o
 * corpo inteiro na memória e o teto padrão do Next é de alguns megabytes; um
 * vídeo de 50 MB ou morre no limite ou é carregado inteiro na RAM do
 * container. Aqui o corpo é um STREAM que vai direto para o disco, e o
 * processo nunca segura o arquivo todo.
 *
 * O CORPO É O ARQUIVO CRU, sem `multipart/form-data`: o único campo é o vídeo,
 * e multipart custaria um parser para separar uma parte só. O tipo vem do
 * `Content-Type` e a marca da query.
 *
 * SUBSTITUI, não acumula: uma linha por (vendedora, marca). O arquivo antigo é
 * apagado DEPOIS de a nova linha ser gravada — na ordem inversa, uma falha no
 * meio deixaria a ficha apontando para um arquivo que já não existe.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? "./uploads";
// `turbopackIgnore` pelo mesmo motivo de /api/uploads: o caminho só existe em
// runtime, e sem isto o tracer do Turbopack empacota o projeto inteiro.
const PASTA = path.resolve(/*turbopackIgnore: true*/ UPLOAD_DIR, "apresentacao");

const MARCAS = ["OKEY", "LOV_CLUB"] as const;

export async function POST(req: Request): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const usuario = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { role: true, salesModel: true, active: true },
  });
  // A MESMA PERGUNTA DA FILA DE ATACADO. O vídeo é material comercial da
  // vendedora e vai para a lojista: quem não trabalha atacado não tem o que
  // definir aqui.
  if (
    !usuario ||
    !usuario.active ||
    !canUseWholesaleTool({ userId: session.userId, role: usuario.role, salesModel: usuario.salesModel })
  ) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const marca = new URL(req.url).searchParams.get("marca");
  if (!marca || !(MARCAS as readonly string[]).includes(marca)) {
    return NextResponse.json({ error: "Marca inválida." }, { status: 400 });
  }

  const extensao = extensaoDoVideo(req.headers.get("content-type") ?? "");
  if (!extensao) {
    return NextResponse.json({ error: "Envie um vídeo .mp4, .mov ou .webm." }, { status: 415 });
  }

  // Recusa barata ANTES de gastar a rede, quando o cliente declara o tamanho.
  // Não é a trava: `Content-Length` é texto do cliente. A trava é o contador
  // do stream abaixo, que mede o que realmente chegou.
  const declarado = Number(req.headers.get("content-length") ?? 0);
  if (declarado > MAX_VIDEO_BYTES) {
    return NextResponse.json(
      { error: `O vídeo passa de ${MAX_VIDEO_MB} MB.` },
      { status: 413 },
    );
  }
  if (!req.body) return NextResponse.json({ error: "Nada foi enviado." }, { status: 400 });

  // Nome SORTEADO, nunca o que o cliente mandou: nome de arquivo é texto dele,
  // e é por aí que entram "../" e extensão dupla numa pasta que é servida.
  const nome = `${randomUUID()}${extensao}`;
  const relativo = `apresentacao/${nome}`;
  const absoluto = path.join(PASTA, nome);

  let gravados = 0;
  try {
    await mkdir(/*turbopackIgnore: true*/ PASTA, { recursive: true });
    // O CONTADOR É A TRAVA DE VERDADE. Sem ele, um cliente que mente no
    // `Content-Length` (ou não o manda, em `chunked`) escreve gigabytes no
    // volume. `destroy` com erro interrompe a gravação no ato, em vez de
    // aceitar o arquivo e conferir o tamanho depois de ele já estar no disco.
    const limite = new Transform({
      transform(pedaco, _enc, pronto) {
        gravados += pedaco.length;
        if (gravados > MAX_VIDEO_BYTES) {
          pronto(new Error("GRANDE_DEMAIS"));
          return;
        }
        pronto(null, pedaco);
      },
    });
    await pipeline(
      Readable.fromWeb(req.body as Parameters<typeof Readable.fromWeb>[0]),
      limite,
      createWriteStream(/*turbopackIgnore: true*/ absoluto),
    );
  } catch (err) {
    // O arquivo parcial não pode ficar no volume: ninguém o referencia e
    // ninguém o apagaria depois.
    await unlink(/*turbopackIgnore: true*/ absoluto).catch(() => {});
    if (err instanceof Error && err.message === "GRANDE_DEMAIS") {
      return NextResponse.json(
        { error: `O vídeo passa de ${MAX_VIDEO_MB} MB.` },
        { status: 413 },
      );
    }
    console.error("[apresentacao] falha ao gravar o vídeo:", err);
    return NextResponse.json({ error: "Não foi possível enviar o vídeo." }, { status: 500 });
  }

  if (gravados === 0) {
    await unlink(/*turbopackIgnore: true*/ absoluto).catch(() => {});
    return NextResponse.json({ error: "O arquivo está vazio." }, { status: 400 });
  }

  try {
    const anterior = await prisma.wholesaleVideo.findUnique({
      where: { userId_brand: { userId: session.userId, brand: marca as "OKEY" } },
      select: { path: true },
    });
    await prisma.wholesaleVideo.upsert({
      where: { userId_brand: { userId: session.userId, brand: marca as "OKEY" } },
      create: {
        userId: session.userId,
        brand: marca as "OKEY",
        path: relativo,
        sizeBytes: gravados,
        mimeType: req.headers.get("content-type")!.split(";")[0].trim().toLowerCase(),
      },
      update: {
        path: relativo,
        sizeBytes: gravados,
        mimeType: req.headers.get("content-type")!.split(";")[0].trim().toLowerCase(),
      },
    });
    // Só agora: a linha nova já aponta para o arquivo novo, então apagar o
    // velho não deixa ficha nenhuma apontando para o vazio. Falhar aqui só
    // deixa um arquivo órfão — ruim, mas não quebra tela nenhuma.
    if (anterior && anterior.path !== relativo) {
      await unlink(
        /*turbopackIgnore: true*/ path.resolve(/*turbopackIgnore: true*/ UPLOAD_DIR, anterior.path),
      ).catch(() => {});
    }
  } catch (err) {
    await unlink(/*turbopackIgnore: true*/ absoluto).catch(() => {});
    console.error("[apresentacao] falha ao gravar a linha do vídeo:", err);
    return NextResponse.json({ error: "Não foi possível enviar o vídeo." }, { status: 500 });
  }

  return NextResponse.json({ url: `/api/uploads/${relativo}`, sizeBytes: gravados });
}
