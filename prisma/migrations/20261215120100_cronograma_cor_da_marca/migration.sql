-- A cor do card da marca sem paleta fixa, em "#rrggbb".
--
-- NULA EM TODA LINHA QUE JA EXISTE, e e o que se quer: peca de OKEY ou de
-- LOV_CLUB tira a cor da paleta do Connect, e peca sem cor escolhida cai no
-- card neutro do tema — o mesmo lugar onde ja cai hoje a marca desconhecida.
--
-- Texto, nao enum: as cores escolhiveis sao as MESMAS dos formatos e vivem em
-- lib/cronograma.ts. Um enum aqui seria uma segunda lista dos mesmos sete
-- tons, e as duas divergiriam na primeira cor nova.
ALTER TABLE "ContentPost" ADD COLUMN "brandColor" TEXT;
