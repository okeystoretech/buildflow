/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  // A chave `eslint` saiu no Next 16 junto com o `next lint`: o build nao roda
  // mais o linter. Quem roda agora e o script `lint` do package.json, com o
  // eslint direto.
  //
  // sharp e binario nativo: nao deve ser empacotado, e sim resolvido em runtime
  // pelo Node. A chave saiu de `experimental` no Next 15 e virou esta.
  serverExternalPackages: ['sharp'],
  // O rastreador que monta o `output: 'standalone'` seguia `UPLOAD_DIR`, cujo
  // padrao e './uploads', e copiava o CONTEUDO do volume para dentro do
  // artefato de build. Medido: as fotos de `uploads/atacado` (as duas imagens
  // de cada candidata a revenda) e os comprovantes de `uploads/chamados`
  // entravam na saida. Sao arquivos privados de clientes, e a imagem do
  // contêiner nao e lugar para eles — nem para o `graphify-out`, que e material
  // de analise do repositorio.
  //
  // Isto exclui do EMPACOTAMENTO, nao do runtime: em producao o volume e
  // montado pelo EasyPanel no caminho de `UPLOAD_DIR`, e a aplicacao le dele
  // normalmente.
  outputFileTracingExcludes: {
    '**/*': ['./uploads/**', './graphify-out/**', './docs/**', './scripts/**'],
  },
  // O TETO DO CORPO QUE PASSA PELO PROXY. Sem esta linha o Next 16 corta todo
  // corpo em 10 MB quando ha middleware (`src/proxy.ts`) no caminho — e CORTA
  // CALADO: o aviso sai no log do servidor, a rota recebe os primeiros 10 MB
  // como se fossem o arquivo inteiro e grava um video truncado, que nao abre.
  // Medido aqui: um envio de 51 MB virou um arquivo de 10485760 bytes com
  // resposta 200.
  //
  // 52mb e o teto do video (50 MB, `MAX_VIDEO_BYTES`) com folga. Isto NAO e a
  // trava do tamanho: a trava e o contador de bytes da propria rota de upload,
  // que recusa com 413. Esta linha so impede o corte silencioso antes de a
  // rota poder contar.
  experimental: {
    // `proxyClientMaxBodySize`, e nao `middlewareClientMaxBodySize`: o Next
    // 16 renomeou a chave junto com `middleware.ts` -> `proxy.ts`, e a antiga
    // so emite aviso de depreciacao. Chave fora de `experimental` e IGNORADA
    // EM SILENCIO — foi assim que a primeira tentativa de corrigir isto nao
    // mudou nada.
    proxyClientMaxBodySize: '52mb',
    serverActions: {
      // Uploads de imagem passam por Server Action; video usa Route Handler.
      bodySizeLimit: '12mb',
    },
  },
  images: {
    // Arquivos sao servidos pela rota autenticada /api/uploads.
    unoptimized: true,
  },
  // A funcao `webpack` que vivia aqui trocava `sharp` por um modulo vazio fora
  // do runtime nodejs. Ela saiu com a subida para o Next 16, que usa Turbopack
  // por padrao e ignora config de webpack — manter as duas e o erro que o
  // proprio build aponta.
  //
  // Ela podia sair porque nao tinha mais o que fazer: `sharp` e importado so em
  // `src/lib/image.ts`, que nao e client component, e todo consumidor dele e
  // Server Action ou Route Handler de runtime nodejs. Nenhum modulo de cliente
  // ou de edge alcanca o `sharp`, entao nao ha o que aliasar. Conferido por
  // busca e, depois, pelo build do proxy (edge) passando sem ela.
  async rewrites() {
    // Caminhos LEGADOS gravados no banco como "/uploads/..." passam a ser
    // atendidos pela rota autenticada, sem precisar reescrever o banco.
    // Arquivos novos já nascem com base "/api/uploads" (NEXT_PUBLIC_UPLOAD_BASE_URL).
    return [
      { source: '/uploads/:path*', destination: '/api/uploads/:path*' },
    ];
  },
  async headers() {
    // Cabeçalhos de segurança básicos em todas as respostas.
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
        ],
      },
    ];
  },
};

export default nextConfig;
