// Descrição genérica da IA ("Transferência PIX") sem o nome de quem recebeu/pagou:
// recupera o nome do texto bruto do extrato (Unicred: "( Doc.: DEB PIX / FULANO )").
const GENERICAS = /^(transfer[êe]ncia pix(-sim)?|pagamento pix|recebimento (de )?pix|cr[ée]dito recebimento de pix|liquida[çc][ãa]o de t[íi]tulo|transfer[êe]ncia ted|recebimento de ted|envio ted|pix autom[áa]tico)$/i;

function nomeDoBruto(raw: string): string | null {
  const m = raw.match(/\/\s*([^/()]+?)\s*\)\s*$/);
  if (!m) return null;
  let nome = m[1].trim();
  const aposCodigo = nome.match(/^\d[\d./-]*\s*-\s*(.+)$/); // "05587280000108 - COND HORIZONTAL IATE CLUBE"
  if (aposCodigo) nome = aposCodigo[1];
  if (!/[a-z]/i.test(nome) || nome.length < 3) return null;
  const pequenas = new Set(["de", "da", "do", "das", "dos", "e"]);
  return nome
    .toLowerCase()
    .split(/\s+/)
    .map((w, i) => (i > 0 && pequenas.has(w) ? w : /^(ltda|sa|s\/a|me|eireli|epp)$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

export function enrichDescription(description: string, rawDescription: string | null | undefined): string {
  const d = (description ?? "").trim();
  if (!rawDescription || !GENERICAS.test(d)) return d;
  const nome = nomeDoBruto(rawDescription);
  if (!nome) return d;
  if (/^transfer[êe]ncia pix/i.test(d)) return `Transferência PIX para ${nome}`;
  if (/^(recebimento|cr[ée]dito)/i.test(d)) return `Recebimento PIX de ${nome}`;
  return `${d} · ${nome}`;
}
