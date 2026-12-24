import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fmtPct, fmtPrice, formatList, formatReport, formatTable, myt, parseCommand, parseQuote, pickCandidates,
  type Quote, type Row,
} from "../supabase/functions/stock-bot/lib.ts";

const T = Date.UTC(2026, 11, 23, 9, 0) / 1000; // 12-23 17:00 MYT
const q = (o: Partial<Quote> = {}): Quote => ({ price: 10.06, prevClose: 9.96, high: 10.08, low: 9.95, time: T, ...o });
const row = (name: string, quote: Quote | null, grp: "hold" | "watch" = "hold"): Row =>
  ({ stock: { symbol: "1155.KL", name, grp }, quote });

test("马来西亚时间跨日", () => {
  assert.deepEqual(myt(T), { date: "2026-12-23", time: "17:00", weekday: "三" });
  assert.equal(myt(Date.UTC(2026, 11, 23, 16, 30) / 1000).date, "2026-12-24");
});

test("parseQuote：正常、缺数据、找不到股票", () => {
  const meta = { regularMarketPrice: 0.805, chartPreviousClose: 0.78, regularMarketTime: T, regularMarketDayHigh: 0.815, regularMarketDayLow: 0.78 };
  assert.equal(parseQuote({ chart: { result: [{ meta }] } })?.price, 0.805);
  assert.equal(parseQuote({ chart: { result: [{ meta: { ...meta, regularMarketPrice: null } }] } }), null);
  assert.equal(parseQuote({ chart: { result: null } }), null);
});

test("pickCandidates：只要 Bursa，完全吻合优先", () => {
  const json = { quotes: [
    { symbol: "3182.KL", exchange: "KLS", shortname: "GENTING" },
    { symbol: "4715.KL", exchange: "KLS", shortname: "GENM" },
    { symbol: "G13.SI", exchange: "SES", shortname: "Genting Sing" },
  ] };
  assert.deepEqual(pickCandidates("genting", json), [{ symbol: "3182.KL", name: "GENTING" }]);
  assert.deepEqual(pickCandidates("4715.kl", json), [{ symbol: "4715.KL", name: "GENM" }]);
  assert.equal(pickCandidates("gent", json).length, 2);
  assert.deepEqual(pickCandidates("x", {}), []);
});

test("parseCommand", () => {
  assert.deepEqual(parseCommand("/watch@my_bot top glove, 7113，inari"), { cmd: "watch", args: ["top glove", "7113", "inari"] });
  assert.deepEqual(parseCommand("/list"), { cmd: "list", args: [] });
  assert.equal(parseCommand("hello"), null);
});

test("数字格式", () => {
  assert.equal(fmtPrice(0.805), "0.805");
  assert.equal(fmtPrice(10), "10.00");
  assert.equal(fmtPrice(null), "-");
  assert.equal(fmtPct(q()), "+1.00");
  assert.equal(fmtPct(q({ price: 2.19, prevClose: 2.2 })), "-0.45");
  assert.equal(fmtPct(q({ price: 100000, prevClose: 100001 })), "0.00");
});

test("表格每行等宽，手机放得下", () => {
  const text = formatTable([row("MAYBANK", q()), row("VERYLONGNAME", q({ price: 0.805, prevClose: 0.78 })), row("X", null)], "2026-12-23");
  const lines = text.replace(/<\/?pre>/g, "").split("\n");
  assert.equal(new Set(lines.map((l) => l.length)).size, 1);
  assert.ok(lines[0].length <= 35, `太宽：${lines[0].length}`);
});

test("报告分两类、转义 HTML、标明没成交和缺数据", () => {
  const r = formatReport("标题", [row("P&O", q()), row("OLD", q({ time: T - 86400 }), "watch"), row("BAD", null, "watch")], "2026-12-23");
  assert.match(r, /我持有的[\s\S]*P&amp;O[\s\S]*我感兴趣的[\s\S]*OLD\*/);
  assert.match(r, /当天没有成交/);
  assert.match(r, /N\/A = /);
  assert.doesNotMatch(formatReport("标题", [row("A", q())], "2026-12-23"), /感兴趣/);
});

test("清单", () => {
  assert.match(formatList([]), /空的/);
  assert.match(formatList([{ symbol: "0166.KL", name: "INARI", grp: "watch" }]), /INARI（0166）/);
});
