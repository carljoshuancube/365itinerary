-- Enquiries, quotations, invoices, receipts, payment checks, checklists, client location (opt-in) and operator logins.
-- Run on its own first, outside a transaction: alter type item_type add value if not exists 'shop';
alter table users drop constraint if exists users_role_check;
alter table users add constraint users_role_check check(role in ('admin','agent','operator'));
alter table users add column if not exists brand_id text references brands(id) on delete set null;
alter table brands add column if not exists pay_info text, add column if not exists terms text, add column if not exists in_app boolean not null default false;
alter table itinerary_items add column if not exists flight_status text;
alter table photos add column if not exists owner text;
create table enquiries(id text primary key, name text not null, phone text, email text, place text, start_date date, end_date date, size int check(size>0), budget text, wants text, source text, status text not null default 'New' check(status in ('New','Quoted','Won','Lost')), brand_id text references brands(id) on delete set null, trip_id text references trips(id) on delete set null, notes text, created_at timestamptz not null default now());
create table bills(id text primary key, seq bigint, kind text not null check(kind in ('quote','invoice','receipt')), trip_id text references trips(id) on delete set null, guest_id text references guests(id) on delete set null, enquiry_id text references enquiries(id) on delete set null, bill_to text, issued date not null default current_date, due date, currency text not null default 'USD', lines jsonb not null default '[]', discount numeric not null default 0 check(discount>=0), tax numeric not null default 0 check(tax between 0 and 100), notes text, status text not null default 'Draft' check(status in ('Draft','Sent','Accepted','Declined','Part paid','Paid','Cancelled')), parent_id text, brand_id text references brands(id) on delete set null, answered_at timestamptz, created_at timestamptz not null default now());
create table payments(id text primary key, bill_id text not null references bills(id) on delete cascade, guest_id text references guests(id) on delete set null, amount numeric not null check(amount>0), method text, reference text, paid_on date, proof text, status text not null default 'To verify' check(status in ('To verify','Verified','Rejected')), checked_by text, checked_at timestamptz, note text, created_at timestamptz not null default now());
create table checklists(id text primary key, name text not null, kind text not null, items text not null, hours int not null default 24, sort numeric not null default 0);
create table locations(id text primary key references guests(id) on delete cascade, lat float8 not null check(lat between -90 and 90), lon float8 not null check(lon between -180 and 180), acc float8, at timestamptz not null default now(), until timestamptz not null);
create index on bills(trip_id); create index on payments(bill_id); create index on enquiries(brand_id);
alter table enquiries enable row level security; alter table bills enable row level security; alter table payments enable row level security; alter table checklists enable row level security; alter table locations enable row level security;
insert into checklists values
('c-flight','Before your flight','flight',E'Passport or I.D.\nVisa and entry papers\nBooking reference or e-ticket\nCheck in online\nLiquids and sharp items in checked bags\nPhone and charger\nMedicines in hand luggage',24,1),
('c-activity','Before your activity','activity',E'I.D. or passport\nHat and sunscreen\nMosquito repellent\nComfortable closed shoes\nDrinking water\nCamera or phone, charged',14,2),
('c-hotel','Before check-out','hotel',E'Check the safe and bathroom\nSettle extras at reception\nReturn the room key\nChargers and adaptors',14,3) on conflict do nothing;
insert into message_templates(id,name,body,sort) values
('checklist','Guest: checklist','{checklist_name}: {item}, {date} at {time}\n\n{checklist}\n\n{agency}',3.5),
('dayof','Provider: day-of reminder','Hello {provider}, a reminder for today from {agency}:\n{item}\n{time}, {place}\nGuests: {pax} ({names})\n{ref}{meet}{driver}{requests}{note}\nPlease reply CONFIRM.',7.5) on conflict do nothing;
update message_templates set body=replace(body,'\n',chr(10)) where id in ('checklist','dayof');
