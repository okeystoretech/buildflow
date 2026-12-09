"use server";

import { WholesaleBrand } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { actionOk, actionError, type ActionResult } from "@/types/action";
import { getClientIp } from "@/lib/request-ip";
import { checkRate } from "@/lib/rate-limit";
import {
  validateUploadDataUrl,
  processAndSaveImage,
  deleteUploadedFile,
  type ProcessedImage,
} from "@/lib/image";
import { resolveReferral, brandSlug } from "@/lib/wholesale-referral";
import { donaDoRodizio } from "@/lib/wholesale-rodizio";
import { validateApplyPayload } from "@/lib/wholesale-apply-validation";
import { horaDaApresentacao, textosDaApresentacao } from "@/lib/wholesale-presentation";
import { chaveDoDia, instanteDoDia } from "@/lib/agenda";
import { livresNoSlot } from "@/lib/disponibilidade-db";
import { sendPushToUser } from "@/lib/push";

/**
 * A única escrita sem sessão deste sistema.
 *
 * Não tem requireRoleAction aqui, de propósito: quem preenche ainda não é
 * cliente. Em troca, tudo que a sessão garantiria normalmente tem que ser
 * garantido à mão: contenção por IP, formato de arquivo pela assinatura e não
 * pelo MIME declarado, e nenhum campo gravado como veio.
 *
 * Mensagem genérica em qualquer recusa de contenção. Dizer qual das quatro
 * falhou (honeypot, tempo, IP, marca) ensina a contornar. Erro de campo é o
 * contrário: ali a lojista precisa saber exatamente o que corrigir.
 *
 * Nada aqui pode lançar. Exceção não tratada numa página pública é um 500 na
 * cara de quem acabou de preencher 18 campos, e ela não volta.
 *
 * Em troca, todo catch registra o erro com o prefixo [atacado] antes de
 * devolver a mensagem amena. Esta é a única escrita sem sessão e sem rede de
 * testes do sistema: engolir o diagnóstico faria "banco fora", "libvips sem
 * HEIC" e "pool esgotado" chegarem como a mesma frase na tela e como nada no
 * log, e o sintoma seria "os leads pararam de chegar" sem pista de qual dos
 * três.
 */

// "mais tarde" e não "em alguns minutos", porque o balde do rate limit é de
// sessenta minutos. Quem bateu no teto e volta em cinco leva a mesma recusa e
// conclui que a página está quebrada.
const GENERICO = "Não foi possível enviar agora. Tente novamente mais tarde.";
// A única recusa que não é culpa do que ela preencheu: o horário estava livre
// quando o calendário foi pintado e deixou de estar. Diz a etapa porque o erro
// do servidor aparece no rodapé da etapa 4, longe do calendário.
const SLOT_OCUPADO =
  "Esse horário acabou de ser ocupado. Volte uma etapa e escolha outro no calendário.";
const MIN_FILL_MS = 5_000;

/**
 * Teto por imagem, e são duas por envio.
 *
 * Não é o MAX_UPLOAD_MB de 9 do @/lib/image: aquele foi calibrado pra um
 * arquivo por requisição, e aqui vão duas fotos no mesmo corpo. O limite real é
 * o serverActions.bodySizeLimit de 12mb do next.config, e o base64 infla o
 * binário em 4/3. Duas fotos comuns de celular de 5MB chegam como 13,3MB e
 * morrem dentro do Next, antes desta action rodar, com erro opaco de rede numa
 * página pública. Quatro megabytes por imagem deixam as duas mais os campos de
 * texto abaixo do teto do Next com folga, e a recusa passa a ser a nossa
 * mensagem em pt-BR em vez de uma falha sem explicação.
 *
 * Passado como parâmetro do validateUploadDataUrl. A constante do módulo de
 * imagem continua valendo pros comprovantes e não é redefinida aqui.
 */
const MAX_FOTO_MB = 4;
// Tetos de decodificação desta porta, mais apertados que o padrão do image.ts.
// O cliente já encolhe pra 1600 px e o servidor redimensiona pra 1600 px, então
// nada maior que isto tem utilidade aqui. E esta é a única porta de upload sem
// sessão do sistema, onde o custo de uma bomba de descompressão é o processo
// inteiro, não só a LP.
const TETOS_DE_DECODIFICACAO = {
  limitInputPixels: 50_000_000,
  maxDecodedBytes: 64 * 1024 * 1024,
} as const;


