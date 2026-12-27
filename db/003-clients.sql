create table brands(id text primary key default gen_random_uuid()::text, name text not null, logo text, whatsapp text, email text, website text, sort numeric not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create trigger touch before update on brands for each row execute function touch();
alter table brands enable row level security;
alter table trips add column brand_id text references brands(id) on delete set null;
