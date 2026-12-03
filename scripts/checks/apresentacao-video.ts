// Checagem do video de apresentacao e do link do WhatsApp.
// Rodar com: npx tsx scripts/checks/apresentacao-video.ts
//
// O QUE ESTA EM JOGO. Estes dois textos saem do sistema e chegam a uma LOJISTA,
// por fora de qualquer tela nossa: o link abre a conversa no WhatsApp dela e a
// mensagem ja vai escrita no campo. Errado, nao existe pagina de erro — a
// vendedora so descobre quando a mensagem nao chega, ou chega para outra
// pessoa. O caso que ninguem ve e o do codigo do pais: o banco guarda o
// telefone SEM o 55 e o wa.me exige o 55.
//
// Do lado do video, o que se confere e que as duas pontas (a tela e a rota)
// recusam a MESMA coisa: a tela recusa para poupar 50 MB de espera, o servidor
// recusa de verdade, e divergir faz uma aceitar o que a outra nega.
import {
  ACCEPT_VIDEO,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_MB,
  extensaoDoVideo,
  recusaDoVideo,
  tamanhoLegivel,
} from "../../src/lib/apresentacao-video";
import { linkDoWhatsApp, mensagemDoWhatsApp } from "../../src/lib/wholesale-presentation";

let falhas = 0;
function check(nome: string, obtido: unknown, esperado: unknown) {
  const ok = JSON.stringify(obtido) === JSON.stringify(esperado);
  if (!ok) {
    falhas++;
    console.log(`FALHOU ${nome}\n  esperado=${JSON.stringify(esperado)}\n  obtido  =${JSON.stringify(obtido)}`);
  }
}

/* ------------------------------------------------------ os tipos aceitos */

check("mp4 vira .mp4", extensaoDoVideo("video/mp4"), ".mp4");
check("o .mov do iPhone entra", extensaoDoVideo("video/quicktime"), ".mov");
check("webm entra", extensaoDoVideo("video/webm"), ".webm");
// O navegador manda "video/mp4; codecs=avc1" em alguns casos, e comparar a
// string inteira recusaria um mp4 legitimo.
check("codecs no tipo nao atrapalham", extensaoDoVideo("video/mp4; codecs=avc1.42E01E"), ".mp4");
check("maiusculas nao atrapalham", extensaoDoVideo("VIDEO/MP4"), ".mp4");
// A EXTENSAO SAI DAQUI, NUNCA DO NOME DO ARQUIVO: e por nome de arquivo que
// entra "video.mp4.php" numa pasta servida.
check("avi nao entra", extensaoDoVideo("video/x-msvideo"), null);
check("imagem nao entra", extensaoDoVideo("image/png"), null);
check("php nao entra", extensaoDoVideo("application/x-httpd-php"), null);
check("tipo vazio nao entra", extensaoDoVideo(""), null);
// O `accept` do campo tem de oferecer exatamente o que o servidor aceita.
for (const tipo of ACCEPT_VIDEO.split(",")) {
  check(`o accept oferece ${tipo}, que o servidor aceita`, extensaoDoVideo(tipo) !== null, true);
}

/* ------------------------------------------------------------- o teto */

check("o teto e de 50 MB", MAX_VIDEO_MB, 50);
check("o teto em bytes bate com os MB", MAX_VIDEO_BYTES, 50 * 1024 * 1024);
check("video de 10 MB passa", recusaDoVideo({ type: "video/mp4", size: 10 * 1024 * 1024 }), null);
check("video no teto exato passa", recusaDoVideo({ type: "video/mp4", size: MAX_VIDEO_BYTES }), null);
check(
  "um byte acima do teto e recusado",
  recusaDoVideo({ type: "video/mp4", size: MAX_VIDEO_BYTES + 1 }) !== null,
  true,
);
// Arquivo vazio passa em tipo e em teto, e viraria um video que nao abre sem
// erro nenhum para explicar.
check("arquivo vazio e recusado", recusaDoVideo({ type: "video/mp4", size: 0 }) !== null, true);
check("tipo errado e recusado antes do tamanho", recusaDoVideo({ type: "image/png", size: 10 }) !== null, true);