// A tradução marca para slug só existe no brandSlug, e a lista de marcas vem
// do enum do Prisma, que é a única definição delas. Derivada e não repetida à
// mão, pra que uma marca nova realmente não precise ser lembrada aqui.
const BRANDS = Object.values(WholesaleBrand);

export interface ApplyInput {
  brandSlug: string;
  referralCode?: string | null;
  campos: Record<string, string>;
  instagramImage: string; // data-URL
  storeImage: string; // data-URL
  honeypot: string;
  /**
   * Milissegundos que a página ficou aberta, medidos no cliente.
   *
   * Tempo decorrido, não um instante. Comparar Date.now() do servidor com um
   * Date.now() do celular trancava fora toda lojista com relógio adiantado,
   * porque a diferença ficava negativa e negativo é sempre menor que o mínimo.
   */
  msPreenchendo: number;
}

/**
 * O arquivo é de fato um PDF, pelos próprios bytes dele.
 *
 * O validateUploadDataUrl libera application/pdf porque o mesmo caminho serve
 * comprovantes de pagamento. Aqui os dois campos são fotos, e um PDF aprovado
 * por ele chegaria ao sharp, que só entende raster, e lançaria. Conferi: um PDF
 * declarado application/pdf, e um PDF enviado sem o prefixo data:, passam os
 * dois por ele devolvendo null.
 *
 * Por que a assinatura e não o isPdfDataUrl: aquele helper lê o MIME declarado,
 * e quem envia escolhe o que declara. Declarar application/pdf é escolha
 * legítima nesse caminho compartilhado, e não declarar nada também. Nos dois
 * casos o helper não recusa nada. Os quatro primeiros bytes do arquivo não são
 * escolha de ninguém.
 */
function ehPdf(buffer: Buffer): boolean {
  return buffer.subarray(0, 4).toString("ascii") === "%PDF";
}

/** Bytes de um data-URL. Lê defensivo, porque o payload vem de um navegador. */
function bufferDoDataUrl(valor: unknown): Buffer {
  if (typeof valor !== "string") return Buffer.alloc(0);
  const virgula = valor.indexOf(",");
  const base64 = virgula >= 0 ? valor.slice(virgula + 1) : valor;
  return Buffer.from(base64, "base64");
}

/**
 * Recusa de uma das duas fotos, com a mensagem desta tela.
 *
 * As mensagens do validateUploadDataUrl servem ao fluxo de comprovantes e não
 * podem ser repassadas aqui. Ele oferece "Envie JPG, PNG, HEIC, WebP ou PDF"
 * uma guarda antes de eu recusar PDF, e diz "Arquivo vazio ou invalido" sem
 * acento, fora do padrão de pt-BR acentuado do resto da LP. Dizer pra lojista
 * que PDF serve e recusar em seguida é desinformação em página pública.
 *
 * A validação endurecida continua sendo a dele, inteira: é ele que sniffa os
 * magic bytes e é o veredito dele que manda (CVE-2026-96889). O que eu troco é
 * só o texto. Tamanho e arquivo vazio são conferidos antes pra esses dois casos
 * ganharem mensagem própria. Qualquer outra recusa dele é, por eliminação,
 * problema de formato.
 */
function erroDaFoto(
  campo: { sujeito: string; objeto: string },
  dataUrl: unknown,
  buffer: Buffer,
): string | null {
  if (buffer.length === 0) return `Envie ${campo.objeto}.`;
  if (buffer.length > MAX_FOTO_MB * 1024 * 1024) {
    return `${campo.sujeito} passa de ${MAX_FOTO_MB}MB. Envie uma foto mais leve.`;
  }
  const recusa = validateUploadDataUrl(
    typeof dataUrl === "string" ? dataUrl : "",
    buffer,
    MAX_FOTO_MB,
  );
  if (recusa) return `${campo.sujeito} precisa ser uma foto JPG, PNG, WebP ou HEIC.`;
  if (ehPdf(buffer)) {
    return `${campo.sujeito} é um PDF. Envie uma foto (JPG ou PNG).`;
  }
  return null;
}

const CAMPO_INSTAGRAM = { sujeito: "A imagem do Instagram", objeto: "a imagem do Instagram" };
const CAMPO_LOJA = { sujeito: "A foto da loja", objeto: "a foto da loja" };

