"use client";

import { useEffect, useRef, useState } from "react";
import { deslocar, doMesDaAncora, rotuloDaVisao } from "@/lib/cronograma";
import type { DiaDisponivel } from "@/lib/disponibilidade";

/**
 * O calendário de agendamento da apresentação, no lugar do campo cru.
 *
 * ANTES daqui o campo era um `datetime-local`: a lojista digitava qualquer
 * instante e descobria no dia que a vendedora já estava em outro compromisso —
 * ou marcava domingo às 03:40 e ninguém via. Agora ela só consegue clicar em
 * horário que a agenda do Comercial tem livre, e o primeiro deles já vem
 * escolhido (regra do dono: sugerir, deixando trocar).
 *
 * QUEM DECIDE CONTINUA SENDO O SERVIDOR. Esta tela é conveniência: lê a mesma
 * conta (`/api/atacado/disponibilidade`) que o envio repete antes de gravar.
 * Se o endpoint cair, o campo cru volta — ver `children`: o formulário não pode
 * parar de aceitar candidatura porque o calendário não carregou.
 *
 * O VALOR enviado é o mesmo de antes, "AAAA-MM-DDTHH:MM", e sai de um grupo de
 * <input type="radio"> de verdade — não de campo escondido. É o que mantém o
 * `required` nativo valendo: sem horário escolhido, o balão do navegador aponta
 * a pergunta na etapa dona dela, como nos outros dezessete campos.
 */

type Resposta = {
  dias: DiaDisponivel[];
  sugestao: { chave: string; hora: string } | null;
  hoje: string;
};

const CURTAS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];

const LEGENDA: readonly { estado: string; texto: string }[] = [
  { estado: "livre", texto: "Vários horários" },
  { estado: "quase", texto: "Últimos horários" },
  { estado: "cheio", texto: "Sem horário" },
];

/** "2026-12-11" → "11/12/2026". Só para a linha de confirmação. */
const porExtenso = (chave: string) => chave.split("-").reverse().join("/");

