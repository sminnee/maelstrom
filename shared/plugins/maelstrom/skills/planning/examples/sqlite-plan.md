# SQLite persistence and verified Member accounts

# Executive summary

## Now

- The API keeps one Member record in a JSON file.
- There is no Member identity: anyone who opens the page is that one Member.
- The home page's "Log in" button goes straight to the Member home.

## When we're done

- The API keeps its data in one SQLite database.
- A person signs up with an email address and a password, and verifies the email by a link.
- Only a signed-in Member with a verified email can use the app.
- Each Member has their own Member record.
- A Member who forgets the password gets a reset link by email.

The approach: move the Member store to SQLite first (this session), keyed by a Member id, then
add accounts, then password reset, as three tasks on this branch.

## Smallest diff vs simplest end state

- **Smallest diff:** keep the JSON file, add a Member id to the file name, and add accounts in a
  second JSON file.
- **Simplest end state:** one SQLite database through Kysely, as the one way to the database.
  It deletes the JSON file store and its file locking. It takes in the tidy entry "the JSON
  store rewrites the whole file on each save".
- **Chosen: simplest end state.** Accounts are relational data, and two JSON files would need
  their own locking and a join in application code.

## Components

The API reaches the database through Kysely, a typed query builder. SQLite runs in a worker
thread, so no query blocks the event loop.

