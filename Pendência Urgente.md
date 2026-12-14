# Pendência Urgente

**Sessão de 14/12/2026.** Divergência entre o Dashboard e o Relatório de Campanhas.
Escrito para ser lido daqui a semanas, sem lembrar de nada do que foi conversado.

---

## Em uma linha

O bug que motivou a sessão **está resolvido e no ar** (`master`, commit `b5e6a4e`).
Sobraram **três pendências**, nenhuma delas urgente de verdade — a numero 1 é a que
importa. E teve um susto no meio do caminho que você precisa conhecer.

---

## O bug, do zero

No sistema, um pedido não tem uma campanha: cada **peça** tem a sua. A vendedora
escolhe a campanha item a item, no seletor de cada linha do lançamento.

Mas a tabela `Order` é antiga e só sabe guardar uma campanha. Ela faz duas coisas:

- carimba o pedido com a campanha do **primeiro** item (`Order.campaignId`);
- anota um total de peças que soma **todos** os itens, de qualquer campanha
  (`Order.itemCount`).

O **Relatório de Campanhas** nunca caiu nessa: ele sempre contou peça por peça,
filtrando pela campanha de cada item.

O **Dashboard** caía: lia o carimbo e o total. Então, num pedido com 42 peças de
PG-30 e 25 de outra campanha, o painel mostrava **67 em PG-30** e **zero** nas
outras. Foi exatamente o que apareceu na tela: 67 contra 42.

Três consequências, além do número errado:

- a **meta** da campanha era batida com peça de outra campanha;
- a **premiação** (R$ 5,00 por peça) saía paga na campanha errada — o total por
  vendedora fechava, o rateio por campanha não;
- dentro da mesma linha do painel, a coluna **Valor** já filtrava certo por
  campanha. Ou seja: 67 peças exibidas com o valor de 42.

---

## O que foi feito

| Commit | O quê |
| --- | --- |
| `0bb8909` | a contagem passa a somar só as peças da campanha (`pecasDaCampanha`) |
| `3c6f7c2` | a busca passa a achar o pedido pelos **itens**, não pelo carimbo |
| `b5e6a4e` | regra extraída para módulo puro + 8 asserts no portão + E2E opcional |

Onde ficou cada coisa:

- **`src/lib/campaign-items.ts`** — as duas regras puras, sem banco:
  `pecasDaCampanha` (quantas peças desta campanha há no pedido) e
  `pedidosDaCampanha` (quais pedidos entram nesta campanha). Ficaram ao lado do
  `aggregateCampaignFields`, que é justamente quem deriva o par legado: a função
  que arma a armadilha e as duas que a desarmam, no mesmo arquivo.
- **`src/lib/rank-data.ts`** — o Dashboard passou a usar as duas, nos três pontos
  de leitura: quantidade da linha, premiação da linha, volume do card.
- **`scripts/checks/campaign-items.ts`** — 15 asserts novos, rodam no `npm run check`
  e no CI, sem banco.
- **`scripts/e2e-campanha-no-painel.ts`** — E2E com banco, **opcional**.

Verificação: `tsc --noEmit` limpo, 64 checagens passando, e o E2E montando um
pedido misto de verdade e conferindo 42 / 25 / premiação / volume / `42+25=67`.

---

## O susto (leia isto)

O commit `0bb8909`, sozinho, **era meia correção, e foi empurrado para o `master`
assim**.

Ele consertou a contagem e deixou a **busca** errada: o Dashboard procurava os
pedidos de uma campanha pelo carimbo. A campanha que não tinha o carimbo nunca
chegava a ver o pedido. Resultado: PG-30 foi para 42 (certo) e a outra campanha
foi para **zero**. As 25 peças não foram para o lugar certo — sumiram. O total do
painel encurtou de 67 para 42.

Isso é **pior** que o bug original. O original se entregava sozinho, porque o
Relatório discordava do painel. Esse some calado: não contradiz tela nenhuma.

O `3c6f7c2` consertou. E o pipeline **não publica nada** (não há passo de deploy
no `ci.yml`), então a versão quebrada não foi ao ar sozinha. Se você não subiu
nada à mão em 14/12/2026, ninguém viu.

Por que isso passou: o teste que existia provava a **função**, não a **tela**. Eu
tinha até um assert dizendo "a soma das campanhas fecha com o total" — verdadeiro
na função, falso na página. O `b5e6a4e` existe para fechar essa porta.

---

## PENDÊNCIAS

### 1. O E2E não está no CI — *a que importa*

**O que é:** `scripts/e2e-campanha-no-painel.ts` só roda se alguém lembrar de
rodar à mão, com `E2E_DB=1 npx tsx scripts/e2e-campanha-no-painel.ts`.

**Por que importa:** o portão (`npm run check`) agora pega um erro na **regra**.
Se alguém reescrever a **consulta** de volta para a relação `Campaign.orders` —
que é o atalho óbvio, e foi o erro do `0bb8909` —, o portão passa verde e a peça
volta a sumir calada. Essa é a única porta que ficou encostada.

