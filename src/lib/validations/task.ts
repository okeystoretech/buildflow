import { z } from "@/lib/zod";

// Apagar campo aqui é escrever null. Nunca undefined.
//
// Isto vai direto pro prisma.dailyTask.update, e lá undefined quer dizer "não
// encosta nessa coluna". Enquanto o vazio virava undefined, apagar o horário e
// clicar em Salvar fechava o modal todo contente e o valor antigo voltava no
// refresh. A tela mentindo que salvou. Depois a categoria e as observações
// passaram a virar "" em vez de null, que é pior do jeito mais chato possível:
// a tela mostra igual, as consultas não.
//
// O undefined continua sendo o certo pra coluna que o cliente nem mandou:
// disso que o veto do card censurado vive. Os dois convivem, a diferença é
// invisível na tela, e quem segura é scripts/checks/task-validation.ts.

// Hora em "HH:MM", 24h. Pode ficar vazio.
const horaOpcional = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use o formato HH:MM.")
  .optional()
  .or(z.string().trim().length(0).transform(() => null));

export const TASK_STATUSES = ["A_FAZER", "FAZENDO", "CONCLUIDA"] as const;

// O dia da tarefa, "AAAA-MM-DD". Virou obrigatório quando o quadro virou
// calendário, por um motivo bem direto: tarefa sem dia não tem célula onde
// morar, então ela simplesmente some da tela e ninguém reclama. A action
// converte pra meia-noite no fuso do negócio.
//
// Este regex só olha a forma. "2026-02-31" passa lisinho por aqui. Quem recusa
// é o diaValido na action, que tem a conversão capaz de dizer se a data existe
// neste universo.
const diaObrigatorio = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Escolha o dia da tarefa.");

export const createTaskSchema = z.object({
  title: z.string().trim().min(1, "Título obrigatório.").max(200, "Título muito longo."),
  scheduledOn: diaObrigatorio,
  startTime: horaOpcional,
  endTime: horaOpcional,
  // O transform vem depois do max de propósito, senão o texto gigante virava
  // null antes de alguém medir e passava calado. Pega também o campo só com
  // espaços, que é alguém apagando sem apagar direito.
  category: z.string().trim().max(60, "Categoria muito longa.")
    .transform((v) => (v === "" ? null : v)).optional(),
  notes: z.string().trim().max(1000, "Observações muito longas.")
    .transform((v) => (v === "" ? null : v)).optional(),
});

export const updateTaskSchema = createTaskSchema.extend({
  id: z.string().min(1, "ID obrigatório."),
  // A dica de censura. É o único campo que eu aceito do cliente sem conferir,
  // e só porque ela anda numa direção só: acrescenta veto, nunca tira. Ela
  // diz "o formulário que gerou isto nasceu já censurado".
  //
  // Serve pra fechar uma janelinha: a Gestão move a vendedora pro Atacado
  // enquanto ela está com o card aberto. Sem a dica, o veto do servidor olha o
  // estado de agora, conclui que ela pode escrever, e grava o título neutro
  // por cima do nome da lojista. Com a dica, o payload leva a verdade de
  // quando nasceu. E cliente mal-intencionado mandando true só sabotou a
  // própria edição, o que é problema dele.
  censurado: z.boolean().optional(),
});

export const moveTaskSchema = z.object({
  id: z.string().min(1, "ID obrigatório."),
  status: z.enum(TASK_STATUSES),
});

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
