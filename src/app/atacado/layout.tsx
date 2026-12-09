import type { Metadata, Viewport } from "next";
import "./atacado.css";

// O que pertence ao mundo mora aqui, não na página da marca: uma página nova deste
// mundo não consegue esquecer de se manter fora do Google, de trocar a cor da barra
// do celular nem de parar de se apresentar como o sistema interno. A página da
// marca declara título, descrição e open graph, e o metadata dela se funde com
// este.
//
// noindex na Fase 1 (decisão 28): o funil é por indicação, e tráfego orgânico só
// produziria leads sem dono.
//
// O resto deste objeto existe porque o layout raiz é compartilhado e declara a
// identidade do Build.Flow. Sem sobrescrever aqui, o link que a vendedora cola no
// WhatsApp, o único canal por onde este funil circula, mostrava pra lojista o nome,
// o ícone e a descrição do sistema interno no lugar da marca.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  applicationName: "Atacado",
  appleWebApp: {
    title: "Atacado",
    statusBarStyle: "default",
  },
  // A LP não é o app instalável do dashboard. Sem isto, salvar na tela inicial
  // instalaria o Build.Flow a partir da página pública da marca.
  manifest: null,
  icons: { icon: [], apple: [] },
};

// themeColor próprio sobrescreve o azul do Build.Flow declarado no root layout
// (decisão 30). No Next 14 ele pertence ao viewport, não ao metadata.
//
// O valor é o osso do mundo (#fbf9f6), porque a barra do navegador tem que casar
// com a cor do topo da página, e o topo desta página é o cabeçalho claro. É o mesmo
// valor com que o atacado.css repinta o <body>, pela mesma razão. Um só valor, sem
// variante por esquema de cor, porque esta página tem um esquema só, o
// color-scheme: light do atacado.css.
//
// width e initialScale repetem o root porque sobrescrever o viewport de um layout
// aninhado substitui o objeto, não mescla campo por campo.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#fbf9f6",
};

/**
 * Layout das LPs públicas de atacado.
 *
 * O root layout é compartilhado e não dá pra substituir ele: define <html> e
 * <body>, importa globals.css, declara themeColor azul e roda um script que
 * adiciona .dark no <html> antes da hidratação, com escuro como padrão. Esta página
 * já nasce, portanto, dentro do mundo escuro do dashboard. O isolamento é por
 * escopo, não por substituição (decisão 30).
 *
 * Por que funciona: uma custom property CSS resolve a partir do ancestral mais
 * próximo que declara ela. Este wrapper redeclara os tokens shadcn, todos eles, com
 * os mesmos nomes do dashboard e valores da marca, no atacado.css, então pra ele e
 * tudo dentro dele valem as declarações dele, não as herdadas do html.dark.
 * Especificidade e ordem das folhas não entram na conta: elas só arbitram regras no
 * mesmo elemento, e aqui as declarações estão em elementos diferentes, e o filho
 * sempre vence o ancestral. É por isso que globals.css não precisa mudar, e que
 * alternar o tema do dashboard não atinge a LP.
 *
 * O que não é token e por isso é aplicado por CSS: a família tipográfica. O
 * utilitário font-sans do Tailwind aponta pra fonte do painel, a Outfit desde
 * 05/11/2026, que era "IBM Plex Sans" literal, então o atacado.css aplica
 * font-family no próprio wrapper e a marcação desta página nunca usa font-sans nem
 * font-serif. Usar o utilitário aqui traria a fonte do painel pra dentro da LP.
 *
 * Tipografia auto-hospedada: as duas famílias da marca, Playfair Display e Manrope,
 * 63 KB somadas e eixo de peso 400 a 700, são servidas de /public/fonts/atacado por
 * @font-face no topo do atacado.css. Não vêm do CDN do Google de propósito: a
 * auditoria de 15/10 mostrou que o import em runtime entrega o IP e o User-Agent de
 * cada lojista pra um terceiro, transferência internacional que aviso nenhum desta
 * página menciona, e custa três idas e voltas em série antes do nome da marca
 * pintar, na conexão móvel que ela está usando. Por isso também não tem preconnect
 * aqui: não tem pra onde.
 */
export default function AtacadoLayout({ children }: { children: React.ReactNode }) {
  return <div data-world="atacado">{children}</div>;
}
