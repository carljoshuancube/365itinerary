-- Automatic WhatsApp sending, incoming replies, live flight times. Keys are stored encrypted (see api-neon/auto.mjs).
create table connections(id text primary key, data jsonb not null default '{}', secret text, ok_at timestamptz, error text, updated_at timestamptz not null default now());
create table wa_messages(id text primary key, dir text not null default 'out' check(dir in ('out','in')), kind text not null, trip_id text references trips(id) on delete cascade, item_id text references itinerary_items(id) on delete set null, guest_id text references guests(id) on delete set null, supplier_id text references suppliers(id) on delete set null, phone text not null, body text, wamid text unique, status text not null default 'sending', error text, at timestamptz not null default now());
create index on wa_messages(at desc); create index on wa_messages(phone, at desc);
create table flight_live(item_id text primary key references itinerary_items(id) on delete cascade, state text, eta timestamptz, note text, alerted timestamptz, checked_at timestamptz not null default now());
alter table connections enable row level security; alter table wa_messages enable row level security; alter table flight_live enable row level security;
-- Client location is switched off for now (the app shows a demo). To allow it again: alter table locations drop constraint sharing_switched_off;
alter table locations add constraint sharing_switched_off check(false) not valid;