export async function submitWholesaleApplication(
  input: ApplyInput,
): Promise<ActionResult<void>> {
  // 1. Contenção, antes de qualquer trabalho caro (decisão 27).
  // O argumento inteiro pode não chegar. O tipo é promessa do compilador, e
  // quem chama esta action é um navegador qualquer.
  if (!input || typeof input !== "object") return actionError(GENERICO);
  if (input.honeypot) return actionError(GENERICO);
  // Número vindo do cliente, e paciência: Date.now() - 10000 derrotava a versão
  // anterior num token. Continua valendo as seis linhas contra robô de
  // formulário, e continua não sendo controle de segurança. O que mudou é que
  // agora não tem dois relógios na conta, então ninguém real é trancado fora.
  if (
    typeof input.msPreenchendo !== "number" ||
    !Number.isFinite(input.msPreenchendo) ||
    input.msPreenchendo < MIN_FILL_MS
  ) {
    return actionError(GENERICO);
  }
  // Recortado em 45 caracteres, que é o maior IPv6 textual, incluindo o formato
  // com sufixo IPv4. Em produção o valor vem do nosso proxy, contado do fim do
  // X-Forwarded-For, mas o fallback x-real-ip é texto escolhido por quem chama.
  // E aqui ele vira chave de um Map em memória e linha no banco, partindo de uma
  // requisição sem sessão.
  const ip = (await getClientIp()).slice(0, 45);
  // Quinze por hora, não cinco. As operadoras móveis brasileiras usam CGNAT:
  // milhares de pessoas genuinamente distintas saem pelo mesmo IP público. O
  // teto precisa caber várias lojistas atrás do NAT da operadora mais as
  // tentativas recusadas de uma delas, porque toda recusa queima uma ficha,
  // inclusive erro de campo. Com cinco, uma lojista só errando duas fotos
  // trancava candidatas reais da mesma operadora, numa página cujo propósito
  // inteiro é captar lead. Passar de quinze num IP é abuso inequívoco e segue
  // limitado, e o trabalho caro (sharp e a linha) está atrás da validação de
  // campo de qualquer forma. Se o número estiver errado pra cima, custa até
  // quinze candidaturas de lixo por hora na fila da analista, que ela apaga.
  // Errado pra baixo, custa uma revendedora real, calada.
  const rate = await checkRate(`atacado:${ip}`, { max: 15, windowMs: 60 * 60 * 1000 });
  if (!rate.allowed) return actionError(GENERICO);

  // 2. Marca pelo caminho, nunca pelo payload. BRANDS vem do enum do Prisma e a
  // tradução pra slug vem do brandSlug. Nenhuma das duas é repetida aqui, então
  // uma marca nova não precisa ser lembrada neste arquivo.
  const brand = BRANDS.find((b) => brandSlug(b) === input.brandSlug) ?? null;
  if (!brand) return actionError(GENERICO);

  // 3. Campos.
  const v = validateApplyPayload(input.campos);
  if ("error" in v) return actionError(v.error);

  // 4. Imagens: assinatura manda, MIME declarado não (CVE-2026-96889).
  const insta = bufferDoDataUrl(input.instagramImage);
  const loja = bufferDoDataUrl(input.storeImage);
  const erroInsta = erroDaFoto(CAMPO_INSTAGRAM, input.instagramImage, insta);
  if (erroInsta) return actionError(erroInsta);
  const erroLoja = erroDaFoto(CAMPO_LOJA, input.storeImage, loja);
  if (erroLoja) return actionError(erroLoja);

  // 5. Dono do lead. Elegibilidade conferida agora, não quando o link nasceu.
  // A consulta também vai em try/catch: banco indisponível aqui lançaria, e o
  // 500 cairia na página pública depois da lojista já ter preenchido tudo. Mesma
  // mensagem genérica, porque não tem nada que ela possa corrigir.
  //
  // Duas portas, dois comportamentos. Com ?r=<codigo> válido, a dona é fixa: a
  // vendedora que mandou o link. Sem código, no link geral que a Gestão
  // compartilha, a candidatura entra no rodízio e passa adiante a cada dia sem
  // avaliação (ver src/lib/wholesale-rodizio.ts).
  //
  // O índice vem de uma SEQUENCE do Postgres, e é ela que elimina a corrida.
  // Ler "qual foi a última" e somar um perde quando duas lojistas enviam no
  // mesmo segundo, e as duas caem na mesma vendedora. Com formulário público
  // isso acontece sempre que a vendedora joga o link num grupo de WhatsApp.
  let sellerId: string | null;
  let rodizioIndice: number | null = null;
  try {
    const candidatos = await prisma.user.findMany({
      where: { role: "VENDAS", salesModel: "ATACADO" },
      select: { id: true, referralCode: true, role: true, salesModel: true, active: true },
    });
    sellerId = resolveReferral(input.referralCode, candidatos);

    if (sellerId === null) {
      const [linha] = await prisma.$queryRaw<{ indice: number }[]>`
        SELECT nextval('wholesale_rodizio_seq')::int AS indice
      `;
      rodizioIndice = linha?.indice ?? null;
      if (rodizioIndice !== null) {
        // Ordem estável por id. Nome muda, e ordem instável faz a mesma conta
        // dar donas diferentes em duas leituras seguidas.
        const ativas = candidatos
          .filter((c) => c.active && c.role === "VENDAS" && c.salesModel === "ATACADO")
          .sort((a, b) => a.id.localeCompare(b.id));
        // voltas = 0, porque a candidatura está chegando agora.
        sellerId = donaDoRodizio(rodizioIndice, 0, ativas)?.id ?? null;

        // Mas o rodízio passa a vez quando a sorteada está ocupada no horário
        // escolhido. O calendário do formulário mostra a união da equipe, já que
        // o link geral não tem dona até aqui, então "08:30 livre" pode ser
        // "livre para a Ana", e entregar o lead pra Bia marcaria em cima do
        // compromisso dela. Anda na ordem do rodízio, que é a mesma ordem
        // estável por id, pra não desequilibrar a fila.
        if (v.clean.presentationAt && sellerId) {
          // Const porque rodizioIndice é let: dentro do callback abaixo o
          // TypeScript perde o estreitamento de "não é nulo".
          const indice = rodizioIndice;
          const fila = ativas
            .map((_, i) => donaDoRodizio(indice, i, ativas)?.id)
            .filter((id): id is string => typeof id === "string");
          const chave = chaveDoDia(v.clean.presentationAt);
          const livres = await livresNoSlot(fila, chave, horaDaApresentacao(v.clean.presentationAt));
          sellerId = fila.find((id) => livres.includes(id)) ?? null;
          if (sellerId === null) return actionError(SLOT_OCUPADO);
        }
      }
    } else if (v.clean.presentationAt && sellerId) {
      // Com ?r=, a dona é fixa: a lojista escolheu aquela vendedora, e o
      // calendário mostrou a agenda dela. Repassar aqui entregaria o lead pra
      // outra pessoa sem ninguém ter pedido. Resta recusar o horário, o que só
      // acontece se alguém o tomou entre a tela e o envio.
      const chave = chaveDoDia(v.clean.presentationAt);
      const livres = await livresNoSlot([sellerId], chave, horaDaApresentacao(v.clean.presentationAt));
      if (livres.length === 0) return actionError(SLOT_OCUPADO);
    }
  } catch (err) {
    console.error("[atacado] falha ao carregar as vendedoras candidatas:", err);
    return actionError(GENERICO);
  }

  // 6. Grava. As imagens vão pro disco antes da linha. O nome base diz só de
  // qual campo o arquivo veio, porque o processAndSaveImage já acrescenta um
  // UUID aleatório, e é ele que garante unicidade e caminho não adivinhável
  // entre dois envios simultâneos.
  //
  // Cada chamada no try/catch dela. O sharp lança no que não consegue
  // decodificar, e o HEIC do iPhone é liberado pela validação mas não decodifica
  // em toda build do libvips. Sem o catch, esse envio seria um 500.
  let imgInsta: ProcessedImage;
  try {
    imgInsta = await processAndSaveImage(insta, {
      folder: "atacado",
      fileName: "instagram",
      ...TETOS_DE_DECODIFICACAO,
    });
  } catch (err) {
    console.error("[atacado] sharp falhou na imagem do Instagram:", err);
    return actionError(
      "Não foi possível processar a imagem do Instagram. Tente enviar um JPG ou PNG.",
    );
  }

  let imgLoja: ProcessedImage;
  try {
    imgLoja = await processAndSaveImage(loja, {
      folder: "atacado",
      fileName: "loja",
      ...TETOS_DE_DECODIFICACAO,
    });
  } catch (err) {
    console.error("[atacado] sharp falhou na foto da loja:", err);
    // A primeira imagem já está no disco e nenhuma linha vai apontar pra ela.
    // Sai junto, senão fica órfã. Mesma regra do select-finance.ts.
    await deleteUploadedFile(imgInsta.filePath).catch(() => {});
    return actionError(
      "Não foi possível processar a foto da loja. Tente enviar um JPG ou PNG.",
    );
  }

  let leadId: string;
  try {
    const lead = await prisma.wholesaleLead.create({
      select: { id: true },
      data: {
        brand,
        sellerId,
        rodizioIndice,
        ...v.clean,
        instagramImagePath: imgInsta.filePath,
        storeImagePath: imgLoja.filePath,
        // "desconhecido" é a falta de IP, não um IP. Gravado como texto, dois
        // envios sem proxy pareceriam vir do mesmo lugar e alimentariam um falso
        // sinal do código 34, tentativa de burlar cadastro.
        submittedIp: ip === "desconhecido" ? null : ip,
      },
    });
    leadId = lead.id;
  } catch (err) {
    console.error("[atacado] falha ao gravar o lead:", err);
    // Os dois arquivos foram gravados antes da linha. Se ela falhar, eles não
    // podem ficar órfãos no disco, apontados por ninguém.
    await deleteUploadedFile(imgInsta.filePath).catch(() => {});
    await deleteUploadedFile(imgLoja.filePath).catch(() => {});
    // Genérico, e não uma mensagem própria. A anterior contava pra um remetente
    // sem sessão que a escrita no banco falhou: reconhecimento de graça, e a
    // única falha pós-contenção que não ajudava em nada a lojista. As duas
    // recusas de sharp acima seguem específicas de propósito, porque ela precisa
    // saber qual foto trocar. Esta não oferece ação nenhuma, então dobrar no
    // genérico não custa nada a ela. O diagnóstico fica no console.error, que é
    // o lugar dele.
    return actionError(GENERICO);
  }

  // 7. Apresentação agendada vira tarefa da vendedora, mais o aviso.
  //
  // Depois da linha e fora do try que grava ela, de propósito. A candidatura é o
  // que não se pode perder: a lojista preencheu dezoito campos e duas fotos e
  // vai embora da página. Falha aqui, seja no quadro de tarefas, no sininho ou
  // no push, não pode desfazer nem recusar o cadastro. Então ela só vai pro log.
  //
  // Sem dona não tem a quem atribuir. Só acontece quando não existe nenhuma
  // vendedora de atacado ativa, porque o rodízio cobre o link geral. A resposta
  // continua gravada no lead e a Gestão lê na ficha ao distribuir.
  if (v.clean.presentationAt && sellerId) {
    const texto = textosDaApresentacao({
      contactName: v.clean.contactName,
      brand,
      phone: v.clean.phone,
      quando: v.clean.presentationAt,
    });
    try {
      // Topo da coluna "A Fazer", igual ao createTask. Compromisso com hora
      // marcada embaixo de uma pilha é compromisso que ela vê tarde.
      const min = await prisma.dailyTask.aggregate({
        where: { userId: sellerId, status: "A_FAZER" },
        _min: { position: true },
      });
      await prisma.dailyTask.create({
        data: {
          userId: sellerId,
          title: texto.titulo,
          // O dia da apresentação, não o de hoje. Desde 02/12/2026 a agenda é
          // um calendário, e é esta linha que põe o card na célula certa. Antes
          // da coluna existir, o compromisso de daqui a duas semanas nascia no
          // quadro de hoje. Ver textosDaApresentacao.
          //
          // v.clean.presentationAt é o instante já ancorado no fuso do negócio
          // pela validação, e o chaveDoDia lê no mesmo fuso. Então o dia aqui é
          // o dia que a lojista escolheu, não o dia UTC dele.
          scheduledOn: instanteDoDia(chaveDoDia(v.clean.presentationAt)),
          startTime: texto.horario,
          category: texto.categoria,
          notes: texto.notas,
          status: "A_FAZER",
          position: (min._min.position ?? 0) - 1,
          // O vínculo que faz a purga da LGPD levar o card junto, porque ele
          // guarda nome e telefone nas notas. É também o que o índice único
          // parcial usa pra proibir duas candidaturas no mesmo horário da mesma
          // vendedora sem proibir duas tarefas manuais no mesmo minuto.
          leadId,
        },
      });
      await prisma.notification.create({
        data: { userId: sellerId, message: texto.notificacao },
      });
    } catch (err) {
      console.error("[atacado] falha ao agendar a apresentação do lead", leadId, err);
    }
    // void e por último. O sendPushToUser nunca lança, ver o próprio módulo, e
    // esperar a rede do serviço de push atrasaria a resposta da lojista.
    void sendPushToUser(sellerId, {
      title: "Apresentação agendada",
      body: texto.push,
      url: "/vendas/tarefas",
      tag: `apresentacao-${leadId}`,
    });
  }

  return actionOk(undefined);
}
