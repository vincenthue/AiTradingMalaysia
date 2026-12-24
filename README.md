# 马股收盘通知

周一到周五傍晚 6 点，Telegram bot 发送你选的马股的收盘价、涨跌、最高、最低，分成两张表：**我持有的** 和 **我感兴趣的**。只发通知，不做任何交易。

## 在 Telegram 里改清单

| 指令 | 作用 |
|---|---|
| `/buy maybank` | 加进「我持有的」 |
| `/watch inari` | 加进「我感兴趣的」 |
| `/remove inari` | 从清单删除 |
| `/list` | 看目前的清单 |
| `/now` | 马上看一次价格 |

可以写名称或代号（`1155`），一次多只用逗号分开。对清单里已有的股票再用 `/buy` 或 `/watch` 就会换类别。想看大盘指数：`/watch klci`。

## 怎么运作

全部在 Supabase 上跑，电脑不用开着：

- 数据库定时（pg_cron）18:00 调用 Edge Function `stock-bot`；18:10 是后备，已经发过就不会再发
- `stock-bot` 从 Yahoo Finance 拿价格，发到 Telegram；公共假期只发「今天休市」
- 你打的指令由 Telegram 传给同一个 function，只接受 `TELEGRAM_CHAT_ID` 这个聊天室

| 文件 | 内容 |
|---|---|
| `supabase/functions/stock-bot/lib.ts` | 讯息文字、表格排版、解析数据（想改讯息长相改这里） |
| `supabase/functions/stock-bot/index.ts` | Telegram、Yahoo、数据库、指令 |
| `supabase/migrations/001_stock_bot.sql` | 数据表和定时 |

## 设置

1. 在 Supabase SQL Editor 执行 `supabase/migrations/001_stock_bot.sql`（换项目的话先改里面的网址）
2. 部署 Edge Function `stock-bot`，关闭 JWT 验证（function 自己会检查密钥）
3. Supabase → **Edge Functions → Secrets** 加入 `TELEGRAM_BOT_TOKEN` 和 `TELEGRAM_CHAT_ID`
4. 在 SQL Editor 执行 `select private.call_stock_bot('setup');`，Telegram 会收到「设定完成」

**不要**把 token 写进代码或任何会被 commit 的文件，这个 repo 是公开的。

## 测试

```powershell
node --test tests/lib.test.ts
```

旧的马股／美股模拟交易系统已移除，代码还在 git 历史里（commit `4fe9ba1` 及之前）。
