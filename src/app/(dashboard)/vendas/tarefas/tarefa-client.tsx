"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, Download, MessageCircle, Plus, Trash2, Undo2, User } from "lucide-react";
import { Modal } from "@/components/shared/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { APRESENTACAO, STATUS_META, etapaAnterior, horaCurta, proximaEtapa } from "@/lib/agenda";
import {
  ACCEPT_VIDEO,
  MAX_VIDEO_MB,
  recusaDoVideo,
  tamanhoLegivel,
} from "@/lib/apresentacao-video";
import { cn } from "@/lib/utils";

/**
 * O CARD e o FORMULÁRIO da Agenda de Tarefas — as únicas partes que precisam
 * de JavaScript.
 *
 * A grade inteira (células, horas, navegação) é desenhada no SERVIDOR e
 * navegada por `<Link>`, como no Cronograma de Conteúdo: trocar de mês é
 * navegação, e mandar um componente cliente ao navegador só para reescrever a
 * URL é pagar caro por um link. Vem para cá só o que depende de clique com
 * estado: abrir a ficha, editar, avançar a etapa, excluir.
 *
 * NÃO HÁ ARRASTAR. Remarcar é editar o campo "Dia" na ficha. Arrastar entre
 * células parece barato e não é: exige medir a grade, tratar o toque no
 * celular, desfazer o movimento quando a action falha e decidir o que acontece
 * ao soltar sobre uma célula cheia. O campo de data faz a mesma coisa com um
 * `<input type="date">` que já funciona no teclado e no leitor de tela.
 *
 * shortcut: remarcar pelo campo de data em vez de arrastar; trocar quando
 * alguém estiver remarcando muitas tarefas por dia e o modal virar o gargalo.
 */

export interface TarefaDaAgenda {
  id: string;
  title: string;
  /** O dia, "AAAA-MM-DD", já no fuso do negócio (ver `chaveDoDia`). */
  chave: string;
  startTime: string | null;
  endTime: string | null;
  category: string | null;
  notes: string | null;
  status: string;
  /** Só a Gestão recebe: é ela que vê o quadro de todas. */
  ownerName: string | null;
  /** Nasceu de uma candidatura do formulário público (`DailyTask.leadId`). */
  deCandidatura: boolean;
  /**
   * O título e as notas deste card foram ESCONDIDOS de quem está olhando (ver
   * `cardFoiCensurado`). Os dois campos ficam travados, porque o formulário é
   * semeado com o que a tela mostra: editável, um Salvar gravaria o texto
   * neutro por cima do nome e do WhatsApp da lojista. O servidor recusa a
   * escrita de todo jeito — isto é para o campo não mentir que aceita.
   */
  censurado: boolean;
  /**
   * O que a vendedora precisa para FALAR com a lojista, só nos cards de
   * candidatura. `null` na tarefa escrita à mão, que não tem lojista nenhuma.
   */
  contato: {
    /** A candidatura por trás do card, para a action de confirmação. */
    leadId: string;
    /**
     * A lojista confirmou que vem?
     *
     * `null` é "ninguém perguntou ainda", e não "não vem" — é o que separa a
     * candidatura antiga, anterior à pergunta, daquela em que a lojista disse
     * que não. Os dois botões saem sem marca nenhuma enquanto está `null`.
     */
    confirmada: boolean | null;
    /**
     * Quem abriu a ficha pode responder essa pergunta?
     *
     * ESPELHA `canDecideLead` SOBRE O LEAD, e não o dono do card — as duas
     * coisas se descolam. A Gestão abre o card de qualquer vendedora e pode;
     * uma vendedora cuja candidatura ainda não tinha apresentação e andou no
     * rodízio fica com o card e sem o lead. Mostrar os botões para ela seria
     * oferecer dois botões que só sabem recusar.
     */
    podeConfirmar: boolean;
    marca: "OKEY" | "LOV_CLUB";
    nomeDaMarca: string;
    /** O `wa.me` já com a mensagem; `null` se o telefone estiver ilegível. */
    whatsapp: string | null;
    telefone: string;
    /** O vídeo que a vendedora já definiu para esta marca, se houver. */
    video: { url: string; sizeBytes: number } | null;
    /**
     * Quem abriu a ficha é a DONA do card?
     *
     * O vídeo é da vendedora, e a rota de upload grava sempre na conta de quem
     * envia. Com o campo visível para a Gestão, ela subiria um vídeo na CONTA
     * DELA ao abrir o card de outra pessoa: a vendedora nunca o veria, e a
     * Gestão acharia que resolveu. Sem dona (`false`) o bloco fica de leitura.
     */
    podeDefinir: boolean;
  } | null;
}

