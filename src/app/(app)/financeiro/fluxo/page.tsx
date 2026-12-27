import Link from "next/link";

import { BigNumber, Card, Pill, SectionRow } from "@/components/ap/atoms";
import { InlineEditInput } from "@/components/ap/inline-edit-input";
import { ScreenShell } from "@/components/ap/screen-shell";
import { setCategoryForecast, upsertBudget } from "@/app/actions/budgets";
import { getAccountsWithBalances } from "@/lib/agent-queries";
import { getCurrentUser } from "@/lib/auth-helpers";
import { buildForecast, type ForecastLine } from "@/lib/cashflow";

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const mesLabel = (month: string) => `${MESES[parseInt(month.slice(5), 10) - 1]}/${month.slice(2, 4)}`;

/** Sem centavos: numa previsão eles só atrapalham a leitura. */
function brl(n: number) {
  return Math.round(n).toLocaleString("pt-BR");
}

type SearchParams = Promise<{ year?: string }>;

export default async function FluxoPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const user = await getCurrentUser();
  if (!user) return null;

  // De outubro em diante o que interessa é planejar o ano seguinte.
  const now = new Date();
  const defaultYear = now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear();
  const parsed = sp.year ? parseInt(sp.year, 10) : NaN;
  const year = Number.isFinite(parsed) && parsed >= 2020 && parsed <= 2100 ? parsed : defaultYear;

  const accounts = await getAccountsWithBalances(user.householdId);
  const opening = accounts.totais.saldo_contas ?? 0;
  const f = await buildForecast(user.householdId, year, opening);
  const { totals } = f;

  const expenseLines = f.lines.filter((l) => l.kind === "expense");
  const incomeLines = f.lines.filter((l) => l.kind === "income");
  const hasData = f.lines.length > 0 || f.series.length > 0;
  const lowest = totals.lowest;
  const firstNegative = f.months.find((m) => m.balance < 0);

  const yearLink = (y: number, label: string) => (
    <a
      href={`/financeiro/fluxo?year=${y}`}
      style={{
        padding: "2px 8px",
        borderRadius: 6,
        background: "var(--card2)",
        color: "var(--muted-d)",
        fontSize: 11,
        textDecoration: "none",
      }}
    >
      {label}
    </a>
  );

  return (
    <ScreenShell
      insight={
        !hasData ? (
          <>
            Ainda não há lançamentos de {f.baseYear} para calcular a média. Suba extratos e faturas e a
            previsão aparece aqui.
          </>
        ) : firstNegative ? (
          <>
            Nesse ritmo o saldo fica negativo em <b>{mesLabel(firstNegative.month)}</b>. O mês mais apertado
            é {mesLabel(lowest.month)}, com R$ {brl(lowest.balance)}.
          </>
        ) : (
          <>
            O saldo não fica negativo em {year}. O mês mais apertado é <b>{mesLabel(lowest.month)}</b>, com
            R$ {brl(lowest.balance)}.
          </>
        )
      }
    >
      <SectionRow
        icon="chart"
        label={`Previsão de caixa ${year}`}
        action={
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            {yearLink(year - 1, "‹")}
            <span style={{ fontSize: 12, color: "var(--muted)" }}>{year}</span>
            {yearLink(year + 1, "›")}
          </div>
        }
      />

      <BigNumber
        value={`R$ ${brl(totals.endBalance)}`}
        sub={`saldo previsto em dez/${String(year).slice(2)} · começa com R$ ${brl(opening)} em conta (último extrato)`}
        accent={totals.endBalance >= 0}
      />

      <div style={{ padding: "6px 20px 0", display: "grid", gap: 10, gridTemplateColumns: "1fr 1fr 1fr" }}>
        <Card pad={12}>
          <div className="ap-eyebrow">entra por mês</div>
          <div className="ap-num" style={{ fontSize: 17, marginTop: 4, color: "var(--ok)" }}>
            R$ {brl(totals.income)}
          </div>
        </Card>
        <Card pad={12}>
          <div className="ap-eyebrow">dia a dia por mês</div>
          <div className="ap-num" style={{ fontSize: 17, marginTop: 4 }}>
            R$ {brl(totals.everyday)}
          </div>
        </Card>
        <Card pad={12}>
          <div className="ap-eyebrow">parcelas em {year}</div>
          <div className="ap-num" style={{ fontSize: 17, marginTop: 4 }}>
            R$ {brl(totals.installmentsYear)}
          </div>
        </Card>
      </div>

      {totals.uncategorizedMonthly > 0 && (
        <div
          style={{
            margin: "12px 20px 0",
            padding: "10px 12px",
            borderRadius: 12,
            background: "var(--card)",
            fontSize: 12,
            color: "var(--muted-d)",
            lineHeight: 1.45,
          }}
        >
          <b style={{ color: "var(--ink)" }}>R$ {brl(totals.uncategorizedMonthly)} por mês</b> da média são
          gastos de {f.baseYear} ainda sem categoria. Enquanto não forem classificados, entram todos na
          previsão, inclusive o que foi pontual.{" "}
          <Link
            href="/financeiro/transacoes?month=all&uncategorized=1"
            style={{ color: "var(--accent)", fontWeight: 600, textDecoration: "none" }}
          >
            Classificar →
          </Link>
        </div>
      )}

      {/* ── Mês a mês ───────────────────────────────────────── */}
      <SectionRow icon="cal" label="Mês a mês" action={`média de ${f.baseYear} · ${f.baseMonths} meses`} />
      <div style={{ padding: "0 20px" }}>
        <Card pad={0}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead>
              <tr style={{ color: "var(--muted)", fontSize: 10.5, textAlign: "right" }}>
                <th style={{ ...th, textAlign: "left" }}>Mês</th>
                <th style={th}>Entra</th>
                <th style={th}>Dia a dia</th>
                <th style={th}>Parcelas</th>
                <th style={th}>Sobra</th>
                <th style={th}>Saldo</th>
              </tr>
            </thead>
            <tbody>
              {f.months.map((m) => (
                <tr key={m.month} style={{ borderTop: "0.5px solid var(--line-d)", textAlign: "right" }}>
                  <td style={{ ...td, textAlign: "left", color: "var(--muted-d)", fontWeight: 600 }}>
                    {mesLabel(m.month)}
                  </td>
                  <td className="ap-num" style={td}>{brl(m.income)}</td>
                  <td className="ap-num" style={td}>{brl(m.everyday)}</td>
                  <td className="ap-num" style={td}>{m.installments ? brl(m.installments) : "—"}</td>
                  <td className="ap-num" style={{ ...td, color: m.net < 0 ? "var(--alert)" : "var(--ok)" }}>
                    {brl(m.net)}
                  </td>
                  <td
                    className="ap-num"
                    style={{ ...td, fontWeight: 700, color: m.balance < 0 ? "var(--alert)" : "var(--ink)" }}
                  >
                    {brl(m.balance)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6, lineHeight: 1.45 }}>
          Valores em reais, sem centavos. “Sobra” é o que entra menos o que sai no mês. “Saldo” soma a sobra
          ao dinheiro em conta.
        </div>
      </div>

      {/* ── Dia a dia por categoria ─────────────────────────── */}
      <SectionRow icon="bag" label="Dia a dia: de onde vem a conta" action={`R$ ${brl(totals.everyday)}/mês`} />
      <div style={{ padding: "0 20px" }}>
        <div style={{ fontSize: 11.5, color: "var(--muted-d)", marginBottom: 8, lineHeight: 1.45 }}>
          Média mensal de {f.baseYear}, sem as compras parceladas. Para usar outro valor em {year}, escreva em
          “previsto”. Gasto que não se repete (como a obra) pode sair da conta em “não projetar”.
        </div>
        <Card pad={0}>
          {expenseLines.length === 0 && <Empty>Nenhuma despesa em {f.baseYear}.</Empty>}
          {expenseLines.map((l, i) => (
            <LineRow key={(l.categoryId ?? "none") + i} line={l} year={year} first={i === 0} />
          ))}
        </Card>
      </div>

      {/* ── Entradas ────────────────────────────────────────── */}
      <SectionRow icon="chart" label="Entradas" action={`R$ ${brl(totals.income)}/mês`} />
      <div style={{ padding: "0 20px" }}>
        <Card pad={0}>
          {incomeLines.length === 0 && <Empty>Nenhuma receita em {f.baseYear}.</Empty>}
          {incomeLines.map((l, i) => (
            <LineRow key={(l.categoryId ?? "none") + i} line={l} year={year} first={i === 0} />
          ))}
        </Card>
      </div>

      {/* ── Parcelas contratadas ────────────────────────────── */}
      <SectionRow
        icon="card"
        label="Parcelas já contratadas"
        action={`${f.series.length} compra${f.series.length === 1 ? "" : "s"}`}
      />
      <div style={{ padding: "0 20px 8px" }}>
        <div style={{ fontSize: 11.5, color: "var(--muted-d)", marginBottom: 8, lineHeight: 1.45 }}>
          Tiradas das faturas já enviadas. Entram na previsão no mês em que cada parcela vence, mesmo quando
          a categoria está em “não projetar”.
          {totals.installmentsAfterYear > 0 && (
            <> Depois de {year} ainda sobram R$ {brl(totals.installmentsAfterYear)}.</>
          )}
        </div>
        <Card pad={0}>
          {f.series.length === 0 && <Empty>Nenhuma parcela a vencer.</Empty>}
          {f.series.map((s, i) => (
            <div
              key={i}
              style={{
                display: "flex",
                gap: 10,
                alignItems: "center",
                padding: "9px 12px",
                borderTop: i === 0 ? "none" : "0.5px solid var(--line-d)",
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {s.description}
                </div>
                <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 1 }}>
                  {s.accountName}
                  {s.categoryLabel ? ` · ${s.categoryLabel}` : ""} · paga {s.paid} de {s.total} · termina em{" "}
                  {mesLabel(s.months[s.months.length - 1])}
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div className="ap-num" style={{ fontSize: 12.5 }}>
                  {s.remaining} × R$ {brl(s.amount)}
                </div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>R$ {brl(s.amount * s.remaining)}</div>
              </div>
            </div>
          ))}
        </Card>
      </div>
    </ScreenShell>
  );
}

const th: React.CSSProperties = { padding: "8px 10px", fontWeight: 600 };
const td: React.CSSProperties = { padding: "7px 10px", whiteSpace: "nowrap" };

function Empty({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 14, fontSize: 12, color: "var(--muted)", textAlign: "center" }}>{children}</div>;
}

