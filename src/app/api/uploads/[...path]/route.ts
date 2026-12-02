import { NextResponse, type NextRequest } from "next/server";
import { readFile, realpath, stat } from "node:fs/promises";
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
};

export async function GET(_req: NextRequest, props: { params: Promise<{ path: string[] }> }) {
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
  if (segments[0] === "atacado") {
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
    const data = await readFile(real);
    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(info.size),
        // Cache privado: o navegador guarda, mas proxies compartilhados não.
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return new NextResponse("Não encontrado.", { status: 404 });
  }
}
