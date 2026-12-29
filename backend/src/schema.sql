create table if not exists users (
  id int generated always as identity primary key,
  name text not null,
  email text not null unique check (email = lower(email)),
  password_hash text not null,
  role text not null check (role in ('admin', 'member', 'viewer')),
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

create table if not exists sprints (
  id int generated always as identity primary key,
  name text not null,
  start_date date,
  end_date date,
  state text not null default 'planned' check (state in ('planned', 'active', 'closed'))
);
create unique index if not exists sprints_one_active on sprints (state) where state = 'active';

alter table tasks add column if not exists type text not null default 'task' check (type in ('task', 'bug', 'story'));
alter table tasks add column if not exists priority text not null default 'medium' check (priority in ('high', 'medium', 'low'));
alter table tasks add column if not exists sprint_id int references sprints (id) on delete set null;

create table if not exists comments (
  id int generated always as identity primary key,
  task_id int not null references tasks (id) on delete cascade,
  user_id int not null references users (id),
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists comments_task_id on comments (task_id);

-- user_id is empty when Claude made the change with its token.
create table if not exists history (
  id int generated always as identity primary key,
  task_id int not null references tasks (id) on delete cascade,
  user_id int references users (id),
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists history_task_id on history (task_id);

alter table tasks add column if not exists labels text[] not null default '{}';
alter table tasks add column if not exists blocked text; -- why the task is stuck, or empty when it is not
alter table users add column if not exists seen_at timestamptz not null default now(); -- when they last read their updates

create table if not exists column_limits (
  id int generated always as identity primary key,
  status text not null unique check (status in ('todo', 'in_progress', 'review')),
  max int not null check (max between 1 and 99)
);

-- The order people chose by dragging. Without one, a task sorts by its number.
alter table tasks add column if not exists rank numeric;

-- The Discussion page. A reply has the parent_id of the message it answers.
create table if not exists posts (
  id int generated always as identity primary key,
  parent_id int references posts (id) on delete cascade,
  user_id int not null references users (id),
  body text not null,
  solved boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists posts_parent_id on posts (parent_id);

create table if not exists projects (
  id int generated always as identity primary key,
  name text not null,
  description text not null default '',
  colour text not null
);
alter table tasks add column if not exists project_id int references projects (id) on delete set null;

-- shortcut: files live in the database, at most 5 MB each. Move them to file storage when there are many.
create table if not exists files (
  id int generated always as identity primary key,
  project_id int references projects (id) on delete set null,
  user_id int not null references users (id),
  name text not null,
  size int not null,
  data bytea not null,
  created_at timestamptz not null default now()
);

-- Groups on the Discussion page, made by admins. Only admins and the people in members can see one.
-- A message without a group is in General, which is for everyone.
create table if not exists discussions (
  id int generated always as identity primary key,
  name text not null,
  topic text not null default ''
);
alter table discussions add column if not exists members int[] not null default '{}';
alter table posts add column if not exists discussion_id int references discussions (id);
create index if not exists posts_discussion_id on posts (discussion_id);
alter table posts add column if not exists edited_at timestamptz;

-- A viewer sees what an admin sees and changes nothing.
alter table users drop constraint if exists users_role_check, add constraint users_role_check check (role in ('admin', 'member', 'viewer'));
alter table tasks add column if not exists discussion_id int references discussions (id) on delete set null;
-- A group takes its messages with it, so they never become visible to others. A reply outlives the message it answers.
alter table posts drop constraint if exists posts_discussion_id_fkey, drop constraint if exists posts_parent_id_fkey,
  add constraint posts_discussion_id_fkey foreign key (discussion_id) references discussions (id) on delete cascade,
  add constraint posts_parent_id_fkey foreign key (parent_id) references posts (id) on delete set null;