```svg
<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="1070" height="350" viewBox="0 0 1070 350">
<title>Member store before and after: the API goes from one JSON file to SQLite through Kysely and a worker thread</title>
<style>
.bg{fill:#ffffff}
.box{fill:#f3f4f6;stroke:#6b7280;stroke-width:1.2}
.new{fill:#e0f2fe;stroke:#0369a1;stroke-width:1.5}
.later{fill:#ffffff;stroke:#6b7280;stroke-width:1.2;stroke-dasharray:6 4}
.gone{fill:#fef2f2;stroke:#b91c1c;stroke-width:1.2;stroke-dasharray:3 3}
.zone{fill:none;stroke:#9ca3af;stroke-width:1;stroke-dasharray:4 4}
.edge{stroke:#374151;stroke-width:1.5;fill:none}
.dash{stroke-dasharray:5 4}
.head{fill:#374151}
.rule{stroke:#9ca3af;stroke-width:1}
text{font-family:system-ui,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;font-size:14px;fill:#111827}
.t{font-weight:600}
.s{font-size:12px;fill:#4b5563}
.m{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;fill:#111827;white-space:pre}
.nt{fill:#0369a1}
.red{fill:#b91c1c}
.x{text-decoration:line-through}
@media (prefers-color-scheme: dark){
.bg{fill:#111827}.box{fill:#1f2937;stroke:#9ca3af}.new{fill:#0c2d48;stroke:#38bdf8}
.later{fill:#111827;stroke:#9ca3af}.gone{fill:#3b1212;stroke:#f87171}.zone{stroke:#6b7280}
.edge{stroke:#d1d5db}.head{fill:#d1d5db}.rule{stroke:#4b5563}
text,.m{fill:#f3f4f6}.s{fill:#9ca3af}.nt{fill:#7dd3fc}.red{fill:#f87171}}
</style>
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" class="head"/></marker></defs>
<rect class="bg" width="1070" height="350"/>
<text x="20" y="28" class="t">Before</text>
<rect class="box" x="20" y="42" width="220" height="60" rx="6"/>
<text x="130" y="64" text-anchor="middle" class="t">API</text>
<text x="130" y="82" text-anchor="middle" class="s">startWorkout, Workout.close,</text>
<text x="130" y="96" text-anchor="middle" class="s">GET /api/member/summary</text>
<rect class="gone" x="290" y="42" width="200" height="60" rx="6"/>
<text x="390" y="68" text-anchor="middle" class="t x red">JsonFileMemberStore</text>
<text x="390" y="86" text-anchor="middle" class="s">sync, one record</text>
<rect class="gone" x="540" y="42" width="240" height="60" rx="6"/>
<text x="660" y="68" text-anchor="middle" class="m x red">api/data/member-record.json</text>
<text x="660" y="86" text-anchor="middle" class="s">one Member for every visitor</text>
<path class="edge" d="M240,72H288" marker-end="url(#a)"/>
<path class="edge" d="M490,72H538" marker-end="url(#a)"/>

<text x="20" y="150" class="t">After</text>
<rect class="zone" x="10" y="160" width="597" height="120" rx="8"/>
<text x="20" y="272" class="s">main thread (event loop)</text>
<rect class="zone" x="613" y="160" width="296" height="120" rx="8"/>
<text x="623" y="272" class="s">worker thread</text>

<rect class="box" x="20" y="175" width="130" height="76" rx="6"/>
<text x="85" y="198" text-anchor="middle" class="t">API</text>
<text x="85" y="216" text-anchor="middle" class="s">Member id</text>
<text x="85" y="231" text-anchor="middle" class="m">default</text>
<rect class="new" x="170" y="175" width="130" height="76" rx="6"/>
<text x="235" y="198" text-anchor="middle" class="t">MemberStore</text>
<text x="235" y="216" text-anchor="middle" class="s">async, by Member id</text>
<text x="235" y="231" text-anchor="middle" class="s">SqliteMemberStore</text>
<rect class="new" x="320" y="175" width="130" height="76" rx="6"/>
<text x="385" y="198" text-anchor="middle" class="t">Kysely&lt;DB&gt;</text>
<text x="385" y="216" text-anchor="middle" class="s">typed queries,</text>
<text x="385" y="231" text-anchor="middle" class="s">Migrator at open</text>
<rect class="new" x="470" y="175" width="130" height="76" rx="6"/>
<text x="535" y="198" text-anchor="middle" class="t">WorkerDriver</text>
<text x="535" y="216" text-anchor="middle" class="s">one connection,</text>
<text x="535" y="231" text-anchor="middle" class="s">under a mutex</text>
<rect class="new" x="620" y="175" width="130" height="76" rx="6"/>
<text x="685" y="198" text-anchor="middle" class="t">worker.ts</text>
<text x="685" y="216" text-anchor="middle" class="s">one statement</text>
<text x="685" y="231" text-anchor="middle" class="s">per message</text>
<rect class="new" x="770" y="175" width="130" height="76" rx="6"/>
<text x="835" y="198" text-anchor="middle" class="t">node:sqlite</text>
<text x="835" y="216" text-anchor="middle" class="m">DatabaseSync</text>
<text x="835" y="231" text-anchor="middle" class="s">WAL, foreign keys</text>
<rect class="new" x="925" y="175" width="135" height="76" rx="6"/>
<text x="992" y="198" text-anchor="middle" class="m">data/tally.db</text>
<text x="992" y="216" text-anchor="middle" class="m">DATABASE_PATH</text>
<text x="992" y="231" text-anchor="middle" class="s">one per worktree</text>
<path class="edge" d="M150,213H168" marker-end="url(#a)"/>
<path class="edge" d="M300,213H318" marker-end="url(#a)"/>
<path class="edge" d="M450,213H468" marker-end="url(#a)"/>
<path class="edge" d="M600,213H618" marker-end="url(#a)"/>
<path class="edge" d="M750,213H768" marker-end="url(#a)"/>
<path class="edge" d="M900,213H923" marker-end="url(#a)"/>
<text x="20" y="306" class="s">A message carries SQL and parameters in, and rows, changes and the last insert row id out. A transaction holds the one connection until it commits or rolls back.</text>
<rect class="new" x="20" y="322" width="14" height="14" rx="2"/>
<text x="42" y="334" class="s">new in this task</text>
<rect class="box" x="160" y="322" width="14" height="14" rx="2"/>
<text x="182" y="334" class="s">exists, changes</text>
<rect class="gone" x="300" y="322" width="14" height="14" rx="2"/>
<text x="322" y="334" class="s">removed</text>
</svg>
```

## Database changes

This session builds one table. Tasks 2 and 3 add three more, designed now in ADR 0004.