interface FormState {
  title: string;
  scheduledOn: string;
  startTime: string;
  endTime: string;
  category: string;
  notes: string;
}

const vazio = (chave: string): FormState => ({
  title: "",
  scheduledOn: chave,
  startTime: "",
  endTime: "",
  category: "",
  notes: "",
});

/* ---------------------------------------------------------------- o card */

export function CardDaTarefa({ tarefa }: { tarefa: TarefaDaAgenda }) {
  const [aberto, setAberto] = useState(false);
  const meta = STATUS_META[tarefa.status] ?? STATUS_META.A_FAZER;
  const concluida = tarefa.status === "CONCLUIDA";

  return (
    <>
      <button
        type="button"
        onClick={() => setAberto(true)}
        className={cn(
          "flex w-full items-center gap-1.5 rounded-md border px-1.5 py-1 text-left text-[0.6875rem] leading-tight transition-[filter] hover:brightness-95 dark:hover:brightness-125",
          tarefa.deCandidatura ? APRESENTACAO.chip : meta.chip,
        )}
      >
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", meta.ponto)} aria-hidden />
        {horaCurta(tarefa.startTime) && (
          <span className="shrink-0 font-data opacity-80">{horaCurta(tarefa.startTime)}</span>
        )}
        {/* CONCLUÍDA SAI RISCADA, e não só com outra cor: numa célula cheia a
            diferença entre dois chips coloridos some, e o risco se lê de
            relance. A etiqueta de etapa vai no `sr-only` porque a cor sozinha
            não diz nada a quem não a enxerga. */}
        <span className={cn("truncate font-medium", concluida && "line-through opacity-70")}>
          {tarefa.title}
        </span>
        <span className="sr-only">
          {tarefa.deCandidatura && `— ${APRESENTACAO.label} `}— {meta.label}
        </span>
      </button>
      {aberto && <FichaDaTarefa tarefa={tarefa} onClose={() => setAberto(false)} />}
    </>
  );
}

/* --------------------------------------------------------------- a ficha */

