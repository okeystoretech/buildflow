"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Plus, CalendarDays, Clock, Tag, Pencil, Trash2, ChevronLeft, ChevronRight, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { APRESENTACAO, STATUS_META } from "@/lib/agenda";
import { cn } from "@/lib/utils";

export type TaskStatus = "A_FAZER" | "FAZENDO" | "CONCLUIDA";

/**
 * Quantos cartões a coluna mostra antes de rolar por dentro: QUATRO, a pedido
 * do dono. Sem teto uma coluna com trinta tarefas empurrava as outras duas
 * para fora da tela e obrigava a rolar a página inteira para ler "Concluída".
 *
 * O número vem medido no navegador em 03/12/2026: o cartão vai de 155px (sem
 * observação) a 192px (com as duas linhas que o `line-clamp-2` abaixo
 * permite), e o `gap-2` são 8px. O teto é o do cartão ALTO — 4 × 192 + 3 × 8
 * = 792px ≈ 49.5rem — para que quatro caibam inteiros no pior caso; medido
 * pelo cartão baixo, uma coluna de cartões com observação mostraria três e um
 * pedaço. Em `rem` e não em `px` porque quem aumenta a fonte do sistema
 * aumenta o cartão junto.
 *
 * shortcut: é altura, não contagem — com cartões baixos cabem quatro inteiros
 * e um pedaço do quinto, que é justamente o que avisa que há mais. Se o dono
 * quiser quatro EXATOS em qualquer caso, medir os filhos no cliente
 * (ResizeObserver) em vez de fixar o teto.
 */
const ALTURA_DA_COLUNA = "max-h-[49.5rem]";

export interface TaskCard {
  id: string;
  title: string;
  /** O dia da tarefa, "AAAA-MM-DD". Ver `DailyTask.scheduledOn`. */
  scheduledOn: string;
  startTime: string | null;
  endTime: string | null;
  category: string | null;
  notes: string | null;
  status: TaskStatus;
  ownerName: string | null; // preenchido só para a Gestão
  /** Nasceu de uma candidatura do formulário público (`DailyTask.leadId`). */
  deCandidatura: boolean;
  /** Ver `censurado` em `tarefa-client.tsx`: trava título e observações. */
  censurado: boolean;
}

// Colunas do quadro. Rótulo e cores vêm de `STATUS_META`, que o CALENDÁRIO
// também usa: as duas vistas desenham a mesma etapa, e com dois mapas
// "Fazendo" seria âmbar numa e outra coisa na outra sem ninguém notar.
const COLUMNS: { status: TaskStatus; label: string; header: string; dot: string }[] = (
  ["A_FAZER", "FAZENDO", "CONCLUIDA"] as const
).map((status) => ({
  status,
  label: STATUS_META[status].label,
  header: STATUS_META[status].chip,
  dot: STATUS_META[status].ponto,
}));

const ORDER: TaskStatus[] = ["A_FAZER", "FAZENDO", "CONCLUIDA"];

interface FormState {
  id?: string;
  /** Opcional: tarefa nova nunca nasce de candidatura, logo nunca censurada. */
  censurado?: boolean;
  title: string;
  scheduledOn: string;
  startTime: string;
  endTime: string;
  category: string;
  notes: string;
}

// O dia nasce em HOJE, que vem do servidor: `new Date()` no navegador usaria o
// fuso de quem olha, e um celular em outro fuso criaria a tarefa na véspera.
const emptyForm = (hoje: string): FormState => ({
  title: "",
  scheduledOn: hoje,
  startTime: "",
  endTime: "",
  category: "",
  notes: "",
});