```svg
<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" width="900" height="395" viewBox="0 0 900 395">
<title>Database tables: member_record now, and account, sign_in and link_token from ADR 0004 for tasks 2 and 3</title>
<style>
.bg{fill:#ffffff}
.box{fill:#f3f4f6;stroke:#6b7280;stroke-width:1.2}
.new{fill:#e0f2fe;stroke:#0369a1;stroke-width:1.5}
.later{fill:#ffffff;stroke:#6b7280;stroke-width:1.2;stroke-dasharray:6 4}
.gone{fill:#fef2f2;stroke:#b91c1c;stroke-width:1.2;stroke-dasharray:3 3}
.zone{fill:none;stroke:#9ca3af;stroke-width:1;stroke-dasharray:4 4}
.edge{stroke:#374151;stroke-width:1.5;fill:none}
.dash{stroke-dasharray:5 4}
.head{fill:#374151}
.rule{stroke:#9ca3af;stroke-width:1}
text{font-family:system-ui,-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;font-size:14px;fill:#111827}
.t{font-weight:600}
.s{font-size:12px;fill:#4b5563}
.m{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px;fill:#111827;white-space:pre}
.nt{fill:#0369a1}
.red{fill:#b91c1c}
.x{text-decoration:line-through}
@media (prefers-color-scheme: dark){
.bg{fill:#111827}.box{fill:#1f2937;stroke:#9ca3af}.new{fill:#0c2d48;stroke:#38bdf8}
.later{fill:#111827;stroke:#9ca3af}.gone{fill:#3b1212;stroke:#f87171}.zone{stroke:#6b7280}
.edge{stroke:#d1d5db}.head{fill:#d1d5db}.rule{stroke:#4b5563}
text,.m{fill:#f3f4f6}.s{fill:#9ca3af}.nt{fill:#7dd3fc}.red{fill:#f87171}}
</style>
<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" class="head"/></marker></defs>
<rect class="bg" width="900" height="395"/>
<text x="20" y="44" class="t">Now (task 1)</text>
<text x="330" y="44" class="t">Later (tasks 2 and 3, design in ADR 0004)</text>

<rect class="new" x="20" y="60" width="250" height="104" rx="6"/>
<text x="32" y="80" class="t m">member_record</text>
<line class="rule" x1="20" y1="90" x2="270" y2="90"/>
<text x="32" y="106" class="m">member_id   TEXT PRIMARY KEY</text>
<text x="32" y="128" class="m">record      TEXT NOT NULL</text>
<text x="32" y="150" class="m">updated_at  TEXT NOT NULL</text>
<text x="20" y="184" class="s">record is JSON, parsed by memberRecordSchema.</text>
<text x="20" y="200" class="s">member_id is "default" until task 2,</text>
<text x="20" y="216" class="s">then the account id.</text>

<rect class="new" x="20" y="240" width="250" height="56" rx="6"/>
<text x="32" y="262" class="t">Migrator tables</text>
<text x="32" y="282" class="s">history and lock, kept by Kysely</text>

<rect class="later" x="330" y="60" width="260" height="148" rx="6"/>
<text x="342" y="80" class="t m">account</text>
<line class="rule" x1="330" y1="90" x2="590" y2="90"/>
<text x="342" y="106" class="m">id             PRIMARY KEY</text>
<text x="342" y="128" class="m">email          UNIQUE NOCASE</text>
<text x="342" y="150" class="m">password_hash  scrypt, salted</text>
<text x="342" y="172" class="m">verified_at</text>
<text x="342" y="194" class="m">created_at</text>

<rect class="later" x="650" y="60" width="230" height="104" rx="6"/>
<text x="662" y="80" class="t m">sign_in</text>
<line class="rule" x1="650" y1="90" x2="880" y2="90"/>
<text x="662" y="106" class="m">token_hash  PRIMARY KEY</text>
<text x="662" y="128" class="m">account_id</text>
<text x="662" y="150" class="m">expires_at</text>

<rect class="later" x="650" y="200" width="230" height="148" rx="6"/>
<text x="662" y="220" class="t m">link_token</text>
<line class="rule" x1="650" y1="230" x2="880" y2="230"/>
<text x="662" y="246" class="m">token_hash  PRIMARY KEY</text>
<text x="662" y="268" class="m">account_id</text>
<text x="662" y="290" class="m">purpose     verify | reset</text>
<text x="662" y="312" class="m">expires_at</text>
<text x="662" y="334" class="m">used_at</text>

<path class="edge dash" d="M270,102H328" marker-end="url(#a)"/>
<path class="edge dash" d="M650,124H620V102H592" marker-end="url(#a)"/>
<path class="edge dash" d="M650,264H620V102H592"/>
<text x="330" y="230" class="s">Each token table keeps only</text>
<text x="330" y="246" class="s">the SHA-256 of a token.</text>

<rect class="new" x="20" y="368" width="14" height="14" rx="2"/>
<text x="42" y="380" class="s">built in this task</text>
<rect class="later" x="170" y="368" width="14" height="14" rx="2"/>
<text x="192" y="380" class="s">later task, recorded in ADR 0004</text>
</svg>
```

