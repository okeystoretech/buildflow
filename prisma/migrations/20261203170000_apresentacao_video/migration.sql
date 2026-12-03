-- O VIDEO DE APRESENTACAO DA VENDEDORA, UM POR MARCA.
--
-- O `wa.me` so carrega texto: o video a vendedora anexa a mao na conversa. O
-- que esta tabela resolve e o reenvio — ela sobe o arquivo uma vez por marca e
-- todo card de apresentacao daquela marca passa a oferecer o mesmo video.
--
-- O ARQUIVO nao entra aqui: fica em UPLOAD_DIR/apresentacao e a linha guarda
-- so o caminho relativo. Blob no Postgres encareceria todo backup do banco
-- por causa de dois videos por vendedora.
CREATE TABLE "WholesaleVideo" (
  "id"        TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "brand"     "WholesaleBrand" NOT NULL,
  "path"      TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "mimeType"  TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WholesaleVideo_pkey" PRIMARY KEY ("id")
);

-- UM por vendedora por marca: trocar o video e sobrescrever a linha, nao
-- empilhar outra. Sem isto, "o video dela" viraria "um dos videos dela" e a
-- ficha teria de escolher — escolha que ninguem pediu para existir.
CREATE UNIQUE INDEX "WholesaleVideo_userId_brand_key"
  ON "WholesaleVideo" ("userId", "brand");

ALTER TABLE "WholesaleVideo"
  ADD CONSTRAINT "WholesaleVideo_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
