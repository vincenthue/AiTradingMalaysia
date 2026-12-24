// 纯逻辑：解析 Yahoo 数据、解析指令、排版表格。不连网络，方便测试。

export type Group = "hold" | "watch";
export type Stock = { symbol: string; name: string; grp: Group };
export type Quote = {
  price: number;
  prevClose: number;
  high: number | null;
  low: number | null;
  time: number; // 最后成交时间（unix 秒）
};
export type Row = { stock: Stock; quote: Quote | null };
export type Candidate = { symbol: string; name: string };

export const GROUP_LABEL: Record<Group, string> = {
  hold: "💼 我持有的",
  watch: "👀 我感兴趣的",
};

export const HELP = [
  "可以用的指令：",
  "/buy maybank：加进「我持有的」",
  "/watch inari：加进「我感兴趣的」",
  "/remove inari：从清单删除",
  "/list：看目前的清单",
  "/now：马上看一次价格",
  "",
  "可以写名称或代号（1155），一次多只用逗号分开：/watch inari, 7113",
  "对已经在清单里的股票再用 /buy 或 /watch，就会移到那一类。",
  "每个交易日傍晚 6 点自动发送收盘价。",
].join("\n");

const MYT_OFFSET = 8 * 3600; // 马来西亚没有夏令时

/** unix 秒 → 马来西亚时间的 { date: "2026-12-23", time: "17:00", weekday: "三" } */
export function myt(unixSeconds: number) {
  const d = new Date((unixSeconds + MYT_OFFSET) * 1000);
  const iso = d.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), weekday: "日一二三四五六"[d.getUTCDay()] };
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

/** Yahoo chart API（range=1d）的回应 → Quote；数据不完整就回 null，宁可不显示也不显示错的 */
export function parseQuote(json: any): Quote | null {
  const m = json?.chart?.result?.[0]?.meta;
  const price = num(m?.regularMarketPrice);
  const prevClose = num(m?.chartPreviousClose);
  const time = num(m?.regularMarketTime);
  if (price === null || prevClose === null || time === null) return null;
  return { price, prevClose, time, high: num(m.regularMarketDayHigh), low: num(m.regularMarketDayLow) };
}

/** 从 Yahoo 搜索结果挑出 Bursa 的股票：完全吻合就只回那一只，否则回全部候选 */
export function pickCandidates(query: string, json: any): Candidate[] {
  const q = query.trim().toUpperCase().replace(/\.KL$/, "");
  const all: Candidate[] = (json?.quotes ?? [])
    .filter((x: any) => x?.exchange === "KLS" && /\.KL$/.test(x.symbol ?? ""))
    .map((x: any) => ({ symbol: x.symbol, name: x.shortname || x.longname || x.symbol }));
  const exact = all.filter((c) => c.symbol === `${q}.KL` || c.name.toUpperCase() === q);
  return exact.length === 1 ? exact : all;
}

/** "/watch@my_bot inari, 7113" → { cmd: "watch", args: ["inari", "7113"] } */
export function parseCommand(text: string): { cmd: string; args: string[] } | null {
  const m = text.trim().match(/^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  if (!m) return null;
  const args = (m[2] ?? "").split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
  return { cmd: m[1].toLowerCase(), args };
}

/** Bursa 低价股会用到 3 位小数（0.805），其他 2 位 */
export function fmtPrice(v: number | null): string {
  if (v === null) return "-";
  const three = v.toFixed(3);
  return three.endsWith("0") ? v.toFixed(2) : three;
}

export function fmtPct(q: Quote): string {
  const pct = (q.price / q.prevClose - 1) * 100;
  const s = pct.toFixed(2);
  if (Number(s) === 0) return "0.00";
  return pct > 0 ? `+${s}` : s;
}

const MAX_NAME = 8;

/** 等宽字体表格。栏宽按内容自动缩到最小，手机屏幕才不会换行。 */
export function formatTable(rows: Row[], sessionDate: string): string {
  const cells = [["Stock", "Close", "Chg%", "High", "Low"]];
  for (const { stock, quote } of rows) {
    const name = stock.name.slice(0, MAX_NAME);
    if (!quote) {
      cells.push([name, "N/A", "-", "-", "-"]);
      continue;
    }
    const stale = myt(quote.time).date !== sessionDate;
    cells.push([
      name + (stale ? "*" : ""), fmtPrice(quote.price),
      stale ? "-" : fmtPct(quote), stale ? "-" : fmtPrice(quote.high), stale ? "-" : fmtPrice(quote.low),
    ]);
  }
  const w = cells[0].map((_, i) => Math.max(...cells.map((r) => r[i].length)));
  const lines = cells.map((r) =>
    r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join(" ")
  );
  lines.splice(1, 0, "-".repeat(lines[0].length));
  return `<pre>${escapeHtml(lines.join("\n"))}</pre>`;
}

export function formatReport(title: string, rows: Row[], sessionDate: string): string {
  const parts = [`<b>${escapeHtml(title)}</b>`];
  for (const grp of ["hold", "watch"] as Group[]) {
    const g = rows.filter((r) => r.stock.grp === grp);
    if (g.length) parts.push(`${GROUP_LABEL[grp]}\n${formatTable(g, sessionDate)}`);
  }
  if (rows.some((r) => r.quote && myt(r.quote.time).date !== sessionDate)) {
    parts.push("* 当天没有成交，显示的是上一次的价格");
  }
  if (rows.some((r) => !r.quote)) parts.push("N/A = 这次拿不到这只股票的数据");
  return parts.join("\n\n");
}

export function formatList(stocks: Stock[]): string {
  if (!stocks.length) return "清单还是空的。\n\n" + HELP;
  return (["hold", "watch"] as Group[]).map((grp) => {
    const g = stocks.filter((s) => s.grp === grp);
    const body = g.length ? g.map((s) => `• ${s.name}（${s.symbol.replace(/\.KL$/, "")}）`).join("\n") : "（没有）";
    return `${GROUP_LABEL[grp]}\n${body}`;
  }).join("\n\n");
}