## Behaviour changes

| Who | Before | After this session |
| --- | --- | --- |
| A Member | One Member record for everyone. | One Member record for each Member id. Until task 2, every visitor is the Member `default`. |

## Operational changes

| Area | Before | After this session |
| --- | --- | --- |
| Runtime | No Node version is pinned above 22. | Node 24 is required, in dev and in CI. |
| Dev reset | Delete the JSON file. | Delete `data/`. Each worktree has its own database. |
| Dev data | The JSON record holds old practice data. | That data is not imported. The new database starts empty. |

## Infrastructure changes

| System | Before | After this session |
| --- | --- | --- |
| Storage | One JSON file, `api/data/member-record.json`. | One SQLite database, `data/tally.db` (path from `DATABASE_PATH`). |
| API start | No schema. | The API migrates the database at start. Old code refuses to open a database that a newer migration has changed. |

## Key decisions

1. **Kysely now, as the one way to the database**, not raw SQL and not an ORM. The data will
   grow: more sports, many Members, and later streaks and friends. Accounts are the first
   relational data, so the layer goes in before them. Kysely gives typed queries and results
   from one hand-written `DB` interface, a schema builder and a migrator, and the SQL stays
   visible.
2. **`node:sqlite` in a worker thread**, with an 80-line Kysely driver of our own. The SQLite
   libraries have only synchronous APIs, and the worker keeps queries off the event loop. No
   native package, and no community dialect for `node:sqlite` is mature enough to depend on.
3. **One table, with the record as JSON.** The code always reads the record whole, so columns
   would add nothing yet. When a later feature needs to query inside it (streaks, say), a
   migration splits that part into its own table.
4. **Node 24** in `.nvmrc` and `engines`. The dev host has Node 22 now.
5. **The dev JSON record is not imported.** It is dev data, and task 2 would orphan it on the
   `default` id.
6. **ADR 0004 fixes the account design now** (tables, cookie, password hash, mail through an
   HTTP mail API), so that tasks 2 and 3 share it.

## Risks

- **Node 24 is not on the dev host.** The build session checks `node --version` first, and
  stops to ask when Node 24 is not on the path.
- **The worker under `tsx` and vitest.** The worker file must load in both. The build checks
  this early.

## Out of scope

- A Member record for each sport: the app has one sport now. When a second sport
  comes, a migration adds `sport` to the `member_record` key.
- Backups of `data/tally.db`, and hosting.
- Rate limits on sign-in and on emails. Task 2's plan may name a follow-up.

# Detailed plan

## First step: create the follow-up tasks

Do this step before any other build work. Plan approval approved these tasks: do not present
them for a second approval.

This chain replaces the cancelled task `q7rm`, which planned accounts on DynamoDB. Its account
design carries over. DynamoDB, passkeys and the deploy do not.

**2. Sign up, sign in, verify the email, one Member record each**

- Goal: a person signs up with an email and a password and gets a verification link by email.
  After the link, they can use the app. Each Member has their own Member record. A Member
  signs in and signs out. Nobody can use the app until the email is verified.