check("12,4 MB sai com virgula", tamanhoLegivel(13_002_342), "12,4 MB");
check("arquivo pequeno sai em KB", tamanhoLegivel(5_000), "5 KB");
// Zero byte nao pode sair como "0 KB" e parecer tamanho normal; o piso de 1 KB
// evita isso, e o arquivo vazio ja foi recusado la atras.
check("nunca sai 0 KB", tamanhoLegivel(1), "1 KB");

/* ---------------------------------------------- o link que abre a conversa */

const QUANDO = new Date("2026-12-11T17:00:00.000Z"); // 14:00 em Sao Paulo

// O CASO QUE ERRA EM SILENCIO. `normalizePhone` tira o 55 de proposito ao
// gravar; sem recoloca-lo aqui o wa.me abre conversa com outro pais, ou
// nenhuma, e nada na tela avisa.
const link = linkDoWhatsApp("(85) 99123-4567", "oi");
check("o link leva o codigo do Brasil", link?.startsWith("https://wa.me/5585991234567?"), true);
check("o 55 nao e duplicado quando ja vem no numero", linkDoWhatsApp("5585991234567", "oi"), link);
check("a mascara nao atrapalha", linkDoWhatsApp("85991234567", "oi"), link);

// Telefone ilegivel some o botao, em vez de abrir o WhatsApp em branco e a
// vendedora achar que mandou.
check("telefone curto nao vira link", linkDoWhatsApp("9123", "oi"), null);
check("texto nao vira link", linkDoWhatsApp("ligar depois", "oi"), null);
check("vazio nao vira link", linkDoWhatsApp("", "oi"), null);
// DDD 10 nao existe, e 11 digitos sem o nono digito tambem nao.
check("DDD invalido nao vira link", linkDoWhatsApp("1091234567", "oi"), null);

// O texto viaja na URL: espaco, acento e `&` crus truncariam a mensagem no
// primeiro caractere que a URL usa para outra coisa.
const comAcento = linkDoWhatsApp("85991234567", "Oi, Ana & cia — às 14:00")!;
check("espaco nao viaja cru", comAcento.includes(" "), false);
check("o & da mensagem nao vira outro parametro", comAcento.split("&").length, 1);
check("o acento viaja codificado", comAcento.includes("%C3%A0s"), true);

/* ------------------------------------------------------------ a mensagem */

const msg = mensagemDoWhatsApp({
  contactName: "Juliana Prado Teste",
  vendedora: "Darliane Araujo Trajano",
  brand: "OKEY",
  quando: QUANDO,
});
// PRIMEIRO NOME: "Oi, Juliana Prado Teste!" soa com formulario, nao com
// conversa de WhatsApp.
check("chama pelo primeiro nome", msg.startsWith("Oi, Juliana!"), true);
check("diz quem esta falando", msg.includes("Darliane Araujo Trajano"), true);
check("diz a marca", msg.includes("OKEY"), true);
// A DATA E A HORA SAO O ASSUNTO, e saem no fuso do NEGOCIO: com o relogio do
// processo (UTC no container) a lojista leria 17:00 para uma apresentacao das
// 14:00 — o mesmo erro que a coluna `scheduledOn` existe para nao cometer.
check("diz o dia no fuso do negocio", msg.includes("11/12/2026"), true);
check("diz a hora no fuso do negocio", msg.includes("14:00"), true);
check("nao diz 17:00, que e o horario UTC", msg.includes("17:00"), false);
// `*negrito*` do WhatsApp aparece cru no campo antes de enviar.
check("sem formatacao de WhatsApp", /[*_~]/.test(msg), false);

check(
  "a marca LOV sai com o nome dela",
  mensagemDoWhatsApp({ contactName: "Ana", vendedora: "Bia", brand: "LOV_CLUB", quando: QUANDO }).includes("Lov Club"),
  true,
);
// Nome com espaco sobrando nao pode virar "Oi, !" nem "Oi,  Ana!".
check(
  "nome com espaco sobrando nao quebra a saudacao",
  mensagemDoWhatsApp({ contactName: "  Ana  Maria ", vendedora: " Bia ", brand: "OKEY", quando: QUANDO }).startsWith("Oi, Ana!"),
  true,
);

if (falhas > 0) {
  console.log(`\n${falhas} checagem(ns) falharam.`);
  process.exit(1);
}
console.log("apresentacao-video: todas as checagens passaram.");
