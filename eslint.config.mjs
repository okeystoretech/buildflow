import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

/**
 * Config do ESLint em formato FLAT.
 *
 * Por que este arquivo passou a existir: até o Next 15 o lint rodava por
 * `next lint`, que carregava a config dele sozinho e dispensava arquivo. O
 * Next 16 removeu o `next lint` — agora quem roda é o `eslint` direto, e o
 * ESLint 9 só entende flat config.
 *
 * As regras são AS MESMAS de antes (`next/core-web-vitals` e `next/typescript`,
 * que é o que o `next lint` carregava): subida de versão não é hora de mudar o
 * que o linter cobra.
 *
 * O `eslint-config-next` 16 já é publicado em formato flat — espalhar os
 * arrays basta, e o `FlatCompat` do `@eslint/eslintrc` (que a primeira versão
 * deste arquivo usava) não só é desnecessário como estoura, porque tenta
 * serializar uma config que tem referência circular.
 */
export default [
  {
    // O `next lint` já pulava estes; sem a exclusão o eslint direto tentaria
    // lintar o build inteiro e o cliente gerado do Prisma.
    ignores: [
      ".next/**",
      "node_modules/**",
      "next-env.d.ts",
      "public/**",
      "prisma/migrations/**",
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
];