- In scope: the `Mailer` port, its HTTP mail API adapter, the console adapter and `FakeMailer`; the
  `account`, `sign_in` and `link_token` migrations and `DB` types; sign-up, the verification
  link, resend; sign-in, sign-out, the sign-in cookie; the access guard on
  `/api/member/summary`, `/api/media/upload-token` and the `/api/workout` upgrade (401, 403);
  the store keyed by the signed-in Member, in place of the `default` id; web pages for sign-up,
  sign-in and "check your email", the verify link page, and redirects from the app pages; a new
  subsystem "Accounts" in `docs/README.md` with feature files in `docs/specs/accounts/`; new
  terms in `CONTEXT.md` (such as Account, Sign-in, Verification link; "User" stays avoided);
  `.env.example` gets `MAIL_API_KEY` and the sender address.
- Out of scope: password reset (task 3); rate limits on sign-in; changing an email; deleting an
  account.
- Pointers: ADR 0004, `api/src/app.ts`, `api/src/database/`, `web/src/App.tsx`,
  `web/src/home/HomePage.tsx`, `docs/design/style.md`, the cancelled task `q7rm` plan
  (task 2 there).

**3. Password reset by email link**

- Goal: a Member who forgot the password gets a reset link by email and sets a new password.
- In scope: request a reset (the same answer whether or not the email has an account); the
  reset link (single use, 1 hour); setting the password ends the other sign-ins of the account;
  a reset also verifies the email; the web pages "forgot password" and "set a new password";
  the Accounts feature file for reset.
- Out of scope: a change of password while signed in.
- Pointers: ADR 0004, the `Mailer` port and the link tokens of task 2.

Commands:

1. `mael task draft .drafts/2.md "Sign up, sign in, verify the email, one Member record each" --mode plan --pre-action linear.in-progress`,
   then write task 2's content into the draft.
2. `mael task draft .drafts/3.md "Password reset by email link" --mode plan --pre-action linear.in-progress`,
   then write task 3's content into the draft.
3. `mael task promote .drafts/2.md .drafts/3.md`

## Contract changes

### `MemberStore` (`member-record-repository`)

The port that loads and saves each Member's progress record. Called by `startWorkout`,
`Workout.close` and `GET /api/member/summary`.

- **Changes:** `I1` a record saved for a Member loads back equal for that Member, in the SQLite
  store and the in-memory store.
  - Before: one record for the whole app, in a JSON file.
- **Changes:** `I2` a Member with no saved record loads an empty record.
  - Before: the app loads an empty record when the JSON file is missing.
- **Adds:** `I3` the record of one Member does not change the record of another Member. Task 2
  makes it matter.
- **Adds:** `I4` a record saved before the database closes loads back after it opens again
  (SQLite store only). Called by the API process across a restart.

### `openDatabase`

Opens the SQLite database file, brings its schema to the latest migration, and gives the stores
their Kysely handle. Called by `server.ts` at start.

- **Adds:** a database at an older schema opens at the latest schema and keeps its rows.
- **Adds:** a database that has a migration the code does not know refuses to open, and changes
  nothing.
- **Adds:** a statement in a transaction never interleaves with a statement from outside it, and
  a transaction that throws leaves no change. Called by the stores: task 2 writes an account and
  its link token together.

## Tests

### `MemberStore`

Primary seam: the law suite in `api/src/member/member-store.test.ts`, run on each store.

- Rewrite on a temp-dir database file: "MemberStore, JSON file" becomes "MemberStore, SQLite".
- Extend "MemberStore, SQLite" and the in-memory store's run of the law suite: I1 and I2 per
  Member, new I3 on both stores, new I4 on SQLite.

### `openDatabase`

Primary seam: `openDatabase`, in the new `api/src/database/database.test.ts`, on a temp-dir file.

No other rule changes. The Workout, the summary route and the Origin check keep their rules.
Their tests change only to await the store and to pass a Member id.

The database layer has no feature file, so the `openDatabase` rules have no rule id.

## Other decisions

- **Migrations with Kysely's `Migrator`**, one TypeScript file for each migration in
  `api/src/database/migrations/` (`0001-member-record.ts` now), each with `up(db)`. The
  migrations go forward only: a shipped migration never changes, and a fix is a new migration.
  The migrator runs at open, in a transaction, and keeps its own lock and history tables. It
  refuses a database whose history has a migration that the code does not have, which gives the
  "refuses to open" rule. Migrations are imported in a list, not found by a file scan, so they
  work under `tsx`, vitest and a build alike.