function FichaDaTarefa({ tarefa, onClose }: { tarefa: TarefaDaAgenda; onClose: () => void }) {
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [erro, setErro] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({
    title: tarefa.title,
    scheduledOn: tarefa.chave,
    startTime: tarefa.startTime ?? "",
    endTime: tarefa.endTime ?? "",
    category: tarefa.category ?? "",
    notes: tarefa.notes ?? "",
  });

  const proxima = proximaEtapa(tarefa.status);
  const anterior = etapaAnterior(tarefa.status);
  const meta = STATUS_META[tarefa.status] ?? STATUS_META.A_FAZER;

  const executar = (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setErro(null);
    iniciar(async () => {
      const res = await fn();
      if (res.ok) {
        router.refresh();
        onClose();
      } else setErro(res.error ?? "Não foi possível concluir a ação.");
    });
  };

  function mover(status: string) {
    executar(async () => {
      const mod = await import("@/lib/actions/tasks");
      return mod.moveTask({ id: tarefa.id, status });
    });
  }

  function salvar() {
    if (!form.title.trim()) {
      setErro("Informe o título da tarefa.");
      return;
    }
    executar(async () => {
      const mod = await import("@/lib/actions/tasks");
      // `censurado` viaja junto: ele diz que ESTE payload foi semeado com o
      // texto censurado, o que o servidor não consegue saber olhando o estado
      // de agora. Ver a nota em `updateTaskSchema`.
      return mod.updateTask({ ...form, id: tarefa.id, censurado: tarefa.censurado });
    });
  }

  function excluir() {
    executar(async () => {
      const mod = await import("@/lib/actions/tasks");
      return mod.deleteTask(tarefa.id);
    });
  }

  return (
    <Modal onClose={onClose} largura="max-w-lg">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold leading-tight">{tarefa.title}</h2>
            {tarefa.ownerName && (
              <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                <User className="h-3 w-3" aria-hidden />
                {tarefa.ownerName}
              </p>
            )}
          </div>
          <span
            className={cn("shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold", meta.chip)}
          >
            {meta.label}
          </span>
        </div>

        {/* A EXECUÇÃO VEM ANTES DA EDIÇÃO: abrir a ficha de uma tarefa do dia é,
            quase sempre, dizer que ela andou. Trocar título e horário é o caso
            raro, e fica embaixo. */}
        {(proxima || anterior) && (
          <div className="flex flex-wrap gap-2">
            {proxima && (
              <Button type="button" size="sm" disabled={pendente} onClick={() => mover(proxima)}>
                <Check className="mr-1.5 h-4 w-4" aria-hidden />
                {proxima === "FAZENDO" ? "Começar" : "Concluir"}
              </Button>
            )}
            {anterior && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pendente}
                onClick={() => mover(anterior)}
              >
                <Undo2 className="mr-1.5 h-4 w-4" aria-hidden />
                Voltar para {STATUS_META[anterior].label}
              </Button>
            )}
          </div>
        )}

        {tarefa.contato && <BlocoDaLojista contato={tarefa.contato} />}

        <CamposDaTarefa form={form} setForm={setForm} censurado={tarefa.censurado} />

        {erro && <p className="text-sm text-destructive">{erro}</p>}

        <div className="flex items-center justify-between gap-2 border-t border-border pt-4">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pendente}
            onClick={excluir}
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="mr-1.5 h-4 w-4" aria-hidden />
            Excluir
          </Button>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={pendente}>
              Fechar
            </Button>
            <Button type="button" size="sm" onClick={salvar} disabled={pendente}>
              Salvar
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------- a lojista e o vídeo */

type Contato = NonNullable<TarefaDaAgenda["contato"]>;

/**
 * O QUE A VENDEDORA FAZ COM ESTE CARD: abre a conversa e manda o vídeo.
 *
 * Os dois juntos, e nesta ordem, porque é uma ação só partida em duas pelo
 * WhatsApp: `wa.me` só carrega TEXTO, então o vídeo vai anexado à mão. O botão
 * abre a conversa com a mensagem pronta; o vídeo fica logo abaixo, para ela
 * baixar e arrastar. Separá-los em telas diferentes obrigaria a ir e voltar no
 * meio de uma conversa aberta no celular.
 *
 * O VÍDEO É POR VENDEDORA E POR MARCA, e não por lojista: ela o define uma vez
 * e todo card daquela marca passa a oferecê-lo. É o reenviar a cada lojista que
 * o campo existe para eliminar — e é por isso que trocar o vídeo aqui troca em
 * todos os cards daquela marca, o que o texto embaixo do campo diz em voz alta.
 */
