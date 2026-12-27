-- Weather: where a trip's forecast is taken from ("Place|lat|lon"), and a shared copy of each forecast so MET Norway is asked only when it has news.
alter table trips add column if not exists weather_at text;
create table if not exists weather_cache(id text primary key, data jsonb not null, modified text, expires_at timestamptz not null);
alter table weather_cache enable row level security;
