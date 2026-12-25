create table if not exists users (
  id int generated always as identity primary key,
  name text not null,
  email text not null unique check (email = lower(email)),
  password_hash text not null,
  role text not null check (role in ('admin', 'member')),
  colour text not null,
  active boolean not null default true
);

create table if not exists tasks (
  id int generated always as identity primary key,
  external_ref text unique,
  title text not null,
  description text not null default '',
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'review', 'done')),
  due_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists micro_tasks (
  id int generated always as identity primary key,
  task_id int not null references tasks (id) on delete cascade,
  title text not null,
  assignee_id int not null references users (id),
  planned_date date,
  estimate_hours float8 check (estimate_hours > 0 and estimate_hours <= 24),
  done_at timestamptz,
  position int not null
);

create index if not exists micro_tasks_planned_date on micro_tasks (planned_date);
create index if not exists micro_tasks_task_id on micro_tasks (task_id);
