-- VAZIO E NULO VIRAM A MESMA COISA, que ate 07/12/2026 nao eram.
--
-- `category` e `notes` aceitavam string vazia: o primeiro braco da uniao do
-- Zod (`z.string().trim().max(n).optional()`) engolia `""` sem reclamar, e a
-- coluna era ESCRITA com vazio em vez de nulo. O braco `.or(z.literal(""))`
-- que existia para traduzir isso era codigo morto, nunca alcancado.
--
-- A validacao foi corrigida para gravar NULL, e sem este backfill a tabela
-- ficaria com as duas representacoes de "vazio" convivendo. Nada quebra hoje —
-- toda leitura usa veracidade, e `""` e `null` sao ambos falsos. Quebra na
-- PRIMEIRA consulta escrita para aproveitar a diferenca: um filtro
-- "tarefas sem categoria" (`WHERE category IS NULL`) pularia caladamente toda
-- linha antiga, que e exatamente a armadilha que a correcao criaria se parasse
-- no escritor.
--
-- `startTime`/`endTime` ficam de fora: eles viravam `undefined`, a coluna nunca
-- era escrita, e por isso ja estao nulos.
UPDATE "DailyTask" SET "category" = NULL WHERE "category" = '';
UPDATE "DailyTask" SET "notes" = NULL WHERE "notes" = '';