function BlocoDaLojista({ contato }: { contato: Contato }) {
  const router = useRouter();
  const [video, setVideo] = useState(contato.video);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [confirmada, setConfirmada] = useState(contato.confirmada);
  const [confirmando, iniciarConfirmacao] = useTransition();

  /**
   * A resposta da lojista. NÃO fecha a ficha, ao contrário do `executar` lá
   * em cima: a vendedora costuma responder isto com a conversa aberta e ainda
   * precisa do vídeo logo abaixo.
   */
  function responder(valor: boolean) {
    // Clicar no botão já marcado não tem o que gravar. Voltar para "ninguém
    // perguntou" não existe de propósito: errou o botão, clica no outro.
    if (confirmada === valor) return;
    setErro(null);
    iniciarConfirmacao(async () => {
      const mod = await import("@/lib/actions/wholesale-leads");
      const res = await mod.setPresentationConfirmed({
        leadId: contato.leadId,
        confirmed: valor,
      });
      if (!res.ok) {
        setErro(res.error ?? "Não foi possível registrar a resposta.");
        return;
      }
      setConfirmada(valor);
      // O KPI "Confirmadas" e a coluna "Agendou" vivem em OUTRA tela; aqui o
      // refresh é para a própria grade reler o card.
      router.refresh();
    });
  }

  async function enviar(input: HTMLInputElement) {
    const arquivo = input.files?.[0];
    // Esvazia o campo já: sem isto, escolher o MESMO arquivo de novo depois de
    // um erro não dispara `change` e a tela parece travada.
    input.value = "";
    if (!arquivo) return;

    // A MESMA REGRA DO SERVIDOR, importada e não reescrita: recusar aqui
    // poupa a vendedora de esperar 50 MB subirem pela rede do celular para
    // ler a recusa no fim.
    const recusa = recusaDoVideo(arquivo);
    if (recusa) {
      setErro(recusa);
      return;
    }

    setErro(null);
    setEnviando(true);
    try {
      // O arquivo CRU no corpo: `FormData` aqui só acrescentaria um parser dos
      // dois lados para separar um campo só.
      const res = await fetch(`/api/vendas/apresentacao-video?marca=${contato.marca}`, {
        method: "POST",
        headers: { "Content-Type": arquivo.type },
        body: arquivo,
      });
      const corpo = (await res.json().catch(() => null)) as
        | { url?: string; sizeBytes?: number; error?: string }
        | null;
      if (!res.ok || !corpo?.url) {
        setErro(corpo?.error ?? "Não foi possível enviar o vídeo.");
        return;
      }
      setVideo({ url: corpo.url, sizeBytes: corpo.sizeBytes ?? arquivo.size });
      // Para os OUTROS cards desta marca já abertos na mesma tela lerem o
      // vídeo novo: ele não é deste card, é da vendedora.
      router.refresh();
    } catch {
      setErro("Não foi possível enviar agora. Confira a conexão.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-blue-500/40 bg-blue-500/5 p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Apresentação {contato.nomeDaMarca}
      </p>

      {contato.whatsapp ? (
        <Button type="button" size="sm" asChild>
          {/* `target` + `rel`: o WhatsApp Web abre em aba nova, e sem o `rel` a
              página aberta ganha referência a esta pelo `window.opener`. */}
          <a href={contato.whatsapp} target="_blank" rel="noopener noreferrer">
            <MessageCircle className="mr-1.5 h-4 w-4" aria-hidden />
            Falar no WhatsApp — {contato.telefone}
          </a>
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          O telefone da candidatura ({contato.telefone}) não é um número válido.
        </p>
      )}

      {/* LOGO DEPOIS DO BOTÃO DA CONVERSA, e não no fim do bloco: a resposta é
          o desfecho da ligação que o botão acima abre, e é nesse momento que a
          vendedora tem a informação na mão. */}
      {contato.podeConfirmar ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-muted-foreground">A cliente confirmou?</p>
          <Button
            type="button"
            size="sm"
            variant={confirmada === true ? "default" : "outline"}
            disabled={confirmando}
            aria-pressed={confirmada === true}
            onClick={() => responder(true)}
          >
            Sim
          </Button>
          <Button
            type="button"
            size="sm"
            variant={confirmada === false ? "secondary" : "outline"}
            disabled={confirmando}
            aria-pressed={confirmada === false}
            onClick={() => responder(false)}
          >
            Não
          </Button>
        </div>
      ) : (
        // SEM BOTÃO, MAS COM A RESPOSTA: quem não pode responder ainda precisa
        // saber se a apresentação está de pé — é o que decide se ela aparece.
        <p className="text-sm text-muted-foreground">
          {confirmada === true
            ? "A cliente confirmou a apresentação."
            : confirmada === false
              ? "A cliente não confirmou a apresentação."
              : "Ainda ninguém perguntou se a cliente confirma."}{" "}
          Quem responde é a dona da candidatura.
        </p>
      )}

      {video ? (
        <div className="space-y-2">
          {/* `preload="metadata"`: carregar o vídeo inteiro ao abrir a ficha
              gastaria a franquia da vendedora para um arquivo que, na maioria
              das vezes, ela só vai baixar. */}
          <video
            src={video.url}
            controls
            preload="metadata"
            className="w-full rounded-md border border-border bg-black"
          />
          <div className="flex flex-wrap items-center gap-2">
            {/* `download` para o arquivo ir para a galeria/pasta: é de lá que
                ela o anexa no WhatsApp. */}
            <Button type="button" size="sm" variant="outline" asChild>
              <a href={video.url} download>
                <Download className="mr-1.5 h-4 w-4" aria-hidden />
                Baixar para anexar
              </a>
            </Button>
            <span className="text-xs text-muted-foreground">{tamanhoLegivel(video.sizeBytes)}</span>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {contato.podeDefinir
            ? `Você ainda não definiu o seu vídeo da ${contato.nomeDaMarca}.`
            : `A vendedora ainda não definiu o vídeo dela da ${contato.nomeDaMarca}.`}
        </p>
      )}

      {contato.podeDefinir ? (
        <label className="block">
          <span className="text-xs text-muted-foreground">
            {video ? "Trocar o vídeo" : "Enviar o vídeo"} (.mp4, .mov ou .webm, até{" "}
            {MAX_VIDEO_MB} MB)
          </span>
          <input
            type="file"
            accept={ACCEPT_VIDEO}
            disabled={enviando}
            onChange={(e) => void enviar(e.currentTarget)}
            className="mt-1 block w-full text-xs file:mr-2 file:rounded-md file:border file:border-border file:bg-secondary file:px-2 file:py-1 file:text-xs file:font-medium disabled:opacity-50"
          />
          <span className="mt-1 block text-xs text-muted-foreground">
            Vale para todas as suas apresentações da {contato.nomeDaMarca}.
          </span>
        </label>
      ) : (
        <p className="text-xs text-muted-foreground">
          O vídeo é definido pela vendedora dona do card.
        </p>
      )}

      {enviando && <p className="text-sm text-muted-foreground">Enviando o vídeo…</p>}
      {erro && <p className="text-sm text-destructive">{erro}</p>}
    </div>
  );
}

/* -------------------------------------------------------------- os campos */

function CamposDaTarefa({
  form,
  setForm,
  censurado = false,
}: {
  form: FormState;
  setForm: (f: FormState) => void;
  /** Trava título e observações; remarcar dia, hora e categoria continua livre. */
  censurado?: boolean;
}) {
  const definir = (campo: keyof FormState, valor: string) => setForm({ ...form, [campo]: valor });

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="space-y-1 sm:col-span-2">
        <span className="text-xs font-medium text-muted-foreground">Título</span>
        <Input
          value={form.title}
          onChange={(e) => definir("title", e.target.value)}
          maxLength={200}
          disabled={censurado}
          placeholder="O que precisa ser feito"
        />
      </label>
      <label className="space-y-1">
        {/* É POR AQUI QUE SE REMARCA — ver a nota no topo do arquivo. */}
        <span className="text-xs font-medium text-muted-foreground">Dia</span>
        <Input
          type="date"
          value={form.scheduledOn}
          onChange={(e) => definir("scheduledOn", e.target.value)}
        />
      </label>
      <label className="space-y-1">
        <span className="text-xs font-medium text-muted-foreground">Categoria</span>
        <Input
          value={form.category}
          onChange={(e) => definir("category", e.target.value)}
          maxLength={60}
          placeholder="Opcional"
        />
      </label>
      <label className="space-y-1">
        <span className="text-xs font-medium text-muted-foreground">Início</span>
        <Input
          type="time"
          value={form.startTime}
          onChange={(e) => definir("startTime", e.target.value)}
        />
      </label>
      <label className="space-y-1">
        <span className="text-xs font-medium text-muted-foreground">Fim</span>
        <Input
          type="time"
          value={form.endTime}
          onChange={(e) => definir("endTime", e.target.value)}
        />
      </label>
      <label className="space-y-1 sm:col-span-2">
        <span className="text-xs font-medium text-muted-foreground">Observações</span>
        {/* `resize-none`: nenhum campo de texto deste sistema é redimensionável,
            e é por isso que ele tem limite de caracteres em vez de alça. */}
        <textarea
          value={form.notes}
          onChange={(e) => definir("notes", e.target.value)}
          maxLength={1000}
          rows={3}
          disabled={censurado}
          className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          placeholder="Opcional"
        />
      </label>
      {/* Diz POR QUE está travado. Campo desabilitado sem motivo visível manda
          a pessoa procurar o que ela fez de errado. */}
      {censurado && (
        <p className="text-xs text-muted-foreground sm:col-span-2">
          Título e observações deste compromisso são da candidatura e só a equipe de Atacado os
          edita. O dia, a hora e a categoria continuam seus.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ nova tarefa */

function NovaTarefaModal({ chave, onClose }: { chave: string; onClose: () => void }) {
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [erro, setErro] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(vazio(chave));

  function criar() {
    setErro(null);
    if (!form.title.trim()) {
      setErro("Informe o título da tarefa.");
      return;
    }
    iniciar(async () => {
      const mod = await import("@/lib/actions/tasks");
      const res = await mod.createTask(form);
      if (res.ok) {
        router.refresh();
        onClose();
      } else setErro(res.error);
    });
  }

  return (
    <Modal onClose={onClose} largura="max-w-lg">
      <div className="space-y-4">
        <h2 className="text-lg font-bold">Nova tarefa</h2>
        {/* Sem `censurado`: tarefa nova não nasce de candidatura. */}
        <CamposDaTarefa form={form} setForm={setForm} />
        {erro && <p className="text-sm text-destructive">{erro}</p>}
        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={pendente}>
            Cancelar
          </Button>
          <Button type="button" size="sm" onClick={criar} disabled={pendente}>
            Criar
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** O botão do cabeçalho. `chave` é o dia que a visão está ancorada. */
export function NovaTarefa({ chave }: { chave: string }) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <Button type="button" size="sm" onClick={() => setAberto(true)}>
        <Plus className="mr-1.5 h-4 w-4" aria-hidden />
        Nova tarefa
      </Button>
      {aberto && <NovaTarefaModal chave={chave} onClose={() => setAberto(false)} />}
    </>
  );
}

/**
 * O "+" da célula. Fica invisível até o `hover` da célula (que carrega
 * `group/dia`) para não encher 42 células com 42 botões — mas reaparece no
 * `focus-visible`: escondido também do teclado, criar pelo dia seria
 * inalcançável para quem não usa mouse.
 */
export function NovaTarefaNoDia({ chave }: { chave: string }) {
  const [aberto, setAberto] = useState(false);
  const [dia, mes, ano] = [chave.slice(8), chave.slice(5, 7), chave.slice(0, 4)];
  return (
    <>
      <button
        type="button"
        onClick={() => setAberto(true)}
        aria-label={`Nova tarefa em ${dia}/${mes}/${ano}`}
        className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-secondary hover:text-foreground focus-visible:opacity-100 group-hover/dia:opacity-100"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
      </button>
      {aberto && <NovaTarefaModal chave={chave} onClose={() => setAberto(false)} />}
    </>
  );
}