- **`openDatabase(path): Promise<Kysely<DB>>`** starts the worker, which makes the directory and
  sets WAL, `foreign_keys = ON` and a busy timeout. Then it migrates. `DB` is in
  `api/src/database/schema.ts`, written by hand next to the migrations. Each migration that
  changes a table also changes `DB`.
- **`MemberStore` becomes async**: `load(memberId): Promise<MemberRecord>`,
  `save(memberId, record): Promise<void>`. One store serves all Members, so task 2 changes no
  port.
- **The WebSocket route loads the Member record before the upgrade**, in the async
  `upgradeWebSocket` factory (Hono accepts a `Promise<WSEvents>`). `startWorkout` gets the
  loaded record and the Member id, and stays sync, so no `member.say` can arrive before the
  Workout exists. A load failure still sends `error` and closes the socket, after the open.
  `Workout.close` awaits a fresh load before it applies the Score, as now. `Scoring`
  carries the Member id.
- **Until task 2, `app.ts` uses one fixed Member id, `default`**, in one constant. Task 2
  replaces it with the signed-in Member.
- **The path is from `DATABASE_PATH`**; the default is `data/tally.db` at the project root.
  `/data/` is git-ignored. Each worktree has its own database.

## Files

- `.nvmrc`, `package.json` (`engines`): Node 24. `.nvmrc` becomes `24` (CI reads it), and
  `engines.node` becomes `>=24`. Check `node --version` first, and stop to ask the user when
  Node 24 is not on the path.
- `api/package.json`: `kysely`.
- `api/src/database/database.ts` (new): `openDatabase(path)`.
- `api/src/database/worker-dialect.ts` (new): the dialect and `WorkerDriver`, about 80 lines.
  It reuses Kysely's `SqliteAdapter`, `SqliteQueryCompiler` and `SqliteIntrospector`. The
  driver hands out its one connection under a mutex, as Kysely's own `SqliteDriver` does, so a
  transaction holds the connection until it commits or rolls back.
- `api/src/database/worker.ts` (new): the worker, which owns `DatabaseSync` and runs one
  statement for each message. It must load under `tsx` in dev and in vitest: start it with the
  parent's `execArgv`, or a `.ts` URL that tsx resolves. Check both early.
- `api/src/database/schema.ts`, `api/src/database/migrations/0001-member-record.ts` (new), and
  the migration list. A record that does not parse throws, as the JSON store does now.
- `api/src/database/database.test.ts` (new): the three `openDatabase` rules, on a temp-dir file.
- `api/src/member/member-store.ts`: the async port with the Member id, and
  `SqliteMemberStore`. Delete `JsonFileMemberStore`. `api/test/in-memory-member-store.ts`:
  async, a `Map` of records by Member id.
- `api/src/member/member-store.test.ts`: the laws I1–I3 on both stores, I4 on SQLite.
- `api/src/workout/workout.ts`, `api/src/app.ts`, `api/src/server.ts`, and their
  tests and steps: await the store, pass the Member id, open the database at start, and
  destroy it on `SIGTERM` and `SIGINT`.
- `docs/specs/member/member-record-repository.feature`: the SQLite database in place of the
  JSON file; I1 and I2 per Member; new I3 and I4.
- `docs/adr/0004-sqlite-kysely-and-member-accounts.md` (new): the data architecture, and the
  account design that tasks 2 and 3 share: the tables, the sign-in cookie, the scrypt password
  hash, the `Mailer` port on an HTTP mail API, the link tokens, and the access guard.
- `docs/README.md`, `docs/architecture.md`, `.env.example`, `.gitignore`, `knip.json`: the
  Database subsystem, `DATABASE_PATH`, `/data/`, and the worker entry.

## Code to reuse

`memberRecordSchema` and `emptyRecord` (`api/src/member/member-record.ts`), the law suite in
`member-store.test.ts`, and Kysely's SQLite adapter, compiler and introspector.

## Verification

- `pnpm check`, on Node 24. CI runs on Node 24 (`setup-node` reads `.nvmrc`).
- Ephemeral check: start `api` and `web`, hold a short Workout, restart the API, and see
  that the Member home shows the same progress summary. `data/tally.db` exists.
