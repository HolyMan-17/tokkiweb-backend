# CONTEXT.md — Project Context for Agents & Contributors

Read this before changing code. It captures the non-obvious decisions and patterns that aren't visible from any single file.

**Repo boundaries:** You may only check or add context from another repo (e.g. `tokkiweb-frontend`) if the user asks you to; otherwise focus exclusively on the present directory.

**Related docs:** [`README.md`](README.md) (setup) · [`API_CONTRACT.md`](API_CONTRACT.md) (endpoint contracts) · [`PROJECT_SUMMARY_AND_PLAN.md`](PROJECT_SUMMARY_AND_PLAN.md) (architecture & schema) · [`ROADMAP.md`](ROADMAP.md) (backlog) · [`PRODUCTION_DEPLOYMENT_ROADMAP.md`](PRODUCTION_DEPLOYMENT_ROADMAP.md) (production setup & security)

---

## What this is

Backend API for the **Tokki Shop** storefront: a product catalog with guest checkout, stock management, product images, and an order-approval workflow for shop owners. The React frontend lives in a separate repo. Admin auth is Clerk and **fully wired** (`requireAdmin` guards everything except catalog GETs and guest checkout).

## Environment

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (required — server refuses to start without a reachable DB) |
| `PORT` | HTTP port (default 3000) |
| `CLERK_SECRET_KEY` | Clerk secret key (`sk_test_...`) — required for `clerkMiddleware()`; admin endpoints reject everything without it |
| `CLERK_PUBLISHABLE_KEY` | Clerk publishable key (`pk_test_...`) — also required by `clerkMiddleware()` server-side (SDK builds auth context from it); safe to expose, same value the frontend holds |
| `FRONTEND_ORIGINS` | Comma-separated CORS allowlist (default `http://localhost:5173`) |
| `UPLOAD_DIR` | Root folder for stored product images (default `./uploads`; served at `/images`, gitignored) |
| `PUBLIC_BASE_URL` | Base URL used to compose absolute product image URLs (`product_image_urls` / legacy alias `product_image_url`) (e.g. `http://localhost:3000`); empty → relative URLs. Local dev **must** set it to `http://localhost:3000` (Vite doesn't proxy `/images`, so relative URLs 404 in the dev SPA); prod uses `https://api.tokkishopve.com`. A wrong value here doesn't break uploads — files save fine, but every image 404s in the browser |

Setup: `pnpm install` → create `.env` → `psql "$DATABASE_URL" -f src/schema/tokki_schema.sql` → `pnpm dev`. Existing deployments upgrading an already-initialized database must also apply the dated migrations in `src/schema/migrations/` (each file carries its own pre/post-deploy runbook — see `2026-11-13-product-gallery.sql`).

Commands: `pnpm dev` (watch), `pnpm test` (Jest, ESM via `--experimental-vm-modules`), `pnpm start`.

Business context: The Venezuelan national ID (`cedula`) is the primary customer identifier across the store. Phone numbers are stored in E.164 format and tracked per client in `clients_p_number` (with an order-level `contact_phone` snapshot in `orders`) so the shop owner can reliably follow up via WhatsApp.

---

## Conventions you must follow

### Response envelope
Every JSON response: `{ success: boolean, data?, message?, row?/updated_row? }`. Success is `2xx`; validation failures `400`; missing/archived resources `404`; unexpected DB errors go to `next(err)` and are finalized by the global error handler in `src/app.js` (maps PG codes `22P02`→400, `23505`→409, `23503`→400; everything else 500). Controllers still own their `ROLLBACK` before calling `next(err)` — the handler never touches transactions.

### Database access (`src/config/db.js`)
- Single statements / reads: `db.query(text, params)` (pool).
- Multi-statement transactions: `const client = await db.getClient()` then explicit `BEGIN` / `COMMIT` / `ROLLBACK`, and **always** `client.release()` in a `finally` block. `getClient()` monkey-patches query tracking with a 5s leak alarm — keep using it rather than importing `pg` directly.
- **Never interpolate into SQL text** — not even constants or "trusted" values. Query strings must be fully literal; if behavior branches, write separate complete queries per branch (see `getAllProducts`'s `?category=` handling). All user-supplied values go through `$n` params. Rationale: any `${}` inside a query normalizes interpolation as a pattern and invites injection bugs on the next edit.

### Stock integrity rules
- Any read-modify-write on `products.qty_available` inside checkout/cancel uses `SELECT ... FOR UPDATE` to prevent overselling. Never remove these locks.
- `in_stock` is always derived: `(qty_available > 0)`. Recalculate it in every UPDATE that touches quantity.
- Cancel restores exactly the snapshotted `order_items.product_qty`, guarded by status checks so stock can't be restored twice.

### Order lifecycle
`pending` → (`approved` | `canceled`) only. Both terminal states reject further transitions. Orders are never deleted. Line items snapshot `product_name`/`product_price` at purchase time — historical data comes from `order_items`, never re-joined from live products.

### Soft delete for products
Archive sets `is_archived = true, qty_available = 0, in_stock = false`. All public product queries filter `is_archived = false`.

### Categories
`products.category` stores the **display name** exactly as the frontend renders it (`'Maquillaje'`, `'Skincare'`, … — the allowed set lives in the frontend's `src/constants/index.ts` `CATEGORIES`). The storefront filters with strict equality (`p.category === category.name`), so never store slugs or re-cased variants. `GET /api/products?category=` is an exact match. DB default `'Otros'` covers pre-category rows.

### Phones
Always pass user-supplied phones through `normalizeAndValidatePhone(country_code, tlf_num)` (`src/utils/validate.js`) → returns canonical E.164 or `null`. Accepts local (`0414...`) + country code, or full international. Client phone records are stored in `tokki_shop.clients_p_number` (`phone_id`, `client_id`, `tlf_num`, `is_primary`, `last_used_at`, `created_at`) with a composite unique constraint `(client_id, tlf_num)`. Order-level phone numbers are snapshotted in `orders.contact_phone`.

### Cedula
Primary client identifier (`clients.cedula VARCHAR(12) UNIQUE NOT NULL`). Always pass user-supplied values through `normalizeAndValidateCedula(raw)` → canonical `"V-12345678"`. Required for all checkouts. Missing cédula returns `400` `"All client info fields are required."`; malformed values return `400` `"Invalid cedula format."`. Clients are keyed primarily on `cedula` during checkout lookup/creation.

### Auth & IDOR Security Rule
- `clerkMiddleware()` runs in `src/app.js`; protected routes chain `requireAdmin` or `requireTech` (`src/middleware/auth.js`, built via `createRequireRole`).
- `requireAdmin`: no session → `401`; Clerk user's `publicMetadata.role` must be `'owner'` or `'tech'` (same values the frontend sets in Clerk Dashboard) → else `403`; on success stashes `req.adminUser = { clerk_user_id, email, user_type }`.
- `requireTech`: no session → `401`; requires `publicMetadata.role === 'tech'` exclusively (`'owner'` and all other roles get `403`). Used to protect `PATCH /api/settings`.
- Role → DB mapping: `owner`→`shop_owner`, `tech`→`tech_admin`. Admin users are lazily upserted into `tokki_shop.users` when they cancel/approve orders, and that id lands in `orders.processed_by`.
- **Do NOT use `requireAuth()`** from `@clerk/express` v2 — it's deprecated and redirects browsers instead of returning JSON 401.
- **IDOR Protection Rule:** `GET /api/orders/:order_id` is STRICTLY admin-only (`requireAdmin`) to prevent enumeration/scraping of customer PII. Public guest receipt access MUST use the cryptographically unguessable capability URL: `GET /api/orders/receipt/:order_token` (UUIDv4).
- Public endpoints: product GETs + `GET /api/settings` + `POST /api/orders` (guest checkout) + `GET /api/orders/receipt/:order_token` (secure order receipt). Everything else requires an admin session token.

### Delivery & Payment Projections
`orders.delivery_type` and `orders.payment_method` must always be projected and returned across all order queries (`getSingleOrder`, `getOrderReceipt`, `getAllOrders`, `getClientHistory`) so both storefront receipts and admin backoffice modals display fulfillment and payment methods without extra requests.

### Delivery types
`orders.delivery_type` is enforced at both layers: the controller rejects anything outside `['envio_nacional', 'delivery', 'retiro_tienda']` with 400, and a DB CHECK constraint (`orders_delivery_type_check`, added `NOT VALID` so legacy rows survive) backstops it. The API stores/returns **slugs only**; accented display labels ("Envío Nacional", "Delivery", "Retiro en Tienda") are a frontend concern (`DELIVERY_TYPES` in `src/constants/index.ts`). Keep the two lists in sync manually — same discipline as categories.

### Images
Product images live on disk under `UPLOAD_DIR` as WebP files with content-immutable UUID keys shaped `products/<uuid>.webp` (sharp-normalized ≤1600px, q82). The DB stores **keys only** in `tokki_shop.product_images` (`image_key` + `sort_order` 0–4; max 5 per product, `UNIQUE (product_id, sort_order)` makes sort_order 0 the cover/portada) — never store absolute URLs; responses compose `product_image_urls` (ordered array, index 0 = cover) plus the legacy alias `product_image_url = product_image_urls[0] ?? null` at response time via `attachImageUrls`. Uploads go through `uploadImage` (`src/middleware/upload.js`): memory storage, 5 MB cap, declared-mime allowlist **plus magic-byte sniff** (headers are spoofable), and every `400` rejection is logged server-side (`[upload] rejected: {reason, ...}` — `createUploadImage(logger)` factory, injectable for tests). Gallery mutations live in `src/routes/products.js` + `src/controllers/c_products.js`: `POST /:product_id/images` appends one image (`409` at 5 — pre-checked and re-enforced by the DB CHECK + unique constraint against concurrent races), `DELETE /:product_id/images?url=` removes by URL and reindexes so no sort gaps remain, and `PUT /:product_id/images/order` reorders from a `{ urls }` body (must match the current set exactly; first URL = cover). The legacy single-image endpoints (`POST`/`DELETE /:product_id/image` — replace/clear the cover) are kept for already-deployed frontends. File lifecycle discipline: save file → transactional DB write → cleanup on failure; a removed/replaced/archived image's file is deleted only after its commit succeeds (best-effort unlink, log-and-continue). Removing the cover is idempotent — empty gallery → success no-op. Archiving a product deletes its gallery rows and all stored files post-commit. Static serving: `/images` mounts `UPLOAD_DIR` in `src/app.js` with 7-day immutable cache — safe because keys are content-immutable UUIDs.

### Versioning
The backend went live in production on **2026-11-13** at `0.10.0` (that release shipped the multi-image product gallery); `0.11.0` adds `GET /api/analytics/top-products`. Versions stay in `0.x.y` (features/behavior changes bump `x`, fixes/docs bump `y`); a version-policy decision (e.g. moving to `1.x`) is pending owner approval. The version appears in `API_CONTRACT.md` and `package.json`; keep the two in sync on every bump.

### Code style
ES Modules everywhere (`import`/`export`). Controllers hold SQL inline as template literals with `$1` params — no ORM, no query builder by design (Level 2 architecture). No comments-heavy style; match existing naming (`c_orders.js`, `c_products.js`). No linter is configured yet.

### Testing — TDD is mandatory
All development follows a **test-driven approach**: for every change, write the failing test first, run it to see it fail, then implement just enough to make it pass (red → green → refactor). No production code ships without a test that exercises it — including bug fixes (the test reproduces the bug first).
Unit tests live in `tests/*.test.js` (Jest, ESM via `--experimental-vm-modules`). Run them with `pnpm test`. Pure helpers like `validate.js`, `clientSync.js`, `orderReceipt.js` are trivially testable; controllers use dependency injection or mock dbExecutors where appropriate.

---

## Gotchas & known quirks

1. **Docs drift fast** — this repo's docs were written alongside features; if code and contract disagree, check git history and fix the doc in the same PR.
2. **Nginx `client_max_body_size` is load-bearing for uploads** — the production SPA calls the API same-origin (`www.tokkishopve.com/api/...`, `VITE_API_URL` unset at build → `/api` fallback), and that request is proxied by the *frontend's* server block (`tokkishop-frontend.conf` → `127.0.0.1:3000`), not the `api.tokkishopve.com` block. Without `client_max_body_size 6M;` there, nginx's 1 MB default 413s any upload >1 MB before Node sees it (surfaced client-side as a generic network error). Diagnosed Nov 2026 via "product saved without picture" reports; the backend's own 5 MB cap must stay ≤ every proxy cap on the path.
3. Field types are validated up front by `src/utils/productValidation.js` — invalid `product_price`/`qty_available` reject with 400 instead of reaching SQL or being silently ignored.
4. Express-generator leftovers were removed from `package.json` (Aug 2026); `pnpm-workspace.yaml` no longer needs argon2/bcrypt build approvals.
5. `server.js` runs a startup DB ping before listening — if tests ever import it, they'll need a live DB. Import `src/app.js` for supertest instead. `server.requestTimeout` is raised to 10 min so slow mobile uploads aren't killed mid-body by Node's 300 s default.
6. `.gitignore` excludes `.agents/` and `plans/` — scratch/planning artifacts go there; tracked docs stay at root.
7. Schema changes: edit `src/schema/tokki_schema.sql` (it's `CREATE ... IF NOT EXISTS`, idempotent migrations at bottom). Keep `PROJECT_SUMMARY_AND_PLAN.md` §3 in sync when tables change.
8. `orders.processed_by` is populated on cancel/approve via lazy upsert of the acting admin (`src/middleware/auth.js`). Older orders keep NULL.
9. Server watch mode: always run `pnpm dev` (`node --watch server.js`) during active development so in-memory code automatically reflects edits.

---

## Where things live (map)

```
server.js                  entrypoint: dotenv, DB ping, listen
src/app.js                 express app: cors, json parsing, clerkMiddleware, /api router, 404 + global error handler
src/config/db.js           pool adapter: query() / getClient()
src/middleware/auth.js     createRequireRole, requireAdmin, requireTech + users-table upsert helper
src/middleware/upload.js   product-image upload gate: multer memory + mime/magic-byte validation
src/routes/index.js        mounts /products, /orders, /analytics, /settings
src/routes/products.js     product routes (CRUD + gallery images: add / remove-by-URL / reorder + legacy cover endpoints)
src/routes/orders.js       order routes (incl. /receipt/:order_token, /client/:id, /:id/cancel, /:id/approve)
src/routes/analytics.js    admin analytics routes (/top-products)
src/routes/settings.js     site settings routes (GET public, PATCH tech-only)
src/controllers/c_products.js   catalog CRUD + soft delete + image gallery orchestration (addProductImage / removeProductImageByUrl / replaceCoverImage / clearCoverImage / reorderProductImages)
src/controllers/c_orders.js     checkout single transaction (cedula lookup/upsert, clients_p_number sync, stock lock, order header & items), receipt & listing queries, lifecycle transitions
src/controllers/c_analytics.js  top-products sales aggregation controller (createAnalyticsController)
src/controllers/c_settings.js   site settings controller (createSettingsController)
src/utils/validate.js      phone (E.164) + cedula normalization
src/utils/clientSync.js    syncClientAndPhone helper (pure DI testable client & phone upsert)
src/utils/orderReceipt.js  fetchOrderReceipt helper (pure DI testable public receipt resolver)
src/utils/topProducts.js   parseTopProductsQuery + fetchTopProducts (4 strictly literal SQL queries for approved-order sales aggregation)
src/utils/siteSettings.js  site_settings validation, normalization, and transactional upsert helpers
src/utils/productValidation.js  strict field-type validators (products create/patch, order items)
src/utils/params.js        parseIdParam (integer IDs) + parseUuidParam (UUIDv4 tokens)
src/utils/storage.js       image storage: saveProductImage / deleteProductImage / cleanupProductImages / attachImageUrls / toPublicImageUrl / toImageKey (URL→image_key resolution used by remove-by-URL & reorder) / resolveUploadDir
src/schema/tokki_schema.sql authoritative DDL (schema tokki_shop: clients, clients_p_number, users, orders, products, product_images, order_items)
src/schema/migrations/      dated SQL migrations, each with its own runbook (2026-11-13-product-gallery.sql: STEP 1/1b pre-deploy, STEP 2 post-deploy)
tests/                     unit tests: validate, product-validation, storage, upload, product-image, image-cleanup, params, client-sync, orders, order-receipt, top-products, health, rate-limit (168 tests across 13 suites)
```
