-- O DIARIO DA CANDIDATURA GANHA O EIXO DE VENDEDORA.
--
-- A Gestao vai poder trocar a dona de uma candidatura, e comissao depende de
-- dona. Troca sem diario e troca silenciosa: nao ha como responder "quem tirou
-- esse lead de mim, e quando?". O diario ja registra dois eixos na mesma linha
-- do tempo (status e compra); a dona entra como o terceiro, no mesmo desenho —
-- um par de colunas por eixo.

ALTER TABLE "WholesaleLeadEvent"
  ADD COLUMN "fromSeller" TEXT,
  ADD COLUMN "toSeller" TEXT;

-- A INVARIANTE REESCRITA INTEIRA, e nao com um braco acrescentado.
--
-- Este e o ponto da migracao. Os bracos 1 e 2 dizem o que tem de ser nulo
-- ENTRE AS COLUNAS QUE EXISTIAM QUANDO FORAM ESCRITOS: coluna nova entra por
-- fora da invariante. Acrescentar so o terceiro braco deixaria um evento de
-- status carregar um `fromSeller` perdido, e diario que aceita linha meio
-- preenchida e o defeito que este CHECK existe para nao ter — como diz a
-- migracao de 30/10, "ninguem desconfia dele".
--
-- `toSeller` obrigatorio e `fromSeller` anulavel e a UNICA assimetria, e e
-- intencional: candidatura SEM dona que ganha a primeira dona tem `fromSeller`
-- nulo legitimamente.
--
-- SEM BACKFILL: toda linha existente tem par de status ou par de compra, com as
-- duas colunas novas nulas, e satisfaz o CHECK novo.
ALTER TABLE "WholesaleLeadEvent" DROP CONSTRAINT "evento_e_status_ou_compra";
ALTER TABLE "WholesaleLeadEvent" ADD CONSTRAINT "evento_e_status_ou_compra" CHECK (
  ("fromStatus" IS NOT NULL AND "toStatus" IS NOT NULL
     AND "fromPurchase" IS NULL AND "toPurchase" IS NULL
     AND "fromSeller" IS NULL AND "toSeller" IS NULL)
  OR
  ("fromPurchase" IS NOT NULL AND "toPurchase" IS NOT NULL
     AND "fromStatus" IS NULL AND "toStatus" IS NULL
     AND "fromSeller" IS NULL AND "toSeller" IS NULL)
  OR
  ("toSeller" IS NOT NULL
     AND "fromStatus" IS NULL AND "toStatus" IS NULL
     AND "fromPurchase" IS NULL AND "toPurchase" IS NULL)
);