export function CalendarioApresentacao({
  valor,
  onChange,
  referralCode,
  children,
}: {
  valor: string;
  onChange: (valor: string) => void;
  referralCode: string | null;
  /** O campo cru de antes, exibido se a agenda não puder ser lida. */
  children: React.ReactNode;
}) {
  // "" = "o mês de hoje, e quem sabe que dia é hoje é o servidor". O relógio do
  // celular dela pode estar em outro fuso; o do negócio é o que vale.
  const [mes, setMes] = useState("");
  const [dados, setDados] = useState<Resposta | null>(null);
  const [falhou, setFalhou] = useState(false);
  const [dia, setDia] = useState("");
  // A sugestão é dada UMA vez, na primeira carga: repetida a cada troca de mês,
  // ela sobrescreveria o horário que a lojista acabou de escolher.
  const sugeriu = useRef(false);

  useEffect(() => {
    let vivo = true;
    const q = new URLSearchParams();
    if (mes) q.set("mes", mes);
    if (referralCode) q.set("r", referralCode);
    fetch(`/api/atacado/disponibilidade?${q}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: Resposta) => {
        if (!vivo) return;
        setDados(d);
        if (!sugeriu.current) {
          sugeriu.current = true;
          if (d.sugestao) onChange(`${d.sugestao.chave}T${d.sugestao.hora}`);
        }
      })
      .catch(() => {
        if (vivo) setFalhou(true);
      });
    return () => {
      vivo = false;
    };
    // `onChange` fora das dependências de propósito: ele é recriado a cada
    // renderização do formulário e refazer a consulta por isso seria uma
    // consulta por tecla digitada. A sugestão que ele entrega roda uma vez só.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mes, referralCode]);

  if (falhou) return <>{children}</>;

  if (!dados) {
    return (
      <p className="text-sm" style={{ color: "hsl(var(--muted-foreground))" }}>
        Carregando os horários disponíveis…
      </p>
    );
  }

  // A âncora do mês sai da própria grade: ela começa na segunda da semana do
  // dia 1, então o 16º dia está sempre dentro do mês pedido, qualquer que seja
  // o dia da semana em que o mês caiu.
  const ancora = dados.dias[15].chave;
  const diaAberto = dia || valor.slice(0, 10);
  const escolhido = dados.dias.find((d) => d.chave === diaAberto) ?? null;

  function andar(passo: -1 | 1) {
    setMes(deslocar("mes", ancora, passo));
    // O dia aberto era do mês que saiu da tela: mantê-lo mostraria horários de
    // um dia que a grade não exibe mais.
    setDia("");
  }

  return (
    <div className="grupo-opcoes">
      <p className="rotulo-campo mb-2">Qual data e horário?</p>

      <div className="calendario-agenda">
        <div className="calendario-topo">
          <button type="button" onClick={() => andar(-1)} aria-label="Mês anterior">
            ‹
          </button>
          <strong>{rotuloDaVisao("mes", ancora)}</strong>
          <button type="button" onClick={() => andar(1)} aria-label="Mês seguinte">
            ›
          </button>
        </div>

        <div className="calendario-grade" role="presentation">
          {CURTAS.map((c) => (
            <span key={c} className="calendario-cabecalho">
              {c}
            </span>
          ))}
          {dados.dias.map((d) => {
            const aberto = d.chave === diaAberto;
            const fechado = d.estado === "fechado" || d.livres.length === 0;
            return (
              <button
                key={d.chave}
                type="button"
                className="dia-agenda"
                data-estado={d.estado}
                data-fora={doMesDaAncora(d.chave, ancora) ? undefined : "sim"}
                aria-pressed={aberto}
                aria-current={d.chave === dados.hoje ? "date" : undefined}
                disabled={fechado}
                onClick={() => setDia(d.chave)}
                // A cor não fala sozinha: leitor de tela e quem não distingue
                // verde de vermelho ouvem/leem a contagem.
                aria-label={`${porExtenso(d.chave)} — ${
                  d.estado === "fechado"
                    ? "não atendemos"
                    : d.livres.length === 0
                      ? "sem horário livre"
                      : `${d.livres.length} horário(s) livre(s)`
                }`}
              >
                <span aria-hidden="true">{Number(d.chave.slice(8))}</span>
              </button>
            );
          })}
        </div>

        <ul className="calendario-legenda">
          {LEGENDA.map((l) => (
            <li key={l.estado}>
              <i data-estado={l.estado} aria-hidden="true" />
              {l.texto}
            </li>
          ))}
        </ul>
      </div>

      {escolhido && escolhido.livres.length > 0 ? (
        <fieldset className="calendario-horarios">
          <legend>Horários de {porExtenso(escolhido.chave)}</legend>
          <div className="grid gap-2 grid-cols-3 sm:grid-cols-4">
            {escolhido.livres.map((h) => {
              const v = `${escolhido.chave}T${h}`;
              return (
                <label key={h} className="opcao justify-center">
                  <input
                    type="radio"
                    name="presentationAt"
                    value={v}
                    required
                    checked={valor === v}
                    onChange={() => onChange(v)}
                  />
                  <span className="text-[0.9375rem]">{h}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        <p className="mt-3 text-sm" style={{ color: "hsl(var(--muted-foreground))" }}>
          {dados.dias.some((d) => d.livres.length > 0)
            ? "Escolha um dia no calendário para ver os horários."
            : "Este mês está sem horário livre. Veja o mês seguinte."}
        </p>
      )}

      {valor && (
        <p className="mt-3 text-sm">
          Apresentação em <strong>{porExtenso(valor.slice(0, 10))}</strong> às{" "}
          <strong>{valor.slice(11)}</strong>.
        </p>
      )}
    </div>
  );
}