**Por que não está lá:** `scripts/check.ts` roda todo `.ts` de `scripts/checks/`,
e roda na máquina do dev contra o banco que o `.env` apontar. O E2E cria e apaga
linhas. Num `.env` de produção, o portão passaria a escrever em produção a cada
PR. Por isso ele ficou fora da pasta e com a trava `E2E_DB=1`.

**Onde mexer:** `.github/workflows/ci.yml`. O CI **tem** Postgres de verdade, com
`npm run prisma:deploy` rodando antes do `npm run check`. Então é um passo novo
depois dele:

```yaml
- name: E2E do painel de campanha
  run: npm run db:seed && E2E_DB=1 npx tsx scripts/e2e-campanha-no-painel.ts
```

**Atenção:** o E2E depende de haver Store, OrderType, Operation, Customer e
ShippingMethod no banco (ele faz `findFirstOrThrow` em cada um). No CI o banco
nasce vazio, então o `db:seed` antes é obrigatório — ou o script precisa criar
essas referências também. **Isto não foi testado no CI; é a parte a validar.**

**Tamanho:** uma linha de YAML, mais descobrir se o seed do CI dá conta.

---

### 2. O Relatório de Campanhas não filtra status

**O que é:** o Dashboard conta só venda confirmada (o `FATURADO_WHERE`, que exclui
`EM_ANALISE`, `ESTORNO`, `ESTORNO_PARCIAL` e `CANCELADO`). O Relatório conta item
de pedido em **qualquer** status — o `where` dele só amarra vendedora e data.

**Por que importa:** o Relatório pode estar contando peça de pedido cancelado e de
pedido ainda em análise. Como a premiação sai dali, pode estar sendo paga sobre
venda que não aconteceu.

**Onde mexer:** `src/app/(dashboard)/vendas/relatorio-campanha/page.tsx`, no
`where` do `campaignItem`. O filtro já existe pronto e exportado:
`FATURADO_WHERE`, em `src/lib/rank-data.ts`. Vira
`order: { is: { ...sellerScope, ...FATURADO_WHERE } }`.

**Decisão de negócio antes de mexer:** talvez você **queira** ver o pedido em
análise no relatório, para conferência. Se for o caso, o certo não é filtrar: é
uma coluna de status, ou um total separado. Isso é escolha sua.

**Tamanho:** uma linha, se a decisão for filtrar.

---

### 3. As duas telas contam o mês por datas diferentes

**O que é:** o Dashboard filtra por `Order.createdAt` (quando o pedido nasceu). O
Relatório filtra por `CampaignItem.createdAt` (quando a peça foi lançada).

**Por que importa:** o CRUD permite adicionar peça a um pedido que já existe. Uma
peça lançada em dezembro num pedido de novembro cai em **meses diferentes** em cada
tela. As duas ficam certas pelo próprio critério e mesmo assim discordam.

**Onde mexer:** mesmo `page.tsx` do Relatório. Trocar o filtro de data do item
para a data do pedido alinharia as telas — mas muda o que o relatório significa.

**Decisão de negócio:** qual data é a verdadeira para campanha? A da venda ou a do
lançamento da peça? Não há resposta técnica para isso.

**Tamanho:** pequeno. A decisão é que não é.

---

## Uma escolha deliberada que ficou no código

O **card** da campanha agora conta peça por campanha, mas a **receita** dele
continua indo inteira para a campanha do carimbo.

Não é esquecimento. `Order.orderValue` é o valor do pedido **inteiro** — não existe
"quanto deste pedido é de PG-30". Somar esse valor em cada campanha que tem item no
pedido contaria a mesma venda duas vezes, e o painel passaria a mostrar mais
dinheiro do que a loja vendeu. Ficou contado uma vez só, como já era.

Repartir receita entre campanhas num pedido misto é decisão de negócio. Está
fixado por assert no E2E, para não mudar sem alguém decidir que muda.

---

## O que NÃO foi verificado nesta sessão

- O painel **no navegador**. A prova é o `computeRankData` real respondendo certo,
  não o pixel. Confira a tela contra o Relatório depois do próximo deploy.
- `next build` completo (só `tsc --noEmit`).
- Os **seus** números. O banco de dev não tem os seus dados: os 67 e os 42 vieram
  da leitura do código mais o seu relato, e o E2E provou o cenário de um pedido
  misto, não o seu mês inteiro.
- Se existe algum deploy fora do `ci.yml` (Hostinger, gatilho manual) que possa ter
  pegado o commit `0bb8909`, o da meia correção.

## Um risco novo, introduzido por este conserto

A busca dos pedidos de campanha deixou de ser feita pelo banco e passou a ser
agrupada em memória, uma varredura por campanha
(`pedidosDaCampanha(pedidosDeCampanhaDoMes, c.id)`, em `rank-data.ts`). Com o
volume de hoje é irrelevante. Se um dia forem muitas campanhas ativas e muitos
pedidos no mês, esse trecho é o que vai pesar primeiro no Dashboard.
