// 马股收盘通知 bot（Supabase Edge Function）
// - Supabase 定时（周一到周五 18:00 马来西亚时间）调用 action=daily → 发收盘表格
// - Telegram 把你打的指令传进来（webhook）→ 加减股票
// 两种调用都要带各自的密钥；另外只回应 TELEGRAM_CHAT_ID 这个聊天室。
import {
  type Candidate, type Group, type Quote, type Row, type Stock,
  formatList, formatReport, GROUP_LABEL, HELP, myt, parseCommand, parseQuote, pickCandidates,
} from "./lib.ts";

const env = (k: string): string => {
  const v = Deno.env.get(k);
  if (!v) throw new Error(`缺少环境变量 ${k}`);
  return v;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowSeconds = () => Math.floor(Date.now() / 1000);
const KLCI: Candidate = { symbol: "^KLSE", name: "KLCI" };

// ---------- 数据库（PostgREST） ----------

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  return JSON.parse(env("SUPABASE_SECRET_KEYS")).default;
}

async function db(path: string, init: RequestInit = {}, prefer = ""): Promise<any> {
  const key = serviceKey();
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, { ...init, headers });
  if (!r.ok) throw new Error(`数据库错误 HTTP ${r.status}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}

const getStocks = (): Promise<Stock[]> => db("stocks?select=symbol,name,grp&order=created_at,symbol");
const getSetting = async (key: string): Promise<string | null> =>
  (await db(`bot_settings?select=value&key=eq.${key}`))[0]?.value ?? null;
const setSetting = (key: string, value: string) =>
  db("bot_settings", { method: "POST", body: JSON.stringify({ key, value }) }, "resolution=merge-duplicates");

// ---------- Telegram ----------

async function telegram(method: string, body: unknown): Promise<void> {
  const token = env("TELEGRAM_BOT_TOKEN");
  for (let attempt = 1; ; attempt++) {
    let problem: string;
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) return;
      const desc = (await r.json().catch(() => ({}))).description ?? "";
      problem = `HTTP ${r.status} ${desc}`;
    } catch (e) {
      problem = (e as Error).name; // 不记录 message：里面可能有带 token 的网址
    }
    if (attempt >= 3) throw new Error(`Telegram ${method} 失败：${problem}`);
    await sleep(2000 * attempt);
  }
}

const send = (text: string, html = false) =>
  telegram("sendMessage", {
    chat_id: env("TELEGRAM_CHAT_ID"), text, ...(html ? { parse_mode: "HTML" } : {}),
  });

// ---------- Yahoo ----------

async function yahoo(path: string): Promise<any> {
  let problem = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(1500 * attempt);
    const host = attempt % 2 ? "query2" : "query1";
    try {
      const r = await fetch(`https://${host}.finance.yahoo.com${path}`, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(10000),
      });
      if (r.ok) return await r.json();
      problem = `HTTP ${r.status}`;
      await r.body?.cancel();
      if (r.status === 404) break;
    } catch (e) {
      problem = (e as Error).name;
    }
  }
  throw new Error(`Yahoo ${problem}`);
}

