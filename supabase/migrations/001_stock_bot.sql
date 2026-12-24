-- 马股收盘通知 bot：股票清单、设定、定时。可以重复执行。
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 股票清单（hold = 我持有的，watch = 我感兴趣的）
create table if not exists public.stocks (
  symbol     text primary key,
  name       text not null,
  grp        text not null check (grp in ('hold', 'watch')),
  created_at timestamptz not null default now()
);

-- 内部设定（含随机产生的密钥）
create table if not exists public.bot_settings (
  key   text primary key,
  value text not null
);

-- 开 RLS、没有任何 policy：只有 service key 能读写，外人看不到你持有什么
alter table public.stocks enable row level security;
alter table public.bot_settings enable row level security;
revoke all on public.stocks, public.bot_settings from anon, authenticated;
grant select, insert, update, delete on public.stocks, public.bot_settings to service_role;

insert into public.bot_settings (key, value) values
  ('cron_secret', encode(extensions.gen_random_bytes(32), 'hex')),
  ('webhook_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

-- 调用 Edge Function；放在 private schema，外部 API 碰不到
create schema if not exists private;
create or replace function private.call_stock_bot(action text) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://bauxcyrcigyqzcgslkzl.supabase.co/functions/v1/stock-bot',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select value from public.bot_settings where key = 'cron_secret')
    ),
    body := jsonb_build_object('action', action),
    timeout_milliseconds := 120000
  );
$$;
revoke all on function private.call_stock_bot(text) from public;

-- cron 是 UTC：10:00 = 马来西亚 18:00。18:10 是后备，18:00 已经发了就不会再发。
select cron.schedule('stock-bot-daily', '0 10 * * 1-5', $$select private.call_stock_bot('daily')$$);
select cron.schedule('stock-bot-daily-retry', '10 10 * * 1-5', $$select private.call_stock_bot('daily_final')$$);
