# ISMS Backend — Deployment Guide

## Environment Setup

Copy `.env.example` to `.env` and fill in all values before running anything.

```bash
cp .env.example .env
```

Key variables to set for production:

| Variable | Description |
|---|---|
| `DATABASE_URL` | MySQL connection string |
| `JWT_ACCESS_SECRET` | Long random string (use `openssl rand -hex 64`) |
| `JWT_REFRESH_SECRET` | Different long random string |
| `NODE_ENV` | Set to `production` |
| `FRONTEND_URL` | The deployed frontend URL (for CORS) |
| `SMTP_PASS` | SMTP password for payslip and invite emails |
| `PESAPAL_ENV` | Set to `live` for real payments |
| `PESAPAL_IPN_URL` | Publicly reachable URL for payment callbacks |

---

## First Deployment (Fresh Server)

```bash
# 1. Install dependencies
npm install

# 2. Apply all migrations and start the server
npm run start:prod
```

`start:prod` runs `prisma migrate deploy && node index.js` — it applies all pending
migrations in order before starting the server. Safe to run on every deploy.

If you also need the initial seed data (permissions, roles, super admin):

```bash
# After start:prod, in a separate terminal:
npm run deploy:seed
```

---

## Routine Deployment (Updating Production)

```bash
# Pull latest code, then:
npm install          # install any new packages
npm run start:prod   # applies new migrations + restarts server
```

If using a process manager like PM2:

```bash
npm install
npx prisma migrate deploy   # run migrations first
pm2 restart isms-backend    # then restart the process
```

---

## Making Schema Changes (Development Workflow)

**Never use `prisma db push` — it skips migration files and causes drift.**

### Step 1 — Edit `prisma/schema.prisma`

Make your field/table changes in the schema file.

### Step 2 — Generate the migration SQL

```bash
npm run db:migrate
# or explicitly:
npx prisma migrate dev --name describe_your_change
```

This creates a new SQL file in `prisma/migrations/` and applies it to your local dev database.
Review the generated SQL before committing.

To generate the SQL file without applying it (if working against production directly):

```bash
npx prisma migrate dev --create-only --name describe_your_change
# Then mark it applied on the current DB since the change is already there:
npx prisma migrate resolve --applied "TIMESTAMP_describe_your_change"
```

### Step 3 — Commit the migration file

Always commit the generated `prisma/migrations/TIMESTAMP_name/migration.sql` file
together with the `schema.prisma` change. Never commit one without the other.

### Step 4 — Deploy to production

```bash
npx prisma migrate deploy
# or via the npm script:
npm run deploy:migrate
```

---

## Fixing Migration Drift

If the database schema has been modified outside of migrations (e.g. via `prisma db push`
or manual SQL), run this to detect and capture the drift:

```bash
# 1. Generate a migration for any unapplied changes
npx prisma migrate dev --create-only --name sync_schema_drift

# 2. Mark it as applied (the DB already has these changes)
npx prisma migrate resolve --applied "TIMESTAMP_sync_schema_drift"

# 3. Verify — should say "Database schema is up to date!"
npx prisma migrate status
```

---

## Marking an Existing Migration as Applied

Use this **only** when the SQL in a migration has already been applied to the database
by some other means (e.g. manual SQL run, previous `db:push`) and you just want to
register it in the `_prisma_migrations` table without running it again:

```bash
npx prisma migrate resolve --applied "20260610102742_first_migration"
```

**Important:** After marking as applied, verify with `prisma migrate status` that there
is no drift. If drift is reported, the SQL was NOT actually in the database — run it first:

```bash
npx prisma db execute --file ./prisma/migrations/TIMESTAMP_name/migration.sql --schema ./prisma/schema.prisma
```

Then `migrate status` should show `Database schema is up to date!`.

---

## Checking Migration Status

```bash
npx prisma migrate status
```

Expected healthy output: `Database schema is up to date!`

If it lists pending migrations, run `npm run deploy:migrate` to apply them.

---

## Available npm Scripts

| Script | What it does | Use in |
|---|---|---|
| `npm run start:prod` | `prisma migrate deploy` then `node index.js` | Production |
| `npm run deploy:migrate` | Apply pending migrations only | Production |
| `npm run deploy:seed` | Run the seed file | After first deploy |
| `npm run deploy:fresh` | Migrate + seed (first deploy shortcut) | Production (once) |
| `npm run dev` | Start with nodemon (auto-restart on file change) | Development |
| `npm run db:migrate` | Generate + apply migration for schema changes | Development |
| `npm run db:generate` | Regenerate Prisma client after schema change | Development |
| `npm run db:studio` | Open Prisma Studio (visual DB browser) | Development |
| `npm run build` | Generate Prisma client | CI/build step |

**Never use in production:**
- `db:reset` — wipes the entire database
- `db:migrate` (`migrate dev`) — intended for development only; use `deploy:migrate` instead

---

## Regenerating the Prisma Client

If you see errors like `Property X does not exist on type PrismaClient`:

```bash
npx prisma generate
# or:
npm run db:generate
```

This is run automatically on `npm install` via the `postinstall` hook.
