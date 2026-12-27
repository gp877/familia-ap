/**
 * GET /api/agent/previsao?ano=AAAA — previsão de fluxo de caixa do ano
 * (mesmo cálculo da tela /financeiro/fluxo; ver lib/cashflow).
 */
import { agentRoute, num } from "@/lib/agent-api";
import { getAccountsWithBalances } from "@/lib/agent-queries";
import { buildForecast } from "@/lib/cashflow";

export const runtime = "nodejs";

export const GET = agentRoute(async ({ householdId, req }) => {
  const now = new Date();
  const raw = parseInt(new URL(req.url).searchParams.get("ano") ?? "", 10);
  const ano =
    Number.isFinite(raw) && raw >= 2020 && raw <= 2100
      ? raw
      : now.getMonth() >= 9
        ? now.getFullYear() + 1
        : now.getFullYear();
  const contas = await getAccountsWithBalances(householdId);
  const f = await buildForecast(householdId, ano, contas.totais.saldo_contas ?? 0);
  return {
    ano: f.year,
    base: { ano: f.baseYear, meses_com_dados: f.baseMonths },
    saldo_inicial: num(f.openingBalance),
    por_mes: {
      entradas: num(f.totals.income),
      dia_a_dia: num(f.totals.everyday),
      sem_categoria: num(f.totals.uncategorizedMonthly),
    },
    parcelas: { no_ano: num(f.totals.installmentsYear), depois_do_ano: num(f.totals.installmentsAfterYear) },
    saldo_final: num(f.totals.endBalance),
    meses: f.months.map((m) => ({
      mes: m.month,
      entradas: num(m.income),
      dia_a_dia: num(m.everyday),
      parcelas: num(m.installments),
      sobra: num(m.net),
      saldo: num(m.balance),
    })),
    linhas: f.lines.map((l) => ({
      categoria_id: l.categoryId,
      categoria: l.label,
      tipo: l.kind === "income" ? "receita" : "despesa",
      media_mensal: num(l.average),
      previsto_mensal: l.planned == null ? null : num(l.planned),
      fora_da_previsao: l.excluded,
      usado_por_mes: num(l.monthly),
    })),
    parcelas_contratadas: f.series.map((s) => ({
      descricao: s.description,
      conta: s.accountName,
      categoria: s.categoryLabel,
      valor_parcela: num(s.amount),
      pagas: s.paid,
      total: s.total,
      faltam: s.remaining,
      termina_em: s.months[s.months.length - 1],
    })),
  };
});
