-- O CARD DA APRESENTACAO PASSA A SABER DE QUAL CANDIDATURA VEIO.
--
-- Duas coisas dependiam desse vinculo e nenhuma tinha como funcionar sem ele:
--
-- 1. LGPD (Art. 16). O card guarda NOME e TELEFONE da lojista nas notas. A
--    purga de 90 dias apaga a candidatura, e o card sobrevivia com os dados
--    pessoais dentro. `ON DELETE CASCADE` resolve isso sem codigo nenhum.
--
-- 2. O indice unico la embaixo, que precisa distinguir "card nascido de
--    candidatura" de "tarefa que a vendedora escreveu a mao".
--
-- Anulavel porque a maioria esmagadora das tarefas e escrita a mao e nunca
-- teve candidatura nenhuma. Sem backfill pelo mesmo motivo: as apresentacoes
-- que ja existem nasceram antes deste vinculo e so dariam para casar pelo
-- texto do titulo, que e adivinhacao — elas continuam cobertas pela purga
-- manual da Gestao, como ja estavam.
ALTER TABLE "DailyTask" ADD COLUMN "leadId" TEXT;

ALTER TABLE "DailyTask"
  ADD CONSTRAINT "DailyTask_leadId_fkey"
  FOREIGN KEY ("leadId") REFERENCES "WholesaleLead"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "DailyTask_leadId_idx" ON "DailyTask"("leadId");

-- O QUE A VALIDACAO SOZINHA NAO IMPEDE. O envio confere se a vendedora tem o
-- horario livre (ver `livresNoSlot`), mas conferir e gravar sao dois passos:
-- duas lojistas que enviam no MESMO instante leem as duas "livre" e as duas
-- gravam. E a mesma corrida que a SEQUENCE do rodizio ja resolveu para a
-- atribuicao, e aqui so o banco pode resolver.
--
-- PARCIAL, e e o ponto todo. Um indice unico em (userId, scheduledOn,
-- startTime) sem o WHERE proibiria a vendedora de escrever duas tarefas suas
-- no mesmo minuto — um lembrete e uma reuniao as 14:30 viraria erro de banco
-- numa tela que hoje aceita os dois. O WHERE limita a regra ao que o
-- formulario publico cria.
--
-- O Prisma nao sabe escrever indice parcial no schema: ver a nota em
-- `DailyTask` e o precedente de `wholesale_rodizio_seq`.
CREATE UNIQUE INDEX "DailyTask_apresentacao_slot_key"
  ON "DailyTask" ("userId", "scheduledOn", "startTime")
  WHERE "leadId" IS NOT NULL;
