# ISMS Backend — Setup & Deployment

One command per situation. Dev first, then production. Troubleshooting is at the
bottom — you shouldn't need it on a normal run.

## Quick Reference

| I want to... | Run this |
|---|---|
| Set up this repo for the first time (dev) | `npm install && npm run setup` |
| Start coding (dev, auto-restart) | `npm run dev` |
| Wipe my local DB and start clean | `npm run db:reset` |
| Load realistic demo data locally | `npm run db:seed:demo` |
| I changed `schema.prisma` — apply it (dev) | `npm run db:migrate` |
| Deploy to a server for the first time | `npm install && npm run start:prod` |
| Deploy an update to a running server | `git pull && npm install && npm run start:prod` |
| Just apply pending migrations, don't start the server | `npm run db:migrate:deploy` |

---

## Part 1 — Local Development

### 1.1 First-time setup

```bash
cp .env.example .env    # then fill in DATABASE_URL (and anything else you need locally)
npm install              # also runs `prisma generate` automatically (postinstall)
npm run setup             # generates the client, applies all migrations, seeds base data
```

`setup` = `prisma generate && prisma migrate dev --name init && node prisma/seed.js`. After this you have the 4 base logins (see `README.md`'s "Seeded Login Credentials").

### 1.2 Day-to-day

```bash
npm run dev
```

Runs on nodemon — restarts automatically on file changes.

### 1.3 Changing the database schema

1. Edit `prisma/schema.prisma`.
2. `npm run db:migrate` — this is `prisma migrate dev`, which diffs your schema against your local DB, generates a new file in `prisma/migrations/`, and applies it. It'll ask you to confirm if a change looks destructive.
3. **Commit the generated migration folder together with the `schema.prisma` change** — always as one commit. A schema change without its migration file is exactly what causes the drift problems in [Troubleshooting](#troubleshooting) below.

**Never use `npx prisma db push`** for a real change you intend to keep — it edits the database directly and skips migration files entirely, which is how this project ended up with undocumented drift more than once. It's fine only for truly throwaway local experiments you're going to `db:reset` away.

### 1.4 Wiping your local database

```bash
npm run db:reset
```

`prisma migrate reset --force && node prisma/seed.js` — drops your local database, recreates it from every migration in `prisma/migrations/` in order, and seeds the base data. **Irreversible, and only ever run this against your local dev database** (`DATABASE_URL` in `.env` — should say `localhost`). Prisma itself will refuse and demand explicit confirmation if it detects this is being run by an AI agent; that check exists for a reason — don't work around it without actually being sure of the target.

### 1.5 Realistic demo/UAT data

```bash
npm run db:seed:demo
```

Adds weeks of realistic water production, HR (employees/attendance/payroll/leave), and mart/pharmacy/restaurant/bakery data on top of the base seed. Safe to re-run — only touches its own 3 demo stations. Full detail in `README.md`'s "Demo/UAT Dataset" section. Refuses to run when `NODE_ENV=production` unless you explicitly opt in — see [2.3](#23-seeding-demoUAT-data-on-a-non-live-server) below.

---

## Part 2 — Production Deployment

### 2.1 First deploy on a fresh server

```bash
cp .env.example .env    # fill in every value — see the table below
npm install                # runs `prisma generate` automatically
npm run start:prod        # applies all migrations, THEN starts the server
```

`start:prod` = `prisma migrate deploy && node index.js`. **This is the only command you need** — it already applies migrations before starting; you do not need to separately run `npx prisma migrate deploy` first. If you were doing that manually before, that's exactly what caused the "wait, didn't I already run this?" confusion.

Required `.env` values for production:

| Variable | Description |
|---|---|
| `DATABASE_URL` | MySQL connection string |
| `JWT_ACCESS_SECRET` | Long random string (`openssl rand -hex 64`) |
| `JWT_REFRESH_SECRET` | A **different** long random string |
| `NODE_ENV` | `production` |
| `FRONTEND_URL` | The deployed frontend URL (for CORS) |
| `SMTP_PASS` | SMTP password for payslip/invite/OTP emails |
| `PESAPAL_ENV` | `live` for real payments |
| `PESAPAL_IPN_URL` | Publicly reachable URL for payment callbacks |

If you want the base seed (roles/permissions/default logins) on this fresh server too:

```bash
npm run db:seed
```

### 2.2 Routine deploys (updating a running server)

```bash
git pull
npm install          # picks up any new packages
npm run start:prod   # applies any new migrations, restarts
```

Using PM2 instead of a plain restart:

```bash
git pull
npm install
npx prisma migrate deploy   # apply migrations first — PM2 doesn't do this for you
pm2 reload isms-api         # zero-downtime reload (see ecosystem.config.js)
```

### 2.3 Seeding demo/UAT data on a non-live server

If you have a staging/demo tier on AWS (or anywhere else) that runs with `NODE_ENV=production` but has no real customers yet, and you want the realistic demo dataset there:

```bash
ALLOW_DEMO_SEED_IN_PROD=true npm run db:seed:demo
```

Only set that flag for this one run, against a tier you've confirmed has no real customer data. Never leave it set in a server's permanent environment config, and never use it anywhere real users are actually using the system — the data is realistic-looking but still synthetic, and mixing it with real records corrupts real financial/audit history.

---

## Troubleshooting

### "Error P3009: migrate found failed migrations"

A migration started applying and failed partway (or, for a single-statement `ALTER TABLE`, failed before changing anything at all). Prisma refuses to apply anything further until you tell it what actually happened to that migration.

1. **Find out what actually failed** — don't guess:
   ```bash
   npx prisma migrate status
   ```
   This prints the real underlying database error, not just the `P3009` code.

2. **Decide which resolution applies:**
   - If the migration is a single `ALTER TABLE`/`CREATE TABLE` statement (true for almost every migration in this project) and it failed, **nothing from it was applied** — MySQL/InnoDB DDL is atomic per-statement. Tell Prisma so:
     ```bash
     npx prisma migrate resolve --rolled-back "20260101000000_migration_name"
     ```
   - If you've manually confirmed the change genuinely did land in the database (rare — only for multi-statement migrations that partially ran), use `--applied` instead of `--rolled-back`.

3. **Fix the actual cause** (see the two common causes below), then:
   ```bash
   npx prisma migrate deploy
   ```

**Two causes have hit this project specifically:**

- **Table name case mismatch (Linux vs. Windows/macOS).** MySQL on Windows and macOS treats table names case-insensitively by default (`Foo` and `foo` are the same table); MySQL on Linux, including most self-managed EC2/Ubuntu boxes, defaults to case-*sensitive* table names (`lower_case_table_names=0`). A migration written/tested on Windows can silently reference a table in the wrong case and work fine there while failing on Linux with "table doesn't exist." This was audited and fixed project-wide on 2026-08-04. If it recurs, check **every** form a table name can appear in, not just the obvious ones — the first audit pass missed `DROP INDEX ... ON` (no trailing paren, unlike `CREATE INDEX ... ON` which has one) and had to be redone:
  - `CREATE TABLE`/`ALTER TABLE`/`DROP TABLE`/`RENAME TABLE` `` `X` ``
  - `REFERENCES` `` `X` ``
  - `... ON` `` `X` `` — both `CREATE [UNIQUE] INDEX ... ON \`X\`(cols)` and `DROP INDEX ... ON \`X\`` (no paren)
  - String literals inside dynamic SQL (`SET @ddl = '...'; PREPARE stmt FROM @ddl; EXECUTE stmt;`) — these are still real executed SQL, grep-and-fix them too
  - `information_schema` lookups comparing `table_name = 'literal'` — fix with `LOWER(table_name) = 'literal'` (lowercase literal) instead of matching an exact-case literal, since that's the one comparison that must work regardless of which way the target server's case-sensitivity goes, unlike a real DDL statement, which just needs to match whatever case that table was actually created with

  Group every match by lowercased table name; flag any group with more than one distinct case variant. Then separately cross-check the resulting case for all 91 tables against `schema.prisma` model names (**not just internal self-consistency** — an early audit pass got every migration file internally consistent but missed that 4 tables, `ApprovalRequest`/`TrustedDevice`/`PayrollBatch`/`CareersApiKey`, had been *originally created* in a case that didn't match `schema.prisma` at all, which would have deployed clean and then failed at runtime instead).

  **Verify on a genuinely case-sensitive database, not a scratch database on your own machine — that's not sufficient on Windows/macOS.** A from-empty `migrate deploy` against a *local* scratch database only proves the SQL is syntactically valid; on Windows/macOS MySQL it will report success even with real case mismatches still in the file, because the local server doesn't enforce case sensitivity — this is exactly how two rounds of "verified, should work now" fixes each still had table-case bugs left in them. Use Docker instead, matching Linux's actual default:
  ```bash
  docker run -d --name isms-verify-mysql -e MYSQL_ALLOW_EMPTY_PASSWORD=yes -e MYSQL_DATABASE=isms -p 3307:3306 mysql:8.0 --lower-case-table-names=0
  # wait for it to be reachable (mysql -uroot -h127.0.0.1 -P3307 -e "SELECT 1"), then:
  DATABASE_URL="mysql://root@localhost:3307/isms" npx prisma migrate deploy
  DATABASE_URL="mysql://root@localhost:3307/isms" node prisma/seed.js
  DATABASE_URL="mysql://root@localhost:3307/isms" node prisma/seed-demo.js   # exercises nearly every table — the real stress test
  docker rm -f isms-verify-mysql   # when done
  ```
  Confirm `SHOW VARIABLES LIKE 'lower_case_table_names';` reports `0` before trusting the result — that's what makes this a real test instead of another false-positive.
- **A column/constraint added `NOT NULL` with no default, on a table that already has rows.** MySQL can't backfill a value for existing rows without one. Prisma's own auto-generated warning comment at the top of the migration file (`/* Warnings: ... */`) will call this out explicitly if it's the cause.

### Migration drift ("the database doesn't match what migrations say it should")

Happens when a schema change was applied with `prisma db push` instead of a real migration (see [1.3](#13-changing-the-database-schema) — don't do this for real changes). Symptom: `prisma migrate status` reports drift, or the app throws `PrismaClientKnownRequestError: The column ... does not exist in the current database` even though `schema.prisma` clearly declares it.

Fix — capture the missing change as a real migration:

```bash
# 1. Generate the exact SQL needed to bring the schema.prisma model in line
#    with what's actually different (run against a database that currently
#    matches your migration history exactly — e.g. right after db:reset):
npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script

# 2. Create a new migration folder by hand:
mkdir prisma/migrations/$(date +%Y%m%d%H%M%S)_sync_drift_description

# 3. Paste the SQL from step 1 into migration.sql in that folder — but check
#    every table name's case against schema.prisma first (see the case-mismatch
#    cause above; `migrate diff` on Windows will reproduce that exact bug).

# 4. Apply and commit:
npx prisma migrate deploy
git add prisma/migrations/ prisma/schema.prisma
```

(`npx prisma migrate dev` normally does steps 1–2–4 for you interactively, but it refuses to run in a non-interactive shell/CI — the manual path above is the non-interactive equivalent.)

### Prisma Client fails to regenerate on Windows (`EPERM: operation not permitted, rename ... query_engine-windows.dll.node`)

Something still has the old client loaded — almost always a leftover `npm run dev` process. Find and stop it, then regenerate:

```bash
# PowerShell:
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Select-Object ProcessId, CommandLine
# kill the one running index.js/nodemon, then:
npx prisma generate
```

### Checking migration status

```bash
npx prisma migrate status
```

Expected healthy output: `Database schema is up to date!`. If it lists pending migrations, `npm run db:migrate:deploy`.

### Never do these in production

- `npm run db:reset` / `prisma migrate reset` — wipes the entire database.
- `npm run db:migrate` / `prisma migrate dev` — interactive, dev-only. Use `db:migrate:deploy` instead.
- `npx prisma db push` — skips migration files, causes the exact drift problem described above.
