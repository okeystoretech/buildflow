import { z } from "@/lib/zod";

// APAGAR UM CAMPO É ESCREVER `null`, e não `undefined`.
//
// O resultado destes schemas vai direto ao `prisma.dailyTask.update`, onde
// `undefined` significa NÃO MEXE NESTA COLUNA. Com o vazio virando `undefined`,
// apagar o horário e clicar em Salvar fechava o modal sem erro e o valor antigo
// voltava no refresh — a tela afirmando um salvamento que não houve. E com o
// vazio virando `""` (o caso de categoria e observações até 07/12/2026) a coluna
// guardava string vazia em vez de nulo, que a tela mostra igual e as consultas
// não.
//
// `undefined` continua valendo para a coluna que o cliente NÃO MANDOU, e é dela
// que o veto do card censurado depende. As duas convivem; a diferença é
// invisível na tela e está presa em `scripts/checks/task-validation.ts`.

// Horario no formato "HH:MM" (24h). Opcional (a vendedora pode deixar vazio).
const horaOpcional = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use o formato HH:MM.")
  .optional()
  .or(z.string().trim().length(0).transform(() => null));

export const TASK_STATUSES = ["A_FAZER", "FAZENDO", "CONCLUIDA"] as const;

// O DIA da tarefa, "AAAA-MM-DD". Obrigatório desde que o quadro virou
// calendário: tarefa sem dia não tem célula onde aparecer, e some da tela sem
// erro nenhum. A action converte para meia-noite no fuso do negócio.
//
// O regex confere a FORMA; o calendário do dia 31 de fevereiro ainda passaria
// por aqui, e quem o recusa é `diaValido` na action — lá existe a conversão
// que sabe dizer se a data existe de verdade.
const diaObrigatorio = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Escolha o dia da tarefa.");

export const createTaskSchema = z.object({
  title: z.string().trim().min(1, "Título obrigatório.").max(200, "Título muito longo."),
  scheduledOn: diaObrigatorio,
  startTime: horaOpcional,
  endTime: horaOpcional,
  // O `transform` vem DEPOIS do `max` para o texto longo ainda dar erro, e
  // cobre o campo só com espaços — que a pessoa também digitou querendo apagar.
  category: z.string().trim().max(60, "Categoria muito longa.")
    .transform((v) => (v === "" ? null : v)).optional(),
  notes: z.string().trim().max(1000, "Observações muito longas.")
    .transform((v) => (v === "" ? null : v)).optional(),
});

export const updateTaskSchema = createTaskSchema.extend({
  id: z.string().min(1, "ID obrigatório."),
  // A DICA DE CENSURA, e o único campo que o servidor aceita do cliente sem
  // conferir — porque ela só ACRESCENTA veto, nunca o remove. Ela diz "o
  // formulário que gerou este payload foi semeado com o texto censurado", e
  // fecha a janela em que a Gestão move a vendedora para Atacado enquanto ela
  // tem o card aberto: sem a dica, o veto do servidor olha o estado de AGORA,
  // concluiria que ela pode escrever e gravaria o título neutro por cima do
  // nome da lojista. Cliente hostil mandando `true` só perde a própria edição.
  censurado: z.boolean().optional(),
});

export const moveTaskSchema = z.object({
  id: z.string().min(1, "ID obrigatório."),
  status: z.enum(TASK_STATUSES),
});

export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