function LineRow({ line: l, year, first }: { line: ForecastLine; year: number; first: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 10,
        alignItems: "center",
        padding: "8px 12px",
        borderTop: first ? "none" : "0.5px solid var(--line-d)",
        opacity: l.excluded ? 0.5 : 1,
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {l.label}
        </div>
        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 1, display: "flex", gap: 8, alignItems: "center" }}>
          <span>média R$ {brl(l.average)}/mês</span>
          {l.excluded && <Pill tone="muted">fora da previsão</Pill>}
          {l.categoryId && (
            <form action={setCategoryForecast}>
              <input type="hidden" name="categoryId" value={l.categoryId} />
              <input type="hidden" name="exclude" value={l.excluded ? "false" : "true"} />
              <button
                type="submit"
                style={{
                  padding: 0,
                  background: "none",
                  border: "none",
                  fontSize: 11,
                  color: "var(--muted-d)",
                  textDecoration: "underline",
                  cursor: "pointer",
                }}
              >
                {l.excluded ? "voltar a projetar" : "não projetar"}
              </button>
            </form>
          )}
        </div>
      </div>
      {l.kind === "expense" && l.categoryId && !l.excluded ? (
        <div style={{ width: 96, textAlign: "right" }}>
          <div style={{ fontSize: 9.5, color: "var(--muted)", textTransform: "uppercase", letterSpacing: "0.08em" }}>
            previsto {year}
          </div>
          <InlineEditInput
            initialValue={l.planned != null ? String(Math.round(l.planned)) : ""}
            action={upsertBudget}
            hiddenFields={{ categoryId: l.categoryId, year: String(year), month: "0" }}
            fieldName="plannedAmount"
            placeholder={brl(l.average)}
            fontSize={12.5}
          />
        </div>
      ) : (
        <div className="ap-num" style={{ fontSize: 12.5, width: 96, textAlign: "right" }}>
          {l.excluded ? "—" : `R$ ${brl(l.monthly)}`}
        </div>
      )}
    </div>
  );
}
