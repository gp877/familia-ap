/**
 * Previsão de fluxo de caixa (tela /financeiro/fluxo).
 *
 * Para cada mês do ano previsto:
 *   entradas  = média mensal das receitas do ano-base (por categoria)
 *   dia a dia = média mensal das despesas NÃO parceladas do ano-base (por
 *               categoria), ou o valor definido no Orçamento do ano previsto
 *   parcelas  = parcelas de cartão já contratadas que ainda vão vencer
 *
 * Regra dos totais = Dashboard/DRE: sem transferência interna e sem `ignored`
 * (o que inclui tudo que está "fora da família" em conta acessória).
 * Compra parcelada fica FORA da média pra não contar duas vezes: a parte que
 * falta pagar já entra como parcela contratada.
 */
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { bankAccounts, budgets, categories, invoices, transactions } from "@/db/schema";

export type ForecastLine = {
  categoryId: string | null;
  label: string;
  kind: "income" | "expense";
  /** média mensal no ano-base */
  average: number;
  /** valor mensal definido no Orçamento do ano previsto (substitui a média) */
  planned: number | null;
  /** categoria marcada como gasto pontual — fora da previsão */
  excluded: boolean;
  /** valor usado em cada mês (0 quando excluída) */
  monthly: number;
};

export type InstallmentSeries = {
  description: string;
  accountName: string;
  categoryLabel: string | null;
  amount: number;
  paid: number;
  total: number;
  remaining: number;
  /** "YYYY-MM" de cada parcela que falta */
  months: string[];
};

export type ForecastMonth = {
  month: string; // YYYY-MM
  income: number;
  everyday: number;
  installments: number;
  net: number;
  balance: number;
};

