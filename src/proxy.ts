import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { getAuthSecret } from "@/lib/auth-secret";

// Mesmo segredo do resto do app, sem fallback inseguro (getAuthSecret valida
// e cacheia na 1ª chamada). Sem AUTH_SECRET em runtime, a verificação falha.

// /acompanhar e a area PUBLICA do cliente final (link enviado pela vendedora).
// Nao usa a sessao do sistema: a propria pagina exige o Codigo de Cliente e
// grava um cookie proprio (bf_track), restrito a este path.
// /api/integracao e maquina-a-maquina (Build.Connect): autentica por token de
// servico dentro de cada rota, nao por cookie de sessao.
// /api/cron e o mesmo caso: chamada por um agendador externo, que nao tem
// cookie nenhum. A rota confere o Bearer dela propria e, sem o segredo
// configurado, responde 401 a tudo — liberar aqui nao abre nada.
// /atacado e a LP PUBLICA de captacao de revendedor (link que a vendedora
// compartilha). Nao usa sessao: e pagina de marca, aberta por quem ainda nao
// e cliente. UM unico segmento serve as duas marcas (/atacado/okey e
// /atacado/lov-club) — por isso a marca nao fica no primeiro nivel: um so
// item aqui libera as duas, e uma marca nova nao exige mexer neste arquivo.
// /api/lp serve as IMAGENS dessa LP, e so elas: a lojista nao tem sessao, e
// /api/uploads exige uma de proposito, porque serve comprovante de pagamento,
// nota fiscal e comprovante de entrega. A rota propria confina a leitura a
// <UPLOAD_DIR>/lp-publico por canonicalizacao e aceita so .webp (ver
// src/lib/lp-assets.ts). NAO e <UPLOAD_DIR>/atacado: aquela pasta guarda as
// duas fotos de cada candidata, com a mesma extensao .webp, e apontar esta
// rota para la deixava a foto da loja de uma nao-cliente legivel sem sessao.
// Liberar aqui nao alcanca o resto do volume.
// /fonts sao as fontes AUTO-HOSPEDADAS da LP (public/fonts/atacado/*.woff2).
// Sem esta liberacao o middleware respondia 307 para /login no .woff2, o
// @font-face ficava com status "error" e a pagina — cujo mundo visual inteiro
// mora em Playfair e Manrope — renderizava em Georgia. Com font-display: swap
// nada quebra visivelmente, o que e justamente por que passou por tsc limpo,
// 26 checks verdes e quatro rotas conferidas por codigo HTTP.
const PUBLIC_PATHS = [
  "/login",
  "/api/health",
  "/acompanhar",
  "/api/integracao",
  "/api/cron",
  "/atacado",
  // A agenda que a LP consulta para pintar os circulos do calendario. Fica
  // separada de /atacado porque aquele prefixo e a PAGINA; esta e a porta de
  // dados que a pagina chama, e so devolve quantidade de horario livre —
  // nunca titulo de tarefa nem nome de vendedora (ver a rota).
  //
  // CUIDADO AO CRESCER: e um PREFIXO. Toda rota nova sob /api/atacado nasce
  // publica, sem sessao nenhuma — hoje so existe /api/atacado/disponibilidade.
  "/api/atacado",
  "/api/lp",
  "/fonts",
];

// Arquivos publicos servidos de /public que NAO exigem sessao. Sem esta
// liberacao o middleware redirecionava manifest/icones/service worker para
// /login e o navegador recebia HTML no lugar do JSON — origem do erro
// "Manifest: Line 1, column 1, Syntax error" no console.
const PUBLIC_FILES = [
  "/manifest.webmanifest",
  "/sw.js",
  "/favicon.ico",
  "/favicon-32.png",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  // O maskable e um ARQUIVO SEPARADO do icon-512 porque o Android recorta o
  // icone em circulo e preenche o resto: fundo transparente viraria um disco
  // preto, e a logo precisa caber na "safe zone".
  "/icon-maskable-512.png",
  "/apple-icon.png",
];

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Libera estáticos e rotas públicas. Nota: /uploads NÃO é mais liberado aqui;
  // agora é servido pela rota autenticada /api/uploads (ver route handler).
  //
  // O casamento é pelo caminho EXATO ou por um segmento abaixo dele, nunca por
  // prefixo de texto: `startsWith("/api/cron")` sozinho liberaria também
  // /api/cronx e qualquer rota cujo nome só comece igual — uma rota futura
  // nasceria sem sessão sem ninguém ter decidido isso.
  if (
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/")) ||
    PUBLIC_FILES.includes(pathname) ||
    pathname.startsWith("/_next")
  ) {
    return NextResponse.next();
  }

  const token = req.cookies.get("bf_session")?.value;
  if (!token) {
    return NextResponse.redirect(new URL("/login", req.url));
  }
  try {
    // Checagem barata só de assinatura/validade (Edge não acessa o banco).
    // A revogação por tokenVersion é conferida no getSession (runtime Node),
    // usado por páginas e Server Actions — a camada autoritativa.
    await jwtVerify(token, getAuthSecret());
    return NextResponse.next();
  } catch {
    return NextResponse.redirect(new URL("/login", req.url));
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
