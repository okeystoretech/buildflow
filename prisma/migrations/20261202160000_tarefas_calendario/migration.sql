-- O quadro de tarefas vira CALENDARIO, e calendario precisa de dia.
--
-- Tres passos numa migracao so: a coluna nasce anulavel, o backfill a preenche
-- e so entao ela vira NOT NULL. Criar NOT NULL direto exigiria um DEFAULT, e um
-- default de data poe toda tarefa antiga no dia do deploy.
ALTER TABLE "DailyTask" ADD COLUMN "scheduledOn" TIMESTAMP(3);

-- BACKFILL: o dia em que a tarefa foi criada, lido no fuso do NEGOCIO.
--
-- E o que o modelo antigo ja queria dizer ("a tarefa e do dia corrente"). Ler
-- `createdAt` direto como dia poria toda tarefa criada depois das 21:00 de
-- Brasilia no dia seguinte, porque a coluna guarda UTC — o mesmo erro de fuso
-- que `presentationAt` existe para evitar.
UPDATE "DailyTask"
SET "scheduledOn" = (
  date_trunc('day', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')
) AT TIME ZONE 'America/Sao_Paulo' AT TIME ZONE 'UTC';

-- EXCECAO: a apresentacao agendada, que JA tinha o dia certo escrito no
-- titulo ("Apresentacao 20/11/2026 14:30 - nome", ver `textosDaApresentacao`).
-- Para essas, `createdAt` e o dia em que a lojista preencheu o formulario, nao
-- o dia da apresentacao — o backfill acima as poria semanas antes do encontro,
-- e o calendario mostraria a vendedora livre justamente no horario marcado.
--
-- O `..` casa as duas letras acentuadas de "Apresentacao" sem que este
-- arquivo precise conter acento nenhum.
UPDATE "DailyTask"
SET "scheduledOn" = (
  to_date(substring("title" from 'Apresenta..o (\d{2}/\d{2}/\d{4})'), 'DD/MM/YYYY')::timestamp
) AT TIME ZONE 'America/Sao_Paulo' AT TIME ZONE 'UTC'
WHERE "title" ~ 'Apresenta..o \d{2}/\d{2}/\d{4}';

ALTER TABLE "DailyTask" ALTER COLUMN "scheduledOn" SET NOT NULL;

-- CreateIndex
CREATE INDEX "DailyTask_userId_scheduledOn_idx" ON "DailyTask"("userId", "scheduledOn");
CREATE INDEX "DailyTask_scheduledOn_idx" ON "DailyTask"("scheduledOn");
