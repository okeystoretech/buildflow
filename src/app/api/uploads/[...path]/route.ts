import { NextResponse, type NextRequest } from "next/server";
import { realpath, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canUseWholesaleTool } from "@/lib/wholesale-permissions";

// Este handler serve os arquivos de /uploads SOMENTE para usuários autenticados.
// Antes, o Nginx expunha /uploads publicamente — qualquer um com a URL de um
// comprovante/NF baixava o arquivo sem login. Agora o acesso passa pelo Node,
// que exige sessão válida.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? "./uploads";
// Raiz absoluta canônica, para barrar path traversal (../).
//
// `turbopackIgnore` em todo acesso a disco deste arquivo: o Turbopack (padrão
// desde o Next 16) tenta decidir em build time que ARQUIVOS DE MÓDULO uma
// chamada de fs alcança, para montar o `output: 'standalone'`. Aqui o caminho
// vem de `UPLOAD_DIR`, que é um volume resolvido só em runtime — o tracer não
// consegue, desiste e inclui o PROJETO INTEIRO no bundle. Medido: 602 MB de
// saída, com `src`, `docs`, `scripts` e as devDependencies dentro. O comentário
// diz "isto não é um módulo, não rastreie" — não desliga nada em runtime.
const ROOT = path.resolve(/*turbopackIgnore: true*/ UPLOAD_DIR);

/**
 * A raiz dos uploads com os links simbólicos JÁ RESOLVIDOS, resolvida uma vez.
 *
 * Existe porque `ROOT` acima é `path.resolve`, que resolve TEXTO. A conferência
 * de symlink lá embaixo compara o caminho REAL do arquivo, e os dois lados têm
 * de estar na mesma forma: se `UPLOAD_DIR` for ele mesmo um link (bind mount de
 * volume, que é como o EasyPanel monta), o caminho real do arquivo não começa
 * pelo texto de `ROOT` e a rota recusaria TODO arquivo — comprovante, nota
 * fiscal e comprovante de entrega, todos 404. Uma trava de segurança que
 * derruba a leitura inteira não é trava, é interrupção.
 *
 * Memoizada no mesmo espírito de `getAuthSecret`: é I/O, não muda em runtime, e
 * esta rota é chamada uma vez por imagem de cada ficha aberta.
 */
let raizReal: string | null = null;
async function raizCanonica(): Promise<string> {
  if (raizReal) return raizReal;
  raizReal = await realpath(/*turbopackIgnore: true*/ ROOT);
  return raizReal;
}

const CONTENT_TYPES: Record<string, string> = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".pdf": "application/pdf",
  // O vídeo de apresentação da vendedora (pasta `apresentacao`). Os três
  // formatos que `TIPOS_DE_VIDEO` aceita no upload: aceitar aqui o que o
  // upload recusa não serviria arquivo nenhum, e o contrário serviria arquivo
  // que a rota de upload nunca escreveu.
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

/** Pastas cuja leitura exige a mesma permissão da fila de atacado. */
const PASTAS_DE_ATACADO = ["atacado", "apresentacao"];

/**
 * O pedaço que o `Range` do cliente pede, ou `null` se ele não pediu pedaço.
 *
 * SÓ A FORMA `bytes=inicio-fim`, com os dois lados opcionais. É o que
 * `<video>` manda, e multi-range (`bytes=0-99,200-299`) exigiria resposta
 * `multipart/byteranges` que nenhum player de navegador precisa.
 *
 * Devolve `"invalido"` quando o cabeçalho existe mas não faz sentido para este
 * arquivo: a resposta certa aí é 416, não o arquivo inteiro — mandar o arquivo
 * todo faz o player achar que recebeu o pedaço que pediu.
 */
