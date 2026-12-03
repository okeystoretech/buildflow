-- OS CARDS DE APRESENTACAO QUE JA EXISTIAM GANHAM O VINCULO COM A CANDIDATURA.
--
-- A migracao anterior criou `DailyTask.leadId` sem backfill. Duas coisas
-- passaram a depender dele e nenhuma alcanca o que ja estava no banco:
--
-- 1. O CARD AZUL. Sem o vinculo, toda apresentacao marcada antes de hoje fica
--    cinza na agenda — o recurso nasceria funcionando so para o que vier.
-- 2. A PURGA DA LGPD. Sem o vinculo, apagar a candidatura deixa o card com o
--    nome e o telefone da lojista dentro.
--
-- CASAMENTO POR QUATRO COLUNAS, nao so pelo titulo. O `leadId` carrega
-- ON DELETE CASCADE: um falso positivo nao pinta um card errado de azul, ele
-- APAGA uma tarefa que a vendedora escreveu a mao quando a candidatura vencer.
-- Por isso exige titulo + vendedora + dia + hora, todos iguais. Para uma
-- tarefa manual cair aqui ela teria de se chamar exatamente "Apresentacao —
-- <nome de uma lojista real>", pertencer aquela vendedora e estar no mesmo dia
-- e minuto da apresentacao dela.
--
-- DOIS FORMATOS DE TITULO porque ele mudou em 02/12/2026, quando o card passou
-- a ter dia proprio (`scheduledOn`) e a data saiu de dentro do texto:
--   antigo: "Apresentacao 11/12/2026 14:00 — Fulana"
--   novo:   "Apresentacao — Fulana"
-- O `LIKE` do antigo e frouxo no meio de proposito: o `..` do acento nao
-- sobrevive igual em todo encoding, e as outras tres colunas e que decidem.
--
-- Cards ja vinculados ficam como estao (`"leadId" IS NULL` no WHERE), entao
-- rodar isto duas vezes nao muda nada.
UPDATE "DailyTask" t
   SET "leadId" = l."id"
  FROM "WholesaleLead" l
 WHERE t."leadId" IS NULL
   AND l."presentationAt" IS NOT NULL
   AND t."userId" = l."sellerId"
   -- O DOBRO DE `AT TIME ZONE` NAO E ENGANO. O Prisma guarda DateTime como
   -- `timestamp` SEM fuso, com o instante UTC dentro. Um `AT TIME ZONE
   -- 'America/Sao_Paulo'` sozinho LE o valor como se ja fosse horario daqui e
   -- devolve o contrario do que se quer — foi o que fez a primeira versao
   -- desta migracao casar zero linha e ler "14:00" como "17:00". O primeiro
   -- diz de que fuso o valor e (UTC), o segundo converte para o nosso.
   AND t."startTime" = to_char(
         (l."presentationAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo',
         'HH24:MI'
       )
   -- E o caminho de volta, porque `scheduledOn` guarda a MEIA-NOITE DAQUI
   -- expressa em UTC (ver `instanteDoDia`): corta o dia no horario daqui e
   -- devolve o valor para UTC.
   AND t."scheduledOn" = (
         date_trunc(
           'day',
           (l."presentationAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo'
         ) AT TIME ZONE 'America/Sao_Paulo'
       ) AT TIME ZONE 'UTC'
   AND (
         t."title" = 'Apresenta' || chr(231) || chr(227) || 'o — ' || l."contactName"
      OR t."title" LIKE 'Apresenta__o %' || l."contactName"
   );