async function getQuote(symbol: string): Promise<Quote | null> {
  try {
    return parseQuote(await yahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`));
  } catch (e) {
    console.error(symbol, (e as Error).message);
    return null;
  }
}

async function search(query: string): Promise<Candidate[]> {
  if (/^\^?(klci|klse)$/i.test(query)) return [KLCI];
  const q = encodeURIComponent(query);
  return pickCandidates(query, await yahoo(`/v1/finance/search?q=${q}&quotesCount=20&newsCount=0`));
}

// ---------- 报告 ----------

async function getRows(stocks: Stock[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < stocks.length; i += 5) { // 一次 5 只，避免被 Yahoo 限流
    rows.push(...await Promise.all(
      stocks.slice(i, i + 5).map(async (stock) => ({ stock, quote: await getQuote(stock.symbol) })),
    ));
  }
  return rows;
}

async function daily(final: boolean): Promise<string> {
  const today = myt(nowSeconds());
  if (await getSetting("last_sent") === today.date) return "already sent";
  try {
    const stocks = await getStocks();
    if (!stocks.length) {
      await send("清单还是空的，所以今天没有收盘价可以发。\n\n" + HELP);
    } else {
      const index = await getQuote(KLCI.symbol); // 用指数判断今天有没有开市
      if (!index) throw new Error("拿不到指数数据");
      if (myt(index.time).date !== today.date) {
        await send(`📅 ${today.date}（${today.weekday}）马股今天休市`);
      } else {
        const rows = await getRows(stocks);
        // 第一次（18:00）有缺就等 18:10 再试；最后一次就把拿得到的先发出去
        const missing = rows.filter((r) => !r.quote).length;
        if (missing === rows.length || (missing && !final)) throw new Error(`${missing} 只股票拿不到数据`);
        await send(formatReport(`🇲🇾 马股收盘 ${today.date}（${today.weekday}）`, rows, today.date), true);
      }
    }
  } catch (e) {
    if (final) await send("⚠️ 今天拿不到马股收盘数据（Yahoo 没有回应）。晚一点可以打 /now 再试。");
    throw e;
  }
  await setSetting("last_sent", today.date);
  return "sent";
}

async function sendNow(): Promise<void> {
  const stocks = await getStocks();
  if (!stocks.length) return send(formatList(stocks));
  const [index, rows] = await Promise.all([getQuote(KLCI.symbol), getRows(stocks)]);
  const latest = Math.max(index?.time ?? 0, ...rows.map((r) => r.quote?.time ?? 0));
  if (!latest) return send("⚠️ 现在拿不到数据，请晚一点再试。");
  const t = myt(latest);
  await send(formatReport(`🇲🇾 马股最新价 ${t.date}（${t.weekday}）${t.time}`, rows, t.date), true);
}

// ---------- 指令 ----------

async function add(query: string, grp: Group): Promise<string> {
  const found = await search(query);
  if (!found.length) return `❌ 找不到「${query}」，试试用股票代号，例如 1155`;
  if (found.length > 1) {
    const list = found.slice(0, 8).map((c) => `• ${c.name}（${c.symbol.replace(/\.KL$/, "")}）`).join("\n");
    return `❓「${query}」有几只，请用代号再打一次：\n${list}`;
  }
  const stock = { ...found[0], grp };
  await db("stocks", { method: "POST", body: JSON.stringify(stock) }, "resolution=merge-duplicates");
  return `✅ ${stock.name}（${stock.symbol.replace(/\.KL$/, "")}）→ ${GROUP_LABEL[grp]}`;
}

async function remove(query: string): Promise<string> {
  const q = query.toUpperCase().replace(/\.KL$/, "");
  const hit = (await getStocks()).find((s) =>
    s.symbol.replace(/\.KL$/, "") === q || s.name.toUpperCase() === q
  );
  if (!hit) return `❌ 清单里没有「${query}」，打 /list 看目前的清单`;
  await db(`stocks?symbol=eq.${encodeURIComponent(hit.symbol)}`, { method: "DELETE" });
  return `🗑️ 已删除 ${hit.name}`;
}

async function handleMessage(text: string): Promise<void> {
  const c = parseCommand(text);
  const actions: Record<string, (q: string) => Promise<string>> = {
    buy: (q) => add(q, "hold"),
    watch: (q) => add(q, "watch"),
    remove,
  };
  if (c && Object.hasOwn(actions, c.cmd)) {
    if (!c.args.length) return send(`要写股票名称或代号，例如：/${c.cmd} maybank`);
    const out: string[] = [];
    for (const a of c.args.slice(0, 20)) out.push(await actions[c.cmd](a));
    return send(out.join("\n"));
  }
  if (c?.cmd === "list") return send(formatList(await getStocks()));
  if (c?.cmd === "now") return sendNow();
  return send(HELP);
}

/** 把 Telegram 的讯息接到这个 function，并设定输入框旁边的指令菜单 */
async function setup(): Promise<string> {
  await telegram("setWebhook", {
    url: `${env("SUPABASE_URL")}/functions/v1/stock-bot`,
    secret_token: await getSetting("webhook_secret"),
    allowed_updates: ["message"],
  });
  await telegram("setMyCommands", {
    commands: [
      { command: "now", description: "马上看一次价格" },
      { command: "list", description: "看目前的清单" },
      { command: "buy", description: "加进「我持有的」，例如 /buy maybank" },
      { command: "watch", description: "加进「我感兴趣的」，例如 /watch inari" },
      { command: "remove", description: "从清单删除，例如 /remove inari" },
    ],
  });
  await send("✅ 设定完成！\n\n" + HELP);
  return "setup done";
}

// ---------- 入口 ----------

Deno.serve(async (req) => {
  try {
    const cron = req.headers.get("x-cron-secret");
    if (cron) {
      if (cron !== await getSetting("cron_secret")) return new Response("forbidden", { status: 403 });
      const { action } = await req.json();
      if (action === "setup") return new Response(await setup());
      if (action === "daily" || action === "daily_final") {
        return new Response(await daily(action === "daily_final"));
      }
      return new Response("unknown action", { status: 400 });
    }

    const hook = req.headers.get("x-telegram-bot-api-secret-token");
    if (!hook || hook !== await getSetting("webhook_secret")) return new Response("forbidden", { status: 403 });
    const msg = (await req.json()).message;
    if (msg?.text && String(msg.chat?.id) === env("TELEGRAM_CHAT_ID")) {
      try {
        await handleMessage(msg.text);
      } catch (e) {
        console.error((e as Error).message);
        await send("⚠️ 刚才出错了，请再试一次。").catch(() => {});
      }
    }
    return new Response("ok"); // 一律回 200，否则 Telegram 会重复传同一则讯息
  } catch (e) {
    console.error((e as Error).message);
    return new Response((e as Error).message, { status: 500 });
  }
});