function faixaPedida(
  cabecalho: string | null,
  tamanho: number,
): { de: number; ate: number } | "invalido" | null {
  if (!cabecalho) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(cabecalho.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalido";
  // `bytes=-500` é "os últimos 500 bytes", e não "do zero ao 500".
  const de = m[1] === "" ? Math.max(0, tamanho - Number(m[2])) : Number(m[1]);
  const ate = m[1] === "" ? tamanho - 1 : m[2] === "" ? tamanho - 1 : Number(m[2]);
  if (!Number.isFinite(de) || !Number.isFinite(ate)) return "invalido";
  if (de > ate || de >= tamanho) return "invalido";
  return { de, ate: Math.min(ate, tamanho - 1) };
}

export async function GET(req: NextRequest, props: { params: Promise<{ path: string[] }> }) {
  const params = await props.params;
  // 1) Exige sessão válida (inclui checagem de revogação em getSession).
  const session = await getSession();
  if (!session) {
    return new NextResponse("Não autorizado.", { status: 401 });
  }

  // 1b) A pasta `atacado` guarda as DUAS FOTOGRAFIAS de cada candidata a
  // revenda: o espaço físico e o print da loja online, de alguém que não é
  // cliente e pode nunca ser. "Tem sessão?" era autorização errada para isso —
  // a fila de triagem é devidamente escopada (`canUseWholesaleTool`, WHERE em
  // `listLeadsFor`), então uma vendedora de VAREJO corretamente recusada na fila
  // não era recusada no ARQUIVO se obtivesse o caminho. O `randomUUID()` no nome
  // torna isso difícil, não impossível, e "difícil de adivinhar" não é controle
  // de acesso. Aqui a porta passa a fazer a mesma pergunta que a fila.
  //
  // Escopado só a esta pasta de propósito: comprovantes, notas fiscais e
  // comprovantes de entrega têm outras regras de quem pode ver, e alargar esta
  // checagem para eles trancaria gente que hoje precisa dos arquivos.
  const segments = params.path ?? [];
  if (PASTAS_DE_ATACADO.includes(segments[0])) {
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { role: true, salesModel: true, active: true },
    });
    if (
      !user ||
      !user.active ||
      !canUseWholesaleTool({ userId: session.userId, role: user.role, salesModel: user.salesModel })
    ) {
      // Mesma resposta de "não autorizado": quem não pode ver o lead também não
      // precisa descobrir que o arquivo existe.
      return new NextResponse("Não autorizado.", { status: 401 });
    }
  }

  // 2) Monta o caminho absoluto e CONFIRMA que fica dentro de ROOT.
  const relative = segments.join("/");
  const absolute = path.resolve(ROOT, relative);
  if (absolute !== ROOT && !absolute.startsWith(ROOT + path.sep)) {
    // Tentativa de sair da pasta (../etc/passwd) — bloqueado.
    return new NextResponse("Caminho inválido.", { status: 400 });
  }

  // 3) Só serve extensões conhecidas de mídia/documento.
  const ext = path.extname(absolute).toLowerCase();
  const contentType = CONTENT_TYPES[ext];
  if (!contentType) {
    return new NextResponse("Tipo de arquivo não permitido.", { status: 400 });
  }

  // 4) Lê e devolve o arquivo.
  try {
    const info = await stat(/*turbopackIgnore: true*/ absolute);
    if (!info.isFile()) {
      return new NextResponse("Não encontrado.", { status: 404 });
    }
    // CANONICALIZAÇÃO DE VERDADE, e não comparação de texto. O passo (2) acima
    // confere o `path.resolve`, que resolve TEXTO; `stat` e `readFile` SEGUEM
    // link simbólico. Um link dentro de UPLOAD_DIR apontando para fora dela
    // entregaria o arquivo de fora — e esta rota serve comprovante de pagamento,
    // nota fiscal e comprovante de entrega.
    //
    // Nada no app cria symlink, então isto é defesa em profundidade, pelo mesmo
    // motivo que /api/lp dá: o dia em que o volume de uploads deixar de ser só
    // do app (backup restaurado, bind mount de terceiro) é um dia em que
    // ninguém revisa esta rota.
    //
    // 404 e não 400: para quem não tem acesso, a existência do arquivo não é
    // informação.
    const raiz = await raizCanonica();
    const real = await realpath(/*turbopackIgnore: true*/ absolute);
    if (real !== raiz && !real.startsWith(raiz + path.sep)) {
      return new NextResponse("Não encontrado.", { status: 404 });
    }
    // RANGE, por causa do vídeo. Sem ele o `<video>` não consegue avançar a
    // barra (o navegador só pula para um ponto pedindo o pedaço de lá) e o
    // Safari do iPhone simplesmente NÃO TOCA — ele abre todo vídeo com um
    // `Range` e desiste se a resposta vier 200 com o arquivo inteiro. Como a
    // vendedora confere o vídeo no celular antes de mandar, isso não é
    // refinamento: sem Range o recurso não funciona onde ele é usado.
    const faixa = faixaPedida(req.headers.get("range"), info.size);
    if (faixa === "invalido") {
      return new NextResponse("Faixa inválida.", {
        status: 416,
        headers: { "Content-Range": `bytes */${info.size}` },
      });
    }

    const de = faixa ? faixa.de : 0;
    const ate = faixa ? faixa.ate : Math.max(0, info.size - 1);

    // STREAM, e não `readFile`, inclusive sem `Range`: o arquivo maior aqui é
    // um vídeo de até 50 MB, e `readFile` carregava o arquivo INTEIRO na
    // memória do container a cada pedido. Com dois ou três pedidos ao mesmo
    // tempo isso é o processo morrendo por memória para servir um arquivo que
    // o disco já sabe entregar aos pedaços.
    const leitura = createReadStream(/*turbopackIgnore: true*/ real, { start: de, end: ate });
    const corpo = Readable.toWeb(leitura) as unknown as ReadableStream<Uint8Array>;

    return new NextResponse(corpo, {
      status: faixa ? 206 : 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(info.size === 0 ? 0 : ate - de + 1),
        // Anunciado SEMPRE, não só na resposta 206: é por este cabeçalho que o
        // player descobre que pode pedir pedaço, antes de pedir o primeiro.
        "Accept-Ranges": "bytes",
        ...(faixa ? { "Content-Range": `bytes ${de}-${ate}/${info.size}` } : {}),
        // Cache privado: o navegador guarda, mas proxies compartilhados não.
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return new NextResponse("Não encontrado.", { status: 404 });
  }
}
