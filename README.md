# Product Studio: Insurance product configurator (POC)

Product Studio lets a product team configure an insurance product without writing code:

- the **modules** of a product, such as *Policy · New business* or *Claims · First notice of loss*; each module is its own customer journey,
- the **screens** a customer fills in for each module,
- the **fields** on each screen (text, dropdown, radio button and others), how many sit on a row, and how they are validated,
- **business rules** (IF … THEN …) that validate answers, route the journey, decline cases and change the price,
- the **rating** formula that produces the premium.

It then runs that configuration as a live customer journey.
Each product is stored as one JSON document in PostgreSQL.

> Status: proof of concept. See [Scope](#scope-of-this-poc) for what is in and out.

---

## Quick start

Requirements: **Python 3.10+** and **PostgreSQL 13+** running locally. No Node or npm is needed.

```bash
python3 -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python3 server.py
```

Open **http://127.0.0.1:8000** for the Product Studio (where products are built) and
**http://127.0.0.1:8000/store** for the customer storefront (where customers compare plans and buy).

On first start the server creates the database `policy_poc` with the `products`, `applications` (policies bought), `quotes` and `requests` (claims and service requests) tables.
The app then seeds a sample product, *Core Motor Protection*.

### Environment files

Settings come from env files that stay on each machine and are **never committed** (`.gitignore` blocks `.env` and `.env.*`).
Only the template `.env.example` is in the repository.

```bash
cp .env.example .env.dev           # local development (loaded by default)
cp .env.example .env.production    # on the production server
APP_ENV=production python3 server.py
```

The server loads `.env` (if present), then `.env.<APP_ENV>`. Variables already set in the shell always win.

### Branches

| Branch       | Use                                               |
|--------------|---------------------------------------------------|
| `dev`        | Day-to-day work; open pull requests here          |
| `main`       | Tested code, merged from `dev`                    |
| `production` | What is deployed; merged from `main` on release   |

| Environment variable | Default            | Purpose                                   |
|----------------------|--------------------|-------------------------------------------|
| `HOST`               | `127.0.0.1`        | Interface to listen on                    |
| `PORT`               | `8000`             | HTTP port                                 |
| `DATABASE_URL`       | `dbname=policy_poc`| Any libpq connection string, e.g. `postgresql://user:pass@host:5432/policy_poc` |
| `APP_ENV`            | `dev`              | Which env file to load: `.env.<APP_ENV>`  |

The PostgreSQL user needs permission to create the database. If it doesn't have that, create the database yourself and set `DATABASE_URL`.

**Without a server:** open `index.html` directly in a browser.
Everything still works except multiple products: changes are kept in the browser's local storage, and the engine runs in the page.
This mode is useful for a quick look, but not for shared testing.

For a step-by-step walkthrough of the screens, see **[docs/USER_GUIDE.md](docs/USER_GUIDE.md)**.
To build a complete product from scratch (a health insurance example with every value to type), follow **[docs/BUILD_A_PRODUCT.md](docs/BUILD_A_PRODUCT.md)**.
To understand how every part works and prepare a demo, read **[docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md)**.

---

## Project structure

```
index.html        Page layout: sidebar, one <section> per module, the customer-preview modal
app.js            Front end: renders every module from the product JSON and handles input
engine.js         Rule / flow / rating engine for the browser (pure functions, no DOM)
rule_engine.py    Python port of engine.js used by the API (must give identical results)
server.py         HTTP server: static files, product CRUD in PostgreSQL, engine APIs
styles.css        Base design system (colours, shell, panels, buttons)
workspace.css     Overview, product catalogue, mapping, documents, client views
builder.css       Screen Wizard canvas, inspector, rule editor, rating editor, plans page, dialogs
store.html        Customer storefront page (/store)
store.js          Storefront: home, dynamic journey, plan comparison, add-ons, checkout
store.css         Storefront styles (brand colours are CSS variables at the top)
requirements.txt  Python dependency (psycopg)
docs/USER_GUIDE.md  How to use the application and run the demo
docs/HOW_IT_WORKS.md  What each part does, what happens on Next, pricing, demo script
docs/BUILD_A_PRODUCT.md  Build the Health Shield product step by step
docs/examples/health-shield.json  The finished Health Shield product (Load from JSON)
```

There is no build step and no framework. Edit a file and refresh the browser.

---

## How it works

```
 Browser (index.html + app.js + engine.js)
   │  edits product JSON ──── PUT /api/products/<id> ────►  server.py ──► PostgreSQL (products.configuration JSONB)
   │
   │  Customer preview, on every "Next":
   │    1. field validation (in the browser)
   │    2. screen API call, if configured (e.g. GET /api/mock/vehicle?registration={{registration}})
   │    3. POST /api/flow/next  ──► rule_engine.flow_next()  → errors / block / next Screen ID
   │  At the end:
   │    POST /api/rating/quote ──► rule_engine.calculate_premium()
```

The engine endpoints are **stateless**: the request carries the rules and rating.
Other channels, such as a WhatsApp bot or an agent portal, can call the same endpoints with the same product JSON and get the same decisions.

### Product JSON (abridged)

```jsonc
{
  "productName": "Core Motor Protection",
  "references": [{ "id": "location", "name": "Registration location", "values": ["Metro", "Urban", "Rural"] }],
  "modules": [{ "id": "MOD-01", "name": "Policy · New business", "outcome": "quote" },
              { "id": "MOD-02", "name": "Claims · First notice of loss", "outcome": "confirmation" }],
  "screens": [{
    "id": "SCR-01", "moduleId": "MOD-01", "name": "Vehicle details", "kind": "form", "columns": 2,
    "visibleWhen": { "logic": "all", "conditions": [] },
    "api": { "enabled": true, "method": "GET",
             "url": "/api/mock/vehicle?registration={{registration}}",
             "mapping": [{ "from": "make", "to": "vehicleMake" }] },
    "fields": [{ "id": "postcode", "label": "Postcode", "type": "Text", "required": true,
                 "pattern": "^\\d{4}$", "patternMessage": "Enter a 4-digit postcode.", "width": 1 }]
  }],
  "rules": [{
    "id": "R-05", "name": "Old vehicle in postcode 2148", "enabled": true,
    "scope": "any", "logic": "all",
    "conditions": [{ "field": "vehicleAge", "operator": "greaterEqual", "value": 20 },
                   { "field": "postcode",   "operator": "equals",       "value": "2148" }],
    "action": "setRate", "actionValue": 0.2, "dependency": ""
  }],
  "rating": { "valueField": "insuredValue", "baseRate": 1.8, "minimumPremium": 150,
              "fees": [{ "label": "Comprehensive cover", "field": "coverType", "operator": "equals",
                         "value": "Comprehensive", "amount": 110 }] },
  "screenMappings": [{ "journey": "Retail motor quote", "channel": "Web quote", "screenIds": ["SCR-01", "SCR-02", "SCR-03"] }],
  "access": { "screens": true, "rules": true, "rating": false }
}
```

### Rule engine semantics

- Rules run **top to bottom**. Order matters.
- **Conditions**: `equals`, `notEquals`, `greater`, `greaterEqual`, `less`, `lessEqual`, `contains`, `in` (comma list), `isEmpty`, `isNotEmpty`.
  Text comparison ignores case. Combine conditions with `all` (AND) or `any` (OR).
- **Scope**: `any` runs on every *Next*. A Screen ID such as `SCR-02` runs only when that screen is submitted.
  The final quote runs every rule regardless of scope.
- **Dependency**: a rule with `dependency: "R-03"` runs only if R-03 matched earlier in the same run.
  This is how rules are chained. The parent must be listed above the child.
- **Actions**:

  | Action     | Effect |
  |------------|--------|
  | `multiply` | Premium factor × `actionValue` (factors multiply together) |
  | `setRate`  | Replaces the base rate % with `actionValue` |
  | `setValue` | Sets answer `target` = `actionValue` (later rules see the new value) |
  | `validate` | Shows `actionValue` as an error on field `target`; the customer cannot continue |
  | `set`      | Sets the risk status (e.g. `manual_review`) |
  | `route`    | Next screen = `actionValue` (a Screen ID) |
  | `block`    | Stops the journey with the message `actionValue` |

- **Next screen priority:** rule `route`, then `nextScreenId` in the screen API's response, then the screen's "Next step" setting, then the next visible screen in order.
- **Premium:** `max(sumInsured × rate% × factors + matching fees, minimumPremium)`.

### Keeping the two engines in step

`engine.js` (browser) and `rule_engine.py` (server) implement the same logic, so the builder's "Try the rules" panel and offline mode agree with the API.
**If you change one, change the other.** `python3 rule_engine.py --selftest` runs a basic check of the Python side.

---

## API reference

All bodies are JSON.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /api/health` | – | `{status, database}` |
| `GET /api/products` | – | `[{id, name, created_at, updated_at}]` |
| `POST /api/products` | `{name, configuration}` | product record (201) |
| `GET /api/products/<id>` | – | product record with `configuration` |
| `PUT /api/products/<id>` | `{name, configuration}` | updated record |
| `DELETE /api/products/<id>` | – | `{deleted}` (409 if it is the last product) |
| `POST /api/flow/next` | `{screenId, values, rules, screens:[{id, visibleWhen}], apiNextScreenId?, configuredNextScreenId?}` | `{nextScreenId, evaluation}` |
| `POST /api/rules/evaluate` | `{rules, values, screenId?, final?}` | `{matched, trace, factors, rate, riskStatus, blocked, blockMessage, route, setValues, errors, values}` |
| `POST /api/rating/quote` | `{rules, values, rating}` | `{evaluation, quote:{insured, ratePercent, base, factors, fees, premium}}` |
| `GET /api/mock/vehicle?registration=ABC123` | – | `{make, model, bodyType, year}`: demo data only |
| `GET /api/mock/postcode?postcode=2148` | – | `{suburb, state, riskZone}`: demo data only |
| `GET /api/mock/pincode?pincode=400001` | – | `{city, state, cityTier}`: demo Indian pincodes only |
| `GET /api/storefront/products` | – | Active products as storefront cards (category, tagline, plan count, journeys) |
| `GET /api/storefront/products/<id>` | – | One active product's configuration; 404 when switched off |
| `POST /api/storefront/quote` | `{productId, values, addons}` | Every plan priced: `{plans[], bestMatchId, lowestId, evaluation}` |
| `POST /api/applications` | `{productId, planId, values, addons}` | Buys a plan. The server re-runs every rule, checks required answers and eligibility, and prices it again; 422 with a message if anything fails |
| `GET /api/applications?productId=` | – | The latest 50 applications |
| `POST /api/requests` | `{productId, moduleId, values}` | Submits a claim or service request (a journey that ends with a confirmation). Re-checked with that journey's rules; returns `CLM-…`/`REQ-…` and the risk status |
| `POST /api/requests/<id>/status` | `{status}` | Staff: Received, In review, Approved, Rejected or Closed |
| `POST /api/account/code` | `{contact}` | Customer sign-in: a one-time code for a mobile number or email. **Demo:** the code is returned in the response instead of being sent by SMS/email |
| `GET /api/account?contact=&code=` | – | The customer's policies, saved quotes and claims (401 without a valid code) |
| `GET /api/quotes/<id>` | – | A saved quote's answers and add-ons, to resume it |
| `GET /api/dashboard?productId=` | – | Staff dashboard: totals, last 14 days, sales by plan, per product, recent activity, claims queue |

Example:

```bash
curl -s -X POST http://127.0.0.1:8000/api/rules/evaluate -H 'Content-Type: application/json' -d '{
  "values": {"vehicleAge": 22, "postcode": "2148"},
  "rules": [{"id":"R-05","name":"2148","enabled":true,"logic":"all","action":"setRate","actionValue":0.2,
             "conditions":[{"field":"vehicleAge","operator":"greaterEqual","value":20},
                           {"field":"postcode","operator":"equals","value":"2148"}]}]
}'
```

---

## Extending

| You want to… | Where |
|---|---|
| Add a field type | `FIELD_TYPES` in `app.js`, then `renderRuntimeField()` (customer form) and `previewControl()` (builder card) |
| Add a rule operator | `OPERATORS` + `compare()` in `engine.js` **and** `compare()` in `rule_engine.py` |
| Add a rule action | `ACTIONS` + `evaluateRules()` in `engine.js` **and** `evaluate_rules()` in `rule_engine.py`; describe it in `ruleAction()` in `app.js` |
| Call a real back-office service | In the Screen Wizard choose *Screen settings → On Next · API* and enter its URL. Cross-origin services need CORS, or a proxy route added to `server.py` |
| Plug in the existing WhatsApp rating module | Replace the body of the `/api/rating/quote` handler (`ProductHandler._quote` in `server.py`) |
| Change branding | Names and initials in `index.html` (sidebar, preview modal); colours in the `:root` variables at the top of `styles.css` |

---

## Scope of this POC

| Component | State |
|---|---|
| Screen Wizard | **Done**: modules per product (each ends with a quote or a confirmation), dynamic screens, 9 field types, 1–4 fields per row, validation, show/hide conditions, API on Next with response mapping |
| Rule Engine | **Done**: AND/OR conditions, scope, chaining, 7 action types, test panel, API |
| Rating Engine | **Done**: base rate, rule factors and rate overrides, conditional fees, minimum premium, API |
| Auxiliary masters | **Basic**: reference lists linked to dropdowns and radio buttons |
| Screen ID mapping | **Basic**: channel → ordered Screen IDs (recorded; the preview uses screen order) |
| Document Creator | **Wireframe**: template list only; no document generation yet |
| Client access | **Demo**: the account menu (top right) switches to the client editor's view; no login or real invitations |

### Not production-ready

- **No authentication or authorisation.** Anyone who can reach the server can read and change every product.
  Keep it on `127.0.0.1` or behind a VPN until login is added.
- Mock lookup APIs return invented data.
- Saving replaces the whole product document. If two people edit the same product, the last save wins.
- The screen API is called from the browser, so the customer can see its URL. Put real credentials behind a server-side proxy, never in the URL.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Badge shows **Browser only** | The API is not reachable. Start `python3 server.py` and open the app from `http://127.0.0.1:8000`, not the file |
| `connection refused` / `role does not exist` on start | PostgreSQL is not running, or `DATABASE_URL` points at the wrong user or host |
| `permission denied to create database` | Create it manually (`createdb policy_poc`) or set `DATABASE_URL` to an existing database |
| Lookup on *Next* fails with a network error | The screen's API URL is wrong or blocks cross-origin requests; use *Test API* in the Screen Wizard |
| A dependent rule never matches | Its parent rule must be **above** it in the Rule Engine list |