const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return ym(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

export async function buildForecast(householdId: string, year: number, openingBalance: number) {
  const baseYear = year - 1;
  const baseStart = `${baseYear}-01-01`;
  const baseEnd = `${baseYear + 1}-01-01`;

  const realTx = sql`${transactions.householdId} = ${householdId} AND ${transactions.status} != 'ignored' AND ${transactions.isInternalTransfer} = false`;

  const [cats, budgetRows, avgRows, monthsRow, instRows] = await Promise.all([
    db.query.categories.findMany({ where: eq(categories.householdId, householdId) }),
    db.query.budgets.findMany({ where: and(eq(budgets.householdId, householdId), eq(budgets.year, year)) }),
    db
      .select({
        categoryId: transactions.categoryId,
        kind: transactions.kind,
        total: sql<string>`coalesce(sum(${transactions.amount}::numeric), 0)::text`,
      })
      .from(transactions)
      .where(
        sql`${realTx} AND ${transactions.occurredOn} >= ${baseStart}::date AND ${transactions.occurredOn} < ${baseEnd}::date AND (${transactions.kind} = 'credit' OR coalesce(${transactions.installmentTotal}, 1) <= 1)`
      )
      .groupBy(transactions.categoryId, transactions.kind),
    db
      .select({ n: sql<number>`count(distinct to_char(${transactions.occurredOn}, 'YYYY-MM'))::int` })
      .from(transactions)
      .where(sql`${realTx} AND ${transactions.occurredOn} >= ${baseStart}::date AND ${transactions.occurredOn} < ${baseEnd}::date`),
    db
      .select({
        accountId: transactions.bankAccountId,
        accountName: bankAccounts.name,
        description: transactions.description,
        amount: transactions.amount,
        current: transactions.installmentCurrent,
        total: transactions.installmentTotal,
        occurredOn: sql<string>`to_char(${transactions.occurredOn}, 'YYYY-MM-DD')`,
        categoryId: transactions.categoryId,
        refMonth: invoices.referenceMonth,
        dueMonth: sql<string | null>`to_char(${invoices.dueDate}, 'YYYY-MM')`,
      })
      .from(transactions)
      .leftJoin(invoices, eq(invoices.id, transactions.invoiceId))
      .leftJoin(bankAccounts, eq(bankAccounts.id, transactions.bankAccountId))
      .where(sql`${realTx} AND ${transactions.kind} = 'debit' AND ${transactions.installmentTotal} > 1`),
  ]);

  const baseMonths = Math.max(1, monthsRow[0]?.n ?? 0);
  const catById = new Map(cats.map((c) => [c.id, c]));
  const labelOf = (id: string | null) => {
    if (!id) return null;
    const c = catById.get(id);
    if (!c) return null;
    const p = c.parentId ? catById.get(c.parentId) : null;
    return p ? `${p.name} › ${c.name}` : c.name;
  };
  const isExcluded = (id: string | null) => {
    if (!id) return false;
    const c = catById.get(id);
    if (!c) return false;
    return c.excludeFromForecast || (c.parentId ? (catById.get(c.parentId)?.excludeFromForecast ?? false) : false);
  };
  // Orçamento do ano previsto: mês 0 = valor mensal do ano inteiro.
  const plannedByCat = new Map<string, number>();
  for (const b of budgetRows) if (b.month === 0) plannedByCat.set(b.categoryId, parseFloat(b.plannedAmount));

  const lines: ForecastLine[] = [];
  const seen = new Set<string>();
  for (const r of avgRows) {
    const kind = r.kind === "credit" ? "income" : "expense";
    const average = parseFloat(r.total) / baseMonths;
    const planned = kind === "expense" && r.categoryId ? (plannedByCat.get(r.categoryId) ?? null) : null;
    const excluded = isExcluded(r.categoryId);
    if (r.categoryId) seen.add(r.categoryId);
    lines.push({
      categoryId: r.categoryId,
      label: labelOf(r.categoryId) ?? "Sem categoria",
      kind,
      average,
      planned,
      excluded,
      monthly: excluded ? 0 : (planned ?? average),
    });
  }
  // Categoria com orçamento no ano previsto mas sem gasto no ano-base.
  for (const [catId, planned] of plannedByCat) {
    if (seen.has(catId)) continue;
    const c = catById.get(catId);
    if (!c || c.kind !== "expense") continue;
    const excluded = isExcluded(catId);
    lines.push({
      categoryId: catId,
      label: labelOf(catId) ?? c.name,
      kind: "expense",
      average: 0,
      planned,
      excluded,
      monthly: excluded ? 0 : planned,
    });
  }
  lines.sort((a, b) => b.average - a.average || a.label.localeCompare(b.label));

  // Parcelas: cada parcela de uma compra repete data, descrição e valor.
  // Pega a ÚLTIMA parcela vista de cada compra e projeta as que faltam.
  type Last = (typeof instRows)[number] & { payMonth: string };
  const lastBySeries = new Map<string, Last>();
  for (const r of instRows) {
    if (!r.current || !r.total) continue;
    const payMonth = r.dueMonth ?? (r.refMonth ? addMonths(r.refMonth, 1) : addMonths(r.occurredOn.slice(0, 7), r.current));
    const key = `${r.accountId}|${r.description}|${r.total}|${r.amount}|${r.occurredOn}`;
    const cur = lastBySeries.get(key);
    if (!cur || r.current > (cur.current ?? 0)) lastBySeries.set(key, { ...r, payMonth });
  }
  const series: InstallmentSeries[] = [];
  const instByMonth = new Map<string, number>();
  for (const r of lastBySeries.values()) {
    const remaining = (r.total ?? 0) - (r.current ?? 0);
    if (remaining <= 0) continue;
    const amount = parseFloat(r.amount);
    const months: string[] = [];
    for (let k = 1; k <= remaining; k++) {
      const m = addMonths(r.payMonth, k);
      months.push(m);
      instByMonth.set(m, (instByMonth.get(m) ?? 0) + amount);
    }
    series.push({
      description: r.description,
      accountName: r.accountName ?? "—",
      categoryLabel: labelOf(r.categoryId),
      amount,
      paid: r.current ?? 0,
      total: r.total ?? 0,
      remaining,
      months,
    });
  }
  series.sort((a, b) => b.amount * b.remaining - a.amount * a.remaining);

  const income = lines.filter((l) => l.kind === "income").reduce((s, l) => s + l.monthly, 0);
  const everyday = lines.filter((l) => l.kind === "expense").reduce((s, l) => s + l.monthly, 0);

  const months: ForecastMonth[] = [];
  let balance = openingBalance;
  for (let m = 1; m <= 12; m++) {
    const month = ym(year, m);
    const installments = instByMonth.get(month) ?? 0;
    const net = income - everyday - installments;
    balance += net;
    months.push({ month, income, everyday, installments, net, balance });
  }

  const uncategorized = lines.filter((l) => !l.categoryId && l.kind === "expense").reduce((s, l) => s + l.average, 0);
  const installmentsAfterYear = [...instByMonth.entries()]
    .filter(([m]) => m > ym(year, 12))
    .reduce((s, [, v]) => s + v, 0);

  return {
    year,
    baseYear,
    baseMonths,
    openingBalance,
    lines,
    series: series.filter((s) => s.months.some((m) => m >= ym(year, 1))),
    months,
    totals: {
      income,
      everyday,
      installmentsYear: months.reduce((s, m) => s + m.installments, 0),
      installmentsAfterYear,
      uncategorizedMonthly: uncategorized,
      endBalance: balance,
      lowest: months.reduce((lo, m) => (m.balance < lo.balance ? m : lo), months[0]),
    },
  };
}
