# Task Board

A small internal board in the style of Jira: a backlog with sprints, tasks split into micro tasks, a plan by day, week and month,
comments and history on every task, and an API that lets Claude add work.
- `backend/`: Express, PostgreSQL and the API. Tables are in `backend/src/schema.sql`.
- `frontend/`: React and Vite, the screens.

The backend also serves the built front end, so there is one app to host.

## Run it on your computer

Needs Node 24 or newer. PostgreSQL comes from a development package, so there is nothing else to install.

1. In `frontend`: `npm ci`, then `npm run build`.
2. In `backend`: `npm ci`, then copy `.env.example` to `.env` and fill in the two secrets.
3. In `backend`: `npm run dev-db` and leave it running.
4. In `backend`: `npm run add-user` to add an admin. Run it again for each person.
5. In `backend`: `npm start`, and open http://localhost:3000

While changing the front end, keep the backend running and use `npm run dev` in `frontend` for instant updates.

On Windows, keep the project in a folder with a short path. PostgreSQL fails to start when file paths pass 260 characters.
On Mac or Linux, if npm says it skipped the install script of `@embedded-postgres`, allow it with `npm install-scripts approve`.

## Open it on other devices in the same network

1. Run `ipconfig` and find this computer's IPv4 address, for example 192.168.1.20.
2. In `backend/.env`, set `APP_URL=http://192.168.1.20:3000` and restart `npm start`.
3. If Windows asks about the firewall, allow Node.js on private networks only.
4. On the other device, open that address and log in.

This is plain http, so passwords are not encrypted on the network. Use it only on a network you trust, never on public Wi-Fi.
The live site always uses HTTPS. The local and live boards have separate databases.

## Local backups

While `npm run dev-db` runs, it saves everything to `backend/backups/` when it starts and then every hour. There is one file per day,
and the newest 30 are kept. Copy the folder to a USB drive now and then, because it is on the same disk as the database.
The files contain emails and password hashes, so keep them private.

To restore: stop the app and the database, rename `backend/.dev-db` to `.dev-db-old`, start `npm run dev-db`, then run
`npm run restore backups/2027-01-08.json` with the file you want, and start the app.

## Test it

Run these in `backend`. `npm test` starts its own temporary database and checks the rules for the admin, member and Claude token.
`npm run typecheck` checks the types, in either folder.

## People

Admins add and change people on the board's People page: name, email, role, password, and active or inactive.
An admin can change everything, a member updates their own work, and a view-only admin sees everything an admin sees but changes nothing.
Use the command below for the first admin, or if every admin is locked out.

`npm run add-user`, in `backend`, asks for an email. A new email adds a person. An existing one lets you reset the password,
or set the person inactive or active. Both a reset and setting someone inactive log them out.

## Sprints

Admins create sprints on the List page, put tasks in them, and start one at a time. The Board then shows only that sprint,
and All work shows everything. Completing a sprint sends its unfinished tasks back to the backlog. Without a running sprint,
the Board shows all tasks except those finished in an earlier sprint.

## Working on the board

- **Blocked:** anyone with work in a task can mark it as blocked and say why. Moving it to Done removes the mark.
- **Limits:** an admin can set how many tasks a column should have at most. Going over it shows a warning and stops nobody.
- **Order:** drag a card or a backlog row up or down. Everyone sees the same order.
- **Projects:** each has its own board, list, timeline and files. Search looks through all of them.
- **Discussion:** admins make groups with a name, topic and members, and give tasks in them. Only admins and the group's members can see a group. General is for everyone. Type `@` to mention someone, it shows in their Updates. Members can edit their own messages. Admins can edit and delete any message.
- **Files:** at most 5 MB each, kept in the database, so they are in the backups too.
- **Shortcuts:** `/` or `Ctrl K` goes to the search box and `C` creates a task.
- **Discussion:** anyone can ask for help, everyone can reply, and the writer or an admin marks it as solved.
- **Updates:** shows each person what others did on the tasks where they have work, and new messages in Discussion. There are no emails.

## Deploy on Render

`render.yaml` describes the app and its PostgreSQL database. Both use Render's smallest paid plans. The free plans do not
fit: the free database is deleted after about a month and has no backups, and the free app has no shell for `add-user`.

1. Put this project in a GitHub repository.
2. In Render, choose New, then Blueprint, and pick the repository. Check the price and region, then apply.
   Render creates the database, both secrets and the HTTPS address. Tables are created on the first start.
3. Open the app's Shell and run `npm run add-user --prefix backend` to add the admin, then each person.
4. The Claude token is `CLAUDE_API_TOKEN` on the app's Environment page.
5. Check the login block: log in once with a wrong password, then find `Failed login` in the app's logs. `ip` must be your own
   public address. If it is not, count from the right end of `forwardedFor` to your address and set `TRUST_PROXY` in
   `render.yaml` to that position, where the last entry is 1. Never set it higher, or an attacker can dodge the block.

Every push to the main branch deploys again. With a custom domain, add `APP_URL` with the full `https://` address.
Keep one copy of the app running, because the failed-login counter is kept in memory.

## Back up and restore

Render backs up a paid database all the time, and can restore any moment from the past 3 days (7 on a Pro workspace).
Test one restore before launch:

1. Open the database's Recovery page, choose Point-in-Time Recovery, and restore to a moment at least 10 minutes ago.
   This makes a new database and leaves the real one alone.
2. Set the app's `DATABASE_URL` to the new database's internal address, and check that your tasks are there.
3. Set `DATABASE_URL` back, then delete the new database, because it costs money.

For a copy that lasts longer, use Create export on the same page and download it. Render keeps exports for 7 days.

## Connect Claude

Give the admin `APP_URL` and `CLAUDE_API_TOKEN` privately. Claude sends the token as `Authorization: Bearer <token>`.

| Request | Use |
| --- | --- |
| `GET /api/people` | Names and emails |
| `GET /api/plan?from=2027-01-04&to=2027-01-10` | How busy each person is |
| `POST /api/tasks` | Add 1 to 50 tasks, all or nothing |

A task may also have a `type` (task, bug or story) and a `priority` (high, medium or low). New tasks go to the backlog.
It may have up to 10 `labels`, as a list of short texts. Give each task its own `external_ref`. Sending the same request again then never adds it twice.
To replace the token, change `CLAUDE_API_TOKEN` and restart the app.