export function TasksBoard({
  cards,
  canManage,
  hoje,
}: {
  cards: TaskCard[];
  canManage?: boolean;
  /** "AAAA-MM-DD" no fuso do negócio, calculado no servidor. */
  hoje: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm(hoje));

  const byStatus = useMemo(() => {
    const map: Record<TaskStatus, TaskCard[]> = { A_FAZER: [], FAZENDO: [], CONCLUIDA: [] };
    for (const c of cards) map[c.status].push(c);
    return map;
  }, [cards]);

  function openCreate() {
    setForm(emptyForm(hoje));
    setError(null);
    setFormOpen(true);
  }

  function openEdit(card: TaskCard) {
    setForm({
      id: card.id,
      // `censurado`: o mesmo travamento da ficha do calendario. O formulario e
      // semeado com o que a TELA mostra, e o titulo e as notas de um card de
      // candidatura vem escondidos para quem nao e da ferramenta de atacado —
      // editaveis, um Salvar gravaria o texto neutro por cima do nome e do
      // WhatsApp da lojista. `updateTask` recusa a escrita; isto e para o campo
      // nao mentir que aceita.
      censurado: card.censurado,
      title: card.title,
      scheduledOn: card.scheduledOn,
      startTime: card.startTime ?? "",
      endTime: card.endTime ?? "",
      category: card.category ?? "",
      notes: card.notes ?? "",
    });
    setError(null);
    setFormOpen(true);
  }

  function submitForm() {
    setError(null);
    if (!form.title.trim()) { setError("Informe o título da tarefa."); return; }
    start(async () => {
      const mod = await import("@/lib/actions/tasks");
      const payload = {
        title: form.title,
        scheduledOn: form.scheduledOn,
        startTime: form.startTime,
        endTime: form.endTime,
        category: form.category,
        notes: form.notes,
      };
      const res = form.id
        // `censurado` viaja junto: ele diz que ESTE payload foi semeado com o
        // texto censurado, o que o servidor não consegue saber olhando o
        // estado de agora. Ver a nota em `updateTaskSchema`.
        ? await mod.updateTask({ ...payload, id: form.id, censurado: !!form.censurado })
        : await mod.createTask(payload);
      if (res.ok) { setFormOpen(false); setForm(emptyForm(hoje)); router.refresh(); }
      else setError(res.error);
    });
  }

  function move(card: TaskCard, dir: -1 | 1) {
    const idx = ORDER.indexOf(card.status);
    const next = ORDER[idx + dir];
    if (!next) return;
    setError(null);
    start(async () => {
      const mod = await import("@/lib/actions/tasks");
      const res = await mod.moveTask({ id: card.id, status: next });
      if (res.ok) router.refresh(); else setError(res.error);
    });
  }

  function remove(card: TaskCard) {
    setError(null);
    start(async () => {
      const mod = await import("@/lib/actions/tasks");
      const res = await mod.deleteTask(card.id);
      if (res.ok) router.refresh(); else setError(res.error);
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {cards.length} {cards.length === 1 ? "tarefa" : "tarefas"} no total
        </p>
        <Button variant="vendas" size="sm" onClick={openCreate}>
          <Plus className="h-4 w-4" /> Nova tarefa
        </Button>
      </div>

      {error && (
        <p className="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {COLUMNS.map((col) => {
          const list = byStatus[col.status];
          return (
            <div key={col.status} className="flex flex-col">
              <div className={`mb-2 flex items-center justify-between rounded-lg border px-2.5 py-1.5 ${col.header}`}>
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${col.dot}`} />
                  {col.label}
                </span>
                <span className="font-data rounded-full bg-background/60 px-1.5 text-[11px]">{list.length}</span>
              </div>

              {/* `relative` NÃO é enfeite: sem ele a coluna rola por dentro
                  mas os cartões recortados (que entram com `animate-fade-in-up`)
                  continuam contando para a área rolável do DOCUMENTO, e a
                  página ganha centenas de pixels de nada embaixo do rodapé.
                  Mesma razão do quadro de Acompanhamento.
                  `-mr-1 pr-1`: a barra fica ao lado da sombra do cartão, não
                  por cima dela. */}
              <div className={cn("kanban-scroll relative -mr-1 flex flex-col gap-2 overflow-y-auto pr-1", ALTURA_DA_COLUNA)}>
                {list.map((card) => (
                  <TaskItem
                    key={card.id}
                    card={card}
                    hoje={hoje}
                    canManage={canManage}
                    pending={pending}
                    onEdit={() => openEdit(card)}
                    onDelete={() => remove(card)}
                    onLeft={col.status !== "A_FAZER" ? () => move(card, -1) : undefined}
                    onRight={col.status !== "CONCLUIDA" ? () => move(card, 1) : undefined}
                  />
                ))}
                {list.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border/50 py-6 text-center text-[11px] text-muted-foreground/50">
                    Nenhuma tarefa
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {formOpen && (
        <Modal onClose={() => setFormOpen(false)}>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-bold">{form.id ? "Editar tarefa" : "Nova tarefa"}</h2>
            <button onClick={() => setFormOpen(false)} className="text-2xl leading-none text-muted-foreground">×</button>
          </div>

          <div className="space-y-3">
            <Field label="Título">
              <Input placeholder="Ex: Ligar para cliente X" disabled={!!form.censurado}
                value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} autoFocus />
            </Field>

            {/* O DIA é obrigatório desde que a tela virou calendário: tarefa
                sem dia não tem célula onde aparecer. Primeiro campo depois do
                título porque é a pergunta seguinte — "quando?". */}
            <Field label="Dia">
              <Input type="date" value={form.scheduledOn}
                onChange={(e) => setForm({ ...form, scheduledOn: e.target.value })} />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="Horário de início">
                <Input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
              </Field>
              <Field label="Horário de fim">
                <Input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
              </Field>
            </div>

            <Field label="Categoria">
              <Input placeholder="Ex: Ligação, Visita, Pós-venda..."
                value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
            </Field>

            <Field label="Observações">
              <textarea
                className="min-h-[80px] w-full rounded-lg border border-input bg-background p-3 text-sm disabled:opacity-60"
                placeholder="Detalhes da tarefa (opcional)..."
                disabled={!!form.censurado}
                value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </Field>

            {/* Diz POR QUE está travado, igual à ficha do calendário. Campo
                desabilitado sem motivo visível manda a pessoa procurar o que
                ela fez de errado — e o `<textarea>` cru, sem o
                `disabled:opacity-60` acima, parecia editável e só recusava as
                teclas. */}
            {form.censurado && (
              <p className="text-xs text-muted-foreground">
                Título e observações deste compromisso são da candidatura e só a equipe de Atacado
                os edita. O dia, a hora e a categoria continuam seus.
              </p>
            )}

            {error && <p className="text-sm text-destructive">{error}</p>}

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => setFormOpen(false)} disabled={pending}>Cancelar</Button>
              <Button variant="vendas" onClick={submitForm} disabled={pending || !form.title.trim()}>
                {pending ? "Salvando..." : form.id ? "Salvar" : "Criar tarefa"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function TaskItem({
  card, hoje, canManage, pending, onEdit, onDelete, onLeft, onRight,
}: {
  card: TaskCard;
  hoje: string;
  canManage?: boolean;
  pending: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onLeft?: () => void;
  onRight?: () => void;
}) {
  const [confirmDel, setConfirmDel] = useState(false);
  const horario = card.startTime || card.endTime
    ? `${card.startTime ?? "?"}${card.endTime ? ` – ${card.endTime}` : ""}`
    : null;
  // O DIA no card do quadro: o quadro mostra a fila inteira, de qualquer data,
  // e sem esta linha "Retornar as 4 cotações" podia ser de hoje ou de outubro.
  // Era essa cegueira que obrigava a apresentação a escrever a data no título.
  const dia = card.scheduledOn === hoje ? "Hoje" : card.scheduledOn.split("-").reverse().join("/");

  return (
    <div
      className={cn(
        "card-hover rounded-xl border border-border bg-card p-3 shadow-sm animate-fade-in-up",
        // No quadro a coluna já diz a etapa, então o azul não disputa com ela:
        // aqui ele só separa o compromisso com lojista do lembrete da casa.
        card.deCandidatura && APRESENTACAO.borda,
      )}
    >
      <div className="mb-1 flex items-start justify-between gap-2">
        <p className="text-sm font-semibold leading-snug">{card.title}</p>
        {canManage && (
          <div className="flex shrink-0 gap-1">
            <button onClick={onEdit} disabled={pending} title="Editar"
              className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50">
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button onClick={() => setConfirmDel(true)} disabled={pending} title="Excluir"
              className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-50">
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        <p className="flex items-center gap-1.5">
          <CalendarDays className="h-3 w-3 shrink-0" />
          <span className={cn(card.scheduledOn === hoje && "font-semibold text-foreground")}>{dia}</span>
          {horario && (
            <>
              <Clock className="ml-1 h-3 w-3 shrink-0" /> {horario}
            </>
          )}
        </p>
        {card.category && (
          <p className="flex items-center gap-1.5">
            <Tag className="h-3 w-3 shrink-0" />
            <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-foreground/70">{card.category}</span>
          </p>
        )}
        {/* `line-clamp-2` como no card do Cronograma: observação é texto livre,
            e uma com dez linhas sozinha passava do teto da coluna — "quatro
            cartões visíveis" viraria um. O texto inteiro está na ficha, a um
            clique. */}
        {card.notes && <p className="line-clamp-2 whitespace-pre-wrap leading-snug">{card.notes}</p>}
        {card.ownerName && (
          <p className="pt-0.5 text-[10px] italic text-muted-foreground/70">por {card.ownerName}</p>
        )}
      </div>

      {canManage && (
        <div className="mt-2 flex items-center justify-between border-t border-border/60 pt-2">
          <button onClick={onLeft} disabled={pending || !onLeft} title="Voltar etapa"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary disabled:opacity-30">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button onClick={onRight} disabled={pending || !onRight} title="Avançar etapa"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-vendas/15 text-vendas-text hover:bg-vendas/25 disabled:opacity-30">
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {confirmDel && (
        <Modal onClose={() => setConfirmDel(false)}>
          <div className="mb-2 flex items-center gap-2">
            <X className="h-5 w-5 text-destructive" />
            <h2 className="text-lg font-bold">Excluir tarefa?</h2>
          </div>
          <p className="mb-4 text-sm text-muted-foreground">
            &quot;{card.title}&quot; será removida. Esta ação não pode ser desfeita.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmDel(false)} disabled={pending}>Cancelar</Button>
            <Button variant="destructive" onClick={() => { setConfirmDel(false); onDelete(); }} disabled={pending}>Excluir</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label className="block text-xs font-medium text-foreground">{label}</label>
      {children}
    </div>
  );
}

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl animate-scale-in" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
