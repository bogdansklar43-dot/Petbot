create table if not exists teams (
  id bigint generated always as identity primary key,
  code text unique not null,
  data jsonb not null,
  version int not null default 0
);
create table if not exists members (
  uid bigint primary key,
  team bigint not null references teams(id) on delete cascade,
  slot smallint not null check (slot in (1, 2)),  -- не больше двух человек
  name text,
  seen double precision,
  unique (team, slot)
);
-- из браузера таблицы закрыты, работает с ними только функция
alter table teams enable row level security;
alter table members enable row level security;
grant select, insert, update, delete on teams, members to service_role;
