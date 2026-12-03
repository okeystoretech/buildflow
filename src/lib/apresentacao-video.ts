/**
 * AS REGRAS DO VÍDEO DE APRESENTAÇÃO. Só a conta: nada de disco, nada de
 * Prisma, nada de componente — como `agenda.ts` e `disponibilidade.ts`.
 *
 * Existem porque DOIS lados precisam delas e não podem divergir: o campo na
 * ficha, que recusa o arquivo antes de subir 50 MB pela rede do celular da
 * vendedora, e a rota de upload, que é quem de fato decide. Se cada um tivesse
 * a sua lista, a tela aceitaria o que o servidor recusa — depois da espera.
 */

/**
 * Teto por vídeo. Cinquenta megabytes é o que o próprio WhatsApp aceita como
 * anexo: guardar um arquivo maior aqui seria guardar um vídeo que ela não
 * consegue mandar, e descobrir isso só na conversa com a lojista.
 */
export const MAX_VIDEO_MB = 50;
export const MAX_VIDEO_BYTES = MAX_VIDEO_MB * 1024 * 1024;

/**
 * Os formatos aceitos e a extensão com que cada um é GRAVADO.
 *
 * A extensão sai daqui, nunca do nome do arquivo que o navegador mandou: nome
 * de arquivo é texto do cliente, e é por ele que entra "video.mp4.php" numa
 * pasta servida. Os três cobrem o que sai de celular — iPhone grava .mov
 * (quicktime), Android grava .mp4, e .webm vem de gravação na própria web.
 */
export const TIPOS_DE_VIDEO: Record<string, string> = {
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
};

/** O que o `accept` do campo de arquivo oferece no seletor do celular. */
export const ACCEPT_VIDEO = Object.keys(TIPOS_DE_VIDEO).join(",");

/** A extensão com que este tipo é gravado, ou `null` se não for aceito. */
export function extensaoDoVideo(mimeType: string): string | null {
  // O navegador manda "video/mp4; codecs=..." em alguns casos; só o tipo
  // interessa, e o `;` nunca faz parte dele.
  const tipo = mimeType.split(";")[0].trim().toLowerCase();
  return TIPOS_DE_VIDEO[tipo] ?? null;
}

/** A recusa a mostrar para a vendedora, ou `null` se o arquivo serve. */
export function recusaDoVideo(arquivo: { type: string; size: number }): string | null {
  if (!extensaoDoVideo(arquivo.type)) {
    return "Envie um vídeo .mp4, .mov ou .webm.";
  }
  if (arquivo.size > MAX_VIDEO_BYTES) {
    return `O vídeo passa de ${MAX_VIDEO_MB} MB. Grave um mais curto ou reduza a qualidade.`;
  }
  // Arquivo de zero byte não falha em nenhuma checagem de tipo nem de teto, e
  // viraria um vídeo que não abre, sem erro nenhum para explicar.
  if (arquivo.size === 0) return "O arquivo está vazio.";
  return null;
}

/** "12,4 MB" — o tamanho como a vendedora lê na ficha. */
export function tamanhoLegivel(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1).replace(".", ",")} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
