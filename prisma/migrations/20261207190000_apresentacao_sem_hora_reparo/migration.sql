-- O REPARO DA JANELA DE 23 MINUTOS.
--
-- Entre a migracao que fez o campo vazio virar NULL de verdade e a guarda que
-- passou a recusar isso num card de candidatura, existiu uma janela em que
-- apagar o Inicio de uma apresentacao GRAVAVA. Uma linha assim e duplamente
-- ruim: ela sai de baixo do indice unico parcial `apresentacao_slot_unico`
-- (no Postgres nulos sao DISTINTOS num indice unico, entao o horario volta a
-- ser oferecido no formulario publico), e com a guarda no ar ela fica
-- IMPOSSIVEL DE SALVAR — os dois modais semeiam `startTime` com o que esta no
-- banco, o vazio vira null outra vez e toda tentativa e recusada.
--
-- Aqui so o banco sabe se alguma existe. Na maquina onde isto foi escrito sao
-- zero, e e quase certo que seja zero em todo lugar; mas "quase certo" nao e
-- verificavel sem rodar, e o custo de olhar e um scan numa tabela de tarefas
-- do dia. Quando nao houver nenhuma, isto nao faz nada.
--
-- A hora verdadeira esta em `WholesaleLead.presentationAt`, que a edicao do
-- card nunca toca. A conversao dupla e a mesma de
-- `20261203140000_apresentacao_vinculo_retroativo`, e pelo mesmo motivo: o
-- valor e UTC, e `AT TIME ZONE 'America/Sao_Paulo'` sozinho o LERIA como se ja
-- fosse horario daqui e devolveria o contrario do que se quer.
UPDATE "DailyTask" t
   SET "startTime" = to_char(
         (l."presentationAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo',
         'HH24:MI'
       )
  FROM "WholesaleLead" l
 WHERE t."leadId" = l."id"
   AND t."startTime" IS NULL
   AND l."presentationAt" IS NOT NULL;

-- A candidatura sem `presentationAt` nao tem hora de onde copiar. Ela nao
-- deveria ter card — o card nasce junto com o agendamento —, mas se houver,
-- deixar o card sem hora e melhor que inventar uma: inventada, ela ocuparia um
-- horario que ninguem marcou. Fica para quem rodar ver no log.
DO $$
DECLARE orfas int;
BEGIN
  SELECT count(*) INTO orfas
    FROM "DailyTask" t JOIN "WholesaleLead" l ON t."leadId" = l."id"
   WHERE t."startTime" IS NULL;
  IF orfas > 0 THEN
    RAISE WARNING 'Cards de apresentacao sem hora e sem presentationAt: %. Eles seguem sem hora e nao podem ser salvos pela ficha.', orfas;
  END IF;
END $$;
