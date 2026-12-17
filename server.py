"""Product Studio API server.

Serves the static front end and a small JSON API:

    GET    /api/health                 liveness check
    GET    /api/products               list products (id, name, timestamps)
    POST   /api/products               create   {name, configuration}
    GET    /api/products/<id>          read one product with its configuration
    PUT    /api/products/<id>          replace  {name, configuration}
    DELETE /api/products/<id>          delete (the last product cannot be deleted)

    POST   /api/flow/next              run rules for a screen and return the next Screen ID
    POST   /api/rules/evaluate         run rules and return the full trace
    POST   /api/rating/quote           run all rules and calculate the premium
    GET    /api/mock/vehicle           demo back-office lookup (?registration=)
    GET    /api/mock/postcode          demo back-office lookup (?postcode=)
    GET    /api/mock/pincode           demo Indian pincode lookup (?pincode=) -> city, state, cityTier

Customer storefront (store.html):
    GET    /api/storefront/products        active products with their storefront card details
    GET    /api/storefront/products/<id>   one active product's configuration (404 when switched off)
    POST   /api/storefront/quote           price every plan {productId, values, addons}
    POST   /api/applications               buy a plan {productId, planId, values, addons}; re-checked here
    GET    /api/applications?productId=    latest applications (for the studio)
    POST   /api/requests                   submit a claim or service request {productId, moduleId, values}; re-checked here
    POST   /api/requests/<id>/status       staff: move a claim/request on {status}
    POST   /api/account/code               customer: get a one-time code for a mobile number or email (demo: code is returned)
    GET    /api/account?contact=&code=     customer: their policies, saved quotes and claims
    GET    /api/quotes/<id>                a saved quote, to resume it
    GET    /api/dashboard?productId=       staff dashboard: quotes, policies, premium, conversion, claims queue

Auxiliary masters (shared by all products; see masters.py):
    GET    /api/masters                    every master with its values (code + description), tags and usage
    POST   /api/masters                    create {code, name, description, productIds[], parentId, items[{code, description, parent}]}
    PUT    /api/masters/<id>               replace
    DELETE /api/masters/<id>               delete (refused while a field uses it)
    GET    /api/masters/export             every master as a spreadsheet (one row per value); ?template=1 for an example
    POST   /api/masters/import?name=&mode=merge|replace&dryRun=1   bulk upload (.xlsx/.csv body); all or nothing

Rule & Rating Engine (shared, versioned; see rr.py):
    GET    /api/rr/sets                    rule / rating sets, one row per version
    GET    /api/rr/sets/<id>/<version>     one version with inputs, formulas and outputs
    POST   /api/rr/sets                    create (version 1)
    PUT    /api/rr/sets/<id>/<version>     save; {"newVersion": true} saves as the next version
    POST   /api/rr/sets/<id>/<version>/copy {newId}
    DELETE /api/rr/sets/<id>/<version>
    POST   /api/rr/validate                check a set without saving -> errors / warnings
    POST   /api/rr/test                    run a set on sample answers -> outputs + trace
    GET    /api/rr/tables                  decision tables (no rows); /api/rr/tables/<id>/<version> with rows
    POST   /api/rr/tables, PUT /api/rr/tables/<id>/<version>, DELETE /api/rr/tables/<id>/<version>
    GET    /api/rr/parameters              input parameters (field keys of every product + system values)
    GET    /api/rr/export/sets?keys=ID:1,ID:2   and /api/rr/export/tables?keys=...   spreadsheet download
    POST   /api/rr/import?name=file.xlsx   import rule sets / decision tables (body = the file)
    POST   /api/rr/example                 add the example decision tables + rating set (never overwrites)

The engine endpoints are stateless: the caller sends the rules/rating with the request,
so they can be reused by other channels (e.g. the WhatsApp bot) without this database.

Configuration (environment variables, or a local env file — see .env.example):
    APP_ENV        dev | production (default dev); loads .env, then .env.<APP_ENV>
    HOST           default 127.0.0.1
    PORT           default 8000
    DATABASE_URL   default "dbname=policy_poc" (any libpq connection string)
Variables already set in the shell win over the env files. Env files are never committed.

Run:  pip install -r requirements.txt && python3 server.py
"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

import masters
import rr
import rule_engine
import sheets


ROOT = Path(__file__).resolve().parent


def load_env_files() -> None:
    """Read KEY=VALUE lines from .env and .env.<APP_ENV> (later file wins).
    Variables already set in the environment are never overwritten."""
    preset = set(os.environ)
    app_env = os.environ.get("APP_ENV", "").strip()
    base = ROOT / ".env"
    if not app_env and base.is_file():
        for line in base.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("APP_ENV="):
                app_env = line.split("=", 1)[1].strip().strip("'\"")
    app_env = app_env or "dev"
    os.environ.setdefault("APP_ENV", app_env)
    for path in (base, ROOT / f".env.{app_env}"):
        if not path.is_file():
            continue
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.removeprefix("export ").split("=", 1)
            key, value = key.strip(), value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            if key and key not in preset:
                os.environ[key] = value


load_env_files()
APP_ENV = os.environ["APP_ENV"]
HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "8000"))
DATABASE_URL = os.getenv("DATABASE_URL", "dbname=policy_poc")
MAX_BODY_SIZE = 4 * 1024 * 1024
MAX_UPLOAD_SIZE = 16 * 1024 * 1024
STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/styles.css": "styles.css",
    "/workspace.css": "workspace.css",
    "/app.js": "app.js",
    "/engine.js": "engine.js",
    "/builder.css": "builder.css",
    "/store": "store.html",
    "/store.html": "store.html",
    "/store.js": "store.js",
    "/store.css": "store.css",
    "/rr.js": "rr.js",
    "/rr.css": "rr.css",
}
REFERENCE_IMAGES = {
    "screen-wizard-reference.png",
    "screen-id-mapping-reference.png",
    "field-types-reference.png",
}
PRODUCT_ID_PATTERN = re.compile(r"^PRD-[A-F0-9]{8}$")


def ensure_database() -> None:
    settings = conninfo_to_dict(DATABASE_URL)
    database_name = settings.get("dbname") or "policy_poc"
    admin_settings = {**settings, "dbname": "postgres"}
    admin_connection = make_conninfo(**admin_settings)

    with psycopg.connect(admin_connection, autocommit=True) as connection:
        exists = connection.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (database_name,)
        ).fetchone()
        if exists is None:
            connection.execute(
                sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database_name))
            )

    with psycopg.connect(DATABASE_URL) as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS products (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                configuration JSONB NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS applications (
                id TEXT PRIMARY KEY,
                product_id TEXT NOT NULL,
                product_name TEXT NOT NULL,
                plan_id TEXT NOT NULL,
                plan_name TEXT NOT NULL,
                premium NUMERIC(14, 2) NOT NULL,
                currency TEXT NOT NULL,
                details JSONB NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute("ALTER TABLE applications ADD COLUMN IF NOT EXISTS quote_id TEXT")
        connection.execute("ALTER TABLE applications ADD COLUMN IF NOT EXISTS mobile TEXT")
        connection.execute("ALTER TABLE applications ADD COLUMN IF NOT EXISTS email TEXT")
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS quotes (
                id TEXT PRIMARY KEY,
                product_id TEXT NOT NULL,
                product_name TEXT NOT NULL,
                module_id TEXT,
                mobile TEXT,
                email TEXT,
                answers JSONB NOT NULL,
                addons JSONB NOT NULL DEFAULT '[]',
                plans_offered INTEGER NOT NULL DEFAULT 0,
                lowest_premium NUMERIC(14, 2),
                currency TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS requests (
                id TEXT PRIMARY KEY,
                product_id TEXT NOT NULL,
                product_name TEXT NOT NULL,
                module_id TEXT NOT NULL,
                module_name TEXT NOT NULL,
                kind TEXT NOT NULL,
                mobile TEXT,
                email TEXT,
                answers JSONB NOT NULL,
                risk_status TEXT NOT NULL DEFAULT 'standard',
                status TEXT NOT NULL DEFAULT 'Received',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )
        backfill_contacts(connection)
        masters.ensure_table(connection)
        masters.ensure_purpose_master(connection)
        masters.ensure_split_master(connection)
        rr.ensure_tables(connection)


def backfill_contacts(connection) -> None:
    """Rows saved before the mobile/email columns existed: read the contact from the saved answers,
    so the customer's older policies, quotes and claims show in My policies."""
    sources = {"applications": "details->'values'", "quotes": "answers", "requests": "answers"}
    for table, answers in sources.items():
        rows = connection.execute(f"SELECT id, {answers} FROM {table} WHERE mobile IS NULL AND email IS NULL").fetchall()
        for row_id, values in rows:
            mobile, email = contact_of(values if isinstance(values, dict) else {})
            if mobile or email:
                connection.execute(f"UPDATE {table} SET mobile = %s, email = %s WHERE id = %s", (mobile, email, row_id))



SCREEN_SEARCH_SQL = """
WITH journeys AS (
  SELECT p.id AS product_id, p.name AS product_name, p.configuration AS cfg, m.value AS module, m.ordinality AS module_order,
         CASE WHEN m.value->>'kind' IN ('quote', 'claim', 'request') THEN m.value->>'kind'
              WHEN COALESCE(m.value->>'outcome', 'quote') = 'quote' THEN 'quote' ELSE 'request' END AS kind
  FROM products p, jsonb_array_elements(COALESCE(p.configuration->'modules', '[]'::jsonb)) WITH ORDINALITY AS m
), flows AS (
  SELECT j.*, COALESCE(NULLIF(j.module->>'moduleCode', ''), CASE j.kind WHEN 'quote' THEN 'UW' WHEN 'claim' THEN 'CLM' ELSE 'SRV' END) AS module_code,
         COALESCE(j.module->'flow', (SELECT COALESCE(jsonb_agg(s->'id'), '[]'::jsonb) FROM jsonb_array_elements(COALESCE(j.cfg->'screens', '[]'::jsonb)) s
                                     WHERE s->>'moduleId' = j.module->>'id')) AS flow
  FROM journeys j
)
SELECT f.product_id, f.product_name, f.cfg->'storefront'->>'lob' AS lob, f.module->>'id' AS journey_id, f.module->>'name' AS journey_name,
       f.module_code, COALESCE(f.module->>'processCode', '') AS process_code, f.kind, step.position, jsonb_array_length(f.flow) AS flow_length,
       screen->>'id' AS screen_id, COALESCE(screen->>'name', '') AS screen_name, COALESCE(screen->>'kind', 'form') AS screen_kind,
       jsonb_array_length(COALESCE(screen->'fields', '[]'::jsonb)) AS fields, jsonb_array_length(COALESCE(screen->'groups', '[]'::jsonb)) AS groups,
       count(*) OVER () AS total
FROM flows f
CROSS JOIN LATERAL jsonb_array_elements_text(f.flow) WITH ORDINALITY AS step(screen_id, position)
JOIN LATERAL (SELECT s AS screen FROM jsonb_array_elements(COALESCE(f.cfg->'screens', '[]'::jsonb)) s WHERE s->>'id' = step.screen_id LIMIT 1) found ON true
WHERE (%(module)s = '' OR f.module_code = %(module)s)
  AND (%(process)s = '' OR f.module->>'processCode' = %(process)s)
  AND (%(product)s = '' OR f.product_id = %(product)s OR f.product_name ILIKE %(product_like)s)
  AND (%(kind)s = '' OR (%(kind)s = 'summary') = (COALESCE(screen->>'kind', 'form') = 'summary'))
  AND (%(q)s = '' OR screen->>'id' ILIKE %(q_like)s OR screen->>'name' ILIKE %(q_like)s OR f.module->>'name' ILIKE %(q_like)s)
ORDER BY lower(f.product_name), f.product_id, f.module_order, step.position
LIMIT %(limit)s OFFSET %(offset)s
"""


def search_screens(connection, query: dict) -> dict:
    """Screens in every product's flows, filtered and paged in the database (the Screen Wizard search)."""
    text = lambda key: str(query.get(key) or "").strip()
    escape = lambda value: value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    try:
        limit = min(100, max(1, int(query.get("limit") or 20)))
        offset = max(0, int(query.get("offset") or 0))
    except ValueError:
        limit, offset = 20, 0
    params = {"module": text("module"), "process": text("process"), "product": text("product"), "product_like": f"%{escape(text('product'))}%",
              "kind": text("kind") if text("kind") in ("form", "summary") else "", "q": text("q"), "q_like": f"%{escape(text('q'))}%",
              "limit": limit, "offset": offset}
    rows = connection.execute(SCREEN_SEARCH_SQL, params).fetchall()
    total = rows[0]["total"] if rows else (0 if offset == 0 else connection.execute(
        f"SELECT count(*) AS total FROM ({SCREEN_SEARCH_SQL.split('ORDER BY')[0]}) counted", params).fetchone()["total"])
    return {"total": total, "offset": offset, "limit": limit,
            "rows": [{key: row[key] for key in ("product_id", "product_name", "lob", "journey_id", "journey_name", "module_code", "process_code", "kind",
                                               "position", "flow_length", "screen_id", "screen_name", "screen_kind", "fields", "groups")} for row in rows]}


class CustomerError(ValueError):
    """A problem the customer can fix; sent back as 422 with a message (and field errors)."""

    def __init__(self, message: str, errors: dict | None = None):
        super().__init__(message)
        self.errors = errors or {}


def load_active_configuration(product_id: str) -> dict:
    """The saved configuration of a product the customer may buy (it must exist and be switched on)."""
    if not PRODUCT_ID_PATTERN.fullmatch(str(product_id or "")):
        raise LookupError("Product not found")
    with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
        row = connection.execute("SELECT name, configuration FROM products WHERE id = %s", (product_id,)).fetchone()
        if row is None or (row["configuration"] or {}).get("status", "active") != "active":
            raise LookupError("This product is not available right now.")
        return {**masters.with_masters(connection, row["configuration"], product_id), "productName": row["name"], "productId": product_id}


def storefront_quote(configuration: dict, values: dict, addons: list, product_id: str = "") -> dict:
    rating_set = None
    if ((configuration.get("rating") or {}).get("ruleSetId")):
        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
            rating_set = rr.rate_product(connection, configuration, values, product_id or configuration.get("productId") or "", rule_engine.mock_api)
    return rule_engine.quote_plans({
        "rules": configuration.get("rules"), "rating": configuration.get("rating"), "plans": configuration.get("plans"),
        "values": values, "addons": addons, "productName": configuration.get("productName"), "ratingSet": rating_set,
    })


def check_application(configuration: dict, values: dict, addons: list, plan_id: str) -> tuple[dict, dict]:
    """Server-side check before a policy is issued: never trust the price or decision sent by the browser."""
    if not isinstance(values, dict) or not values:
        raise CustomerError("The application has no answers.")
    screen_fields = [field for screen in configuration.get("screens") or [] for field in screen.get("fields") or []]
    missing = {
        field["id"]: f"{field.get('label') or field['id']} is required."
        for field in screen_fields
        if field.get("required") and field.get("id") in values and rule_engine.is_empty(values.get(field["id"]))
    }
    if missing:
        raise CustomerError("Some required answers are missing.", missing)
    checked = rule_engine.evaluate_rules(configuration.get("rules"), values)
    if checked["blocked"]:
        raise CustomerError(checked["blockMessage"])
    if checked["errors"]:
        raise CustomerError(" ".join(checked["errors"].values()), checked["errors"])
    result = storefront_quote(configuration, values, addons)
    plan = next((entry for entry in result["plans"] if entry["id"] == plan_id), None)
    if plan is None:
        raise CustomerError("That plan is no longer offered. Please choose again.")
    if not plan["eligible"]:
        raise CustomerError(plan["reason"])
    return result, plan


EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
QUOTE_ID_PATTERN = re.compile(r"^QTE-[A-F0-9]{8}$")
REQUEST_ID_PATTERN = re.compile(r"^(CLM|REQ)-[A-F0-9]{8}$")
REQUEST_STATUSES = ["Received", "In review", "Approved", "Rejected", "Closed"]
ACCOUNT_CODES: dict[str, tuple[str, float]] = {}  # contact -> (one-time code, expiry); demo only, kept in memory


NAME_KEY = re.compile(r"(^|_)(full_?name|owner_?name|customer_?name|insured_?name|proposer_?name|applicant_?name|name)$", re.I)


def name_of(values: dict) -> str | None:
    """The customer's name from their answers: a field id like fullName / ownerName / name."""
    for key, value in (values or {}).items():
        snake = re.sub(r"(?<!^)(?=[A-Z])", "_", str(key)).lower()
        if NAME_KEY.search(snake) and isinstance(value, str) and value.strip() and "insurer" not in snake:
            return value.strip()
    return None


def contact_of(values: dict) -> tuple[str | None, str | None]:
    """The customer's mobile number and email from their answers (fields named like mobile/phone first)."""
    mobile = email = None
    entries = sorted((values or {}).items(), key=lambda item: 0 if re.search(r"mobile|phone|contact", str(item[0]), re.I) else 1)
    for _, value in entries:
        text = str(value or "").strip()
        if email is None and EMAIL_PATTERN.fullmatch(text):
            email = text.lower()
        digits = re.sub(r"[\s+()-]", "", text)
        if mobile is None and re.fullmatch(r"(?:0|91)?[6-9]\d{9}", digits):
            mobile = digits[-10:]
    return mobile, email


def normalise_contact(text: str) -> tuple[str, str] | None:
    """('mobile', '9876543210') or ('email', 'a@b.c') for what the customer typed, or None."""
    text = str(text or "").strip()
    if EMAIL_PATTERN.fullmatch(text):
        return "email", text.lower()
    digits = re.sub(r"[\s+()-]", "", text)
    if re.fullmatch(r"(?:0|91)?[6-9]\d{9}", digits):
        return "mobile", digits[-10:]
    return None


def save_quote(configuration: dict, body: dict, values: dict, addons: list, result: dict) -> str:
    """Record the quote the customer saw (one row per journey, updated as they change add-ons)."""
    offered = [plan for plan in result.get("plans") or [] if plan.get("eligible")]
    lowest = min((plan["premium"] for plan in offered), default=None)
    mobile, email = contact_of(values)
    currency = (configuration.get("rating") or {}).get("currency") or "USD"
    quote_id = str(body.get("quoteId") or "")
    with psycopg.connect(DATABASE_URL) as connection:
        if QUOTE_ID_PATTERN.fullmatch(quote_id):
            updated = connection.execute(
                """UPDATE quotes SET answers = %s, addons = %s, plans_offered = %s, lowest_premium = %s, mobile = %s, email = %s, updated_at = NOW()
                   WHERE id = %s AND product_id = %s""",
                (Jsonb(values), Jsonb(addons), len(offered), lowest, mobile, email, quote_id, body.get("productId")),
            ).rowcount
            if updated:
                return quote_id
        quote_id = f"QTE-{uuid.uuid4().hex[:8].upper()}"
        connection.execute(
            """INSERT INTO quotes (id, product_id, product_name, module_id, mobile, email, answers, addons, plans_offered, lowest_premium, currency)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (quote_id, body.get("productId"), configuration["productName"], str(body.get("moduleId") or "") or None, mobile, email, Jsonb(values), Jsonb(addons), len(offered), lowest, currency),
        )
    return quote_id


def submit_request(configuration: dict, body: dict) -> dict:
    """A claim or service request (a journey that ends with a confirmation), checked with the journey's own rules."""
    values = body.get("values") or {}
    if not isinstance(values, dict) or not values:
        raise CustomerError("The request has no answers.")
    module = next((entry for entry in configuration.get("modules") or [] if entry.get("id") == body.get("moduleId")), None)
    if module is None or module.get("outcome", "quote") == "quote":
        raise CustomerError("This journey does not take requests.")
    screens = flow_screens(configuration, module["id"])
    screen_ids = {screen.get("id") for screen in screens}
    fields = [field for screen in screens for field in screen.get("fields") or []]
    missing = {field["id"]: f"{field.get('label') or field['id']} is required." for field in fields if field.get("required") and field.get("id") in values and rule_engine.is_empty(values.get(field["id"]))}
    if missing:
        raise CustomerError("Some required answers are missing.", missing)
    rules = [rule for rule in configuration.get("rules") or [] if rule.get("scope") in (None, "", "any") or rule.get("scope") in screen_ids]
    checked = rule_engine.evaluate_rules(rules, values)
    if checked["blocked"]:
        raise CustomerError(checked["blockMessage"])
    errors = {key: message for key, message in checked["errors"].items() if key in values}
    if errors:
        raise CustomerError(" ".join(errors.values()), errors)
    kind = journey_kind(module)
    reference = f"{'CLM' if kind == 'claim' else 'REQ'}-{uuid.uuid4().hex[:8].upper()}"
    mobile, email = contact_of(values)
    with psycopg.connect(DATABASE_URL) as connection:
        if kind == "claim":
            check_claim_policy(connection, configuration, body.get("productId"), fields, checked["values"])
        if not mobile and not email:
            # A claim names the policy: link it to the policy holder so it shows in their My policies.
            policy_numbers = [str(value).strip().upper() for value in values.values() if re.fullmatch(r"POL-[A-Z0-9]{8}", str(value).strip().upper())]
            if policy_numbers:
                holder = connection.execute("SELECT mobile, email FROM applications WHERE id = ANY(%s) LIMIT 1", (policy_numbers,)).fetchone()
                if holder:
                    mobile, email = holder
        connection.execute(
            """INSERT INTO requests (id, product_id, product_name, module_id, module_name, kind, mobile, email, answers, risk_status)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (reference, body.get("productId"), configuration["productName"], module["id"], module.get("name") or "Request", kind, mobile, email, Jsonb(checked["values"]), checked["riskStatus"]),
        )
    return {"reference": reference, "kind": kind, "status": "Received", "riskStatus": checked["riskStatus"], "matched": checked["matched"]}


def check_claim_policy(connection, configuration: dict, product_id, fields: list, values: dict) -> None:
    """A claim must name a policy that was sold, and sold for this product (not another product's policy)."""
    for field in fields:
        field_id = field.get("id")
        if not re.search(r"polic", f"{field_id} {field.get('label') or ''}", re.IGNORECASE) or rule_engine.is_empty(values.get(field_id)):
            continue
        number = str(values[field_id]).strip().upper()
        values[field_id] = number
        row = connection.execute("SELECT product_id, product_name FROM applications WHERE id = %s", (number,)).fetchone()
        if row is None:
            raise CustomerError(f"We couldn't find policy {number}.", {field_id: f"No policy {number} was found. Check the number on your policy schedule, e.g. POL-1A2B3C4D."})
        if row[0] != product_id:
            raise CustomerError(f"Policy {number} is a {row[1]} policy.", {field_id: f"{number} is a {row[1]} policy, not {configuration.get('productName') or 'this product'}. Make the claim from {row[1]}."})


def flow_screens(configuration: dict, module_id: str | None) -> list:
    """A journey's screens in flow order (module.flow from Screen ID mapping; older products: list order)."""
    screens = configuration.get("screens") or []
    module = next((entry for entry in configuration.get("modules") or [] if entry.get("id") == module_id), None)
    if module is not None and isinstance(module.get("flow"), list):
        by_id = {screen.get("id"): screen for screen in screens}
        return [by_id[screen_id] for screen_id in module["flow"] if screen_id in by_id]
    return [screen for screen in screens if screen.get("moduleId") == module_id]


def journey_kind(module: dict) -> str:
    """The journey type chosen in the Screen Wizard: quote, claim or request (older saves: quote ending = quote, else request)."""
    kind = module.get("kind")
    if kind in ("quote", "claim", "request"):
        return kind
    return "quote" if module.get("outcome", "quote") == "quote" else "request"


def iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else value


def money_value(value):
    return float(value) if value is not None else None


def account_overview(field: str, contact: str) -> dict:
    """Everything a customer has: policies, quotes (not yet bought) and claims/requests."""
    column = sql.Identifier(field)
    with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
        policies = connection.execute(sql.SQL(
            """SELECT id, product_id, product_name, plan_id, plan_name, premium, currency, details->>'insurer' AS insurer,
                      details->'addons' AS addons, details->>'riskStatus' AS risk_status, quote_id, created_at
               FROM applications WHERE {} = %s ORDER BY created_at DESC"""
        ).format(column), (contact,)).fetchall()
        bought = {row["quote_id"] for row in policies if row["quote_id"]}
        quotes = connection.execute(sql.SQL(
            """SELECT id, product_id, product_name, module_id, plans_offered, lowest_premium, currency, created_at, updated_at
               FROM quotes WHERE {} = %s ORDER BY updated_at DESC LIMIT 20"""
        ).format(column), (contact,)).fetchall()
        requests = connection.execute(sql.SQL(
            """SELECT id, product_id, product_name, module_id, module_name, kind, status, risk_status, answers, created_at, updated_at
               FROM requests WHERE {} = %s ORDER BY created_at DESC"""
        ).format(column), (contact,)).fetchall()
        configurations = {row["id"]: row["configuration"] for row in connection.execute(
            "SELECT id, configuration FROM products WHERE id = ANY(%s)", (list({row["product_id"] for row in requests}),)).fetchall()}
    for row in requests:
        # The first answers of the request, with the labels the customer saw, in screen order.
        screens = flow_screens(configurations.get(row["product_id"]) or {}, row["module_id"])
        answers = row.pop("answers") or {}
        row["summary"] = [[field.get("label") or field["id"], answers[field["id"]]] for screen in screens for field in screen.get("fields") or []
                          if field.get("id") in answers and not rule_engine.is_empty(answers[field["id"]]) and field.get("type") != "Text area"][:4]
    return {
        "policies": [{**row, "premium": money_value(row["premium"]), "created_at": iso(row["created_at"])} for row in policies],
        "quotes": [{**row, "lowest_premium": money_value(row["lowest_premium"]), "bought": row["id"] in bought, "created_at": iso(row["created_at"]), "updated_at": iso(row["updated_at"])} for row in quotes],
        "requests": [{**row, "created_at": iso(row["created_at"]), "updated_at": iso(row["updated_at"])} for row in requests],
    }


def dashboard(product_id: str | None, days: int = 14) -> dict:
    """Staff dashboard figures, for one product or all of them."""
    where = "WHERE (%(product)s::text IS NULL OR product_id = %(product)s)"
    args = {"product": product_id, "days": days}
    with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
        q = lambda text: connection.execute(text, args).fetchall()
        quotes = q(f"SELECT COUNT(*) AS n FROM quotes {where}")[0]["n"]
        policies = q(f"SELECT currency, COUNT(*) AS n, COALESCE(SUM(premium), 0) AS premium FROM applications {where} GROUP BY currency ORDER BY COUNT(*) DESC")
        converted = q(f"SELECT COUNT(DISTINCT quote_id) AS n FROM applications {where} AND quote_id IS NOT NULL")[0]["n"]
        requests = q(f"SELECT status, COUNT(*) AS n FROM requests {where} GROUP BY status")
        daily = q(f"""
            WITH dayset AS (SELECT generate_series(CURRENT_DATE - (%(days)s - 1), CURRENT_DATE, '1 day')::date AS day)
            SELECT day,
              (SELECT COUNT(*) FROM quotes {where} AND created_at::date = day) AS quotes,
              (SELECT COUNT(*) FROM applications {where} AND created_at::date = day) AS policies,
              (SELECT COUNT(*) FROM requests {where} AND created_at::date = day) AS requests
            FROM dayset ORDER BY day""")
        by_plan = q(f"""SELECT product_name, details->>'insurer' AS insurer, plan_name, currency, COUNT(*) AS policies, SUM(premium) AS premium
                        FROM applications {where} GROUP BY 1, 2, 3, 4 ORDER BY COUNT(*) DESC, SUM(premium) DESC LIMIT 12""")
        by_product = q(f"""SELECT p.id, p.name,
                             (SELECT COUNT(*) FROM quotes x WHERE x.product_id = p.id) AS quotes,
                             (SELECT COUNT(*) FROM applications x WHERE x.product_id = p.id) AS policies,
                             (SELECT COUNT(*) FROM requests x WHERE x.product_id = p.id) AS requests
                           FROM products p WHERE (%(product)s::text IS NULL OR p.id = %(product)s) ORDER BY 4 DESC, 3 DESC""")
        recent = q(f"""
            (SELECT 'policy' AS type, id, product_name, plan_name AS title, details->>'insurer' AS detail, premium AS amount, currency, created_at AS at FROM applications {where})
            UNION ALL
            (SELECT 'quote', id, product_name, plans_offered || ' plans', NULL, lowest_premium, currency, updated_at FROM quotes {where})
            UNION ALL
            (SELECT kind, id, product_name, module_name, status, NULL, NULL, created_at FROM requests {where})
            ORDER BY at DESC LIMIT 40""")
        queue = q(f"""SELECT id, product_name, module_name, kind, status, risk_status, mobile, email, answers, created_at, updated_at,
                             (SELECT p.configuration->'storefront'->>'category' FROM products p WHERE p.id = requests.product_id) AS category FROM requests {where}
                      ORDER BY CASE status WHEN 'Received' THEN 0 WHEN 'In review' THEN 1 ELSE 2 END, created_at DESC LIMIT 25""")
        sold_rows = q(f"""SELECT id, product_name, plan_name, premium, currency, quote_id, mobile, email, created_at,
                             details->>'insurer' AS insurer, details->>'riskStatus' AS risk_status,
                             details->'addons' AS addons, details->'values' AS answers
                           FROM applications {where} ORDER BY created_at DESC LIMIT 50""")
        risk = q(f"""SELECT status, COUNT(*) AS n FROM (
                       SELECT details->>'riskStatus' AS status, product_id FROM applications UNION ALL SELECT risk_status, product_id FROM requests) x
                     {where} GROUP BY status ORDER BY COUNT(*) DESC""")
    sold = sum(row["n"] for row in policies)
    open_requests = sum(row["n"] for row in requests if row["status"] in ("Received", "In review"))
    return {
        "totals": {
            "quotes": quotes, "policies": sold, "converted": converted,
            "conversion": round(converted / quotes * 100, 1) if quotes else 0,
            "premium": [{"currency": row["currency"], "amount": float(row["premium"]), "policies": row["n"]} for row in policies],
            "requests": sum(row["n"] for row in requests), "openRequests": open_requests,
        },
        "daily": [{"day": iso(row["day"]), "quotes": row["quotes"], "policies": row["policies"], "requests": row["requests"]} for row in daily],
        "byPlan": [{**row, "premium": float(row["premium"] or 0)} for row in by_plan],
        "byProduct": by_product,
        "recent": [{**row, "amount": money_value(row["amount"]), "at": iso(row["at"])} for row in recent],
        "queue": [{**row, "customer": name_of(row["answers"] or {}), "created_at": iso(row["created_at"]), "updated_at": iso(row["updated_at"])} for row in queue],
        "risk": [{"status": row["status"] or "standard", "count": row["n"]} for row in risk],
        "policies": [{
            "id": row["id"], "product_name": row["product_name"], "plan_name": row["plan_name"], "insurer": row["insurer"],
            "premium": float(row["premium"]), "currency": row["currency"], "quote_id": row["quote_id"],
            "mobile": row["mobile"], "email": row["email"], "customer": name_of(row["answers"] or {}),
            "addons": [(item.get("label") or item.get("id")) if isinstance(item, dict) else str(item) for item in (row["addons"] or [])],
            "risk_status": row["risk_status"] or "standard", "created_at": iso(row["created_at"]),
        } for row in sold_rows],
        "statuses": REQUEST_STATUSES,
    }


TAGLINES = {
    "Motor": "Cover for your car, with roadside help and quick claims.",
    "Two wheeler": "Ride covered: theft, accidents and third-party liability.",
    "Health": "Cashless hospital cover for you and your family.",
    "Travel": "Medical, baggage and trip cover wherever you go.",
    "Life": "Protect your family's future with term cover.",
    "Home": "Protect your home and belongings from the unexpected.",
}


def storefront_card(row: dict) -> dict:
    configuration = row["configuration"] or {}
    store = configuration.get("storefront") or {}
    modules = configuration.get("modules") or []
    plans = [plan for plan in configuration.get("plans") or [] if plan and plan.get("id")]
    category = store.get("category") or "Other"  # chosen in the studio (New product dialog / Plans & add-ons), never guessed
    highlights = list(dict.fromkeys(text for plan in plans for text in plan.get("highlights") or []))[:3]
    if not highlights:
        highlights = [addon.get("label") for addon in (configuration.get("rating") or {}).get("addons") or [] if addon.get("label")][:3]
    screens = [screen for screen in configuration.get("screens") or [] if screen.get("kind") != "summary" and screen.get("fields")]
    return {
        "id": row["id"], "name": row["name"],
        "category": category,
        "tagline": store.get("tagline") or TAGLINES.get(category, "Get a price in a few simple steps."),
        "currency": (configuration.get("rating") or {}).get("currency") or "USD",
        "plans": len(plans) or 1,
        "insurers": list(dict.fromkeys(plan.get("insurer") for plan in plans if plan.get("insurer"))),
        "highlights": highlights,
        "steps": len(flow_screens(configuration, modules[0].get("id")) if modules else screens),
        "journeys": [{"id": module.get("id"), "name": module.get("name"), "outcome": module.get("outcome", "quote"), "kind": journey_kind(module)} for module in modules],
    }


def serialize_product(row: dict[str, object], include_configuration: bool = True) -> dict[str, object]:
    result: dict[str, object] = {
        "id": row["id"],
        "name": row["name"],
        "created_at": row["created_at"].isoformat(),
        "updated_at": row["updated_at"].isoformat(),
        # Products are active unless someone switched them off.
        "status": row.get("status") or (row.get("configuration") or {}).get("status") or "active",
        "category": row.get("category") or ((row.get("configuration") or {}).get("storefront") or {}).get("category") or "",
        "lob": row.get("lob") or ((row.get("configuration") or {}).get("storefront") or {}).get("lob") or "",
    }
    if include_configuration:
        result["configuration"] = row["configuration"]
    return result


class ProductHandler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload, ensure_ascii=True).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, object]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > MAX_BODY_SIZE:
            raise ValueError("Request body is empty or too large.")
        payload = json.loads(self.rfile.read(length))
        if not isinstance(payload, dict):
            raise ValueError("Expected a JSON object.")
        return payload

    def _read_upload(self) -> bytes:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > MAX_UPLOAD_SIZE:
            raise ValueError(f"The file is empty or larger than {MAX_UPLOAD_SIZE // (1024 * 1024)} MB.")
        return self.rfile.read(length)

    def _send_file(self, name: str, body: bytes) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.send_header("Content-Disposition", f'attachment; filename="{re.sub(r"[^A-Za-z0-9_.-]", "_", name)}"')
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _rr_endpoint(self, method: str) -> bool:
        """Rule & Rating Engine and masters bulk upload/download. See rr.py and masters.py."""
        parts = urlsplit(self.path)
        request_path = unquote(parts.path)
        query = dict(parse_qsl(parts.query))
        if not (request_path.startswith("/api/rr/") or request_path in ("/api/masters/export", "/api/masters/import", "/api/screens/search")):
            return False
        segments = [segment for segment in request_path.split("/")[3:] if segment]
        try:
            with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                if request_path == "/api/screens/search" and method == "GET":
                    self._send_json(200, search_screens(connection, query))
                    return True
                if request_path == "/api/masters/export" and method == "GET":
                    template = query.get("template") == "1"
                    self._send_file("Masters-template.xlsx" if template else f"Masters-{sheets.stamp()}.xlsx", masters.bulk_export(connection, template))
                    return True
                if request_path == "/api/masters/import" and method == "POST":
                    result = masters.bulk_import(connection, query.get("name") or "upload.xlsx", self._read_upload(),
                                                 "replace" if query.get("mode") == "replace" else "merge", query.get("dryRun") == "1")
                    self._send_json(200 if result["ok"] or query.get("dryRun") == "1" else 422, result)  # a preview that finds problems still succeeded
                    return True
                head = segments[0] if segments else ""
                ident = segments[1] if len(segments) > 1 else ""
                version = int(segments[2]) if len(segments) > 2 and segments[2].lstrip("-").isdigit() else None
                action = segments[3] if len(segments) > 3 else ""
                if head == "export" and method == "GET":
                    keys = []
                    for item in (query.get("keys") or "").split(","):
                        if ":" in item:
                            key, _, number = item.rpartition(":")
                            keys.append((key, int(number)))
                    name, body = rr.export_sets(connection, keys) if ident == "sets" else rr.export_tables(connection, keys)
                    self._send_file(name, body)
                    return True
                if head == "example" and method == "POST":
                    result, status = rr.load_example(connection), 200
                elif head == "import" and method == "POST":
                    result, status = rr.import_book(connection, query.get("name") or "upload.xlsx", self._read_upload()), 200
                elif head == "parameters" and method == "GET":
                    result, status = {"parameters": rr.parameters(connection), "outputs": [{"code": key, "description": text} for key, text in rr.OUTPUT_TARGETS.items()],
                                      "functions": rr.FUNCTION_HELP, "conditions": rr.CONDITIONS}, 200
                elif head == "validate" and method == "POST":
                    result, status = rr.validate(connection, self._read_json()), 200
                elif head == "test" and method == "POST":
                    result, status = rr.test_run(connection, self._read_json(), rule_engine.mock_api), 200
                elif head == "sets":
                    if method == "GET" and not ident:
                        result, status = rr.list_sets(connection), 200
                    elif method == "GET":
                        result, status = rr.get_set(connection, ident, version), 200
                    elif method == "POST" and not ident:
                        result, status = rr.save_set(connection, self._read_json()), 201
                    elif method == "POST" and action == "copy" and version is not None:
                        result, status = rr.copy_set(connection, ident, version, str(self._read_json().get("newId") or ident)), 201
                    elif method == "PUT" and version is not None:
                        body = self._read_json()
                        result, status = rr.save_set(connection, body, version, bool(body.get("newVersion"))), 200
                    elif method == "DELETE" and version is not None:
                        result, status = rr.delete_set(connection, ident, version), 200
                    else:
                        result, status = {"error": "Not found"}, 404
                elif head == "tables":
                    if method == "GET" and not ident:
                        result, status = rr.list_tables(connection), 200
                    elif method == "GET":
                        result, status = rr.get_table(connection, ident, version), 200
                    elif method == "POST" and not ident:
                        result, status = rr.save_table(connection, self._read_json()), 201
                    elif method == "PUT" and version is not None:
                        body = self._read_json()
                        result, status = rr.save_table(connection, body, version, bool(body.get("newVersion"))), 200
                    elif method == "DELETE" and version is not None:
                        result, status = rr.delete_table(connection, ident, version), 200
                    else:
                        result, status = {"error": "Not found"}, 404
                else:
                    result, status = {"error": "Not found"}, 404
            self._send_json(status, result)
        except LookupError as error:
            self._send_json(404, {"error": str(error).strip("'\"")})
        except (rr.RRError, masters.MasterError) as error:
            self._send_json(422, {"error": str(error), "errors": getattr(error, "errors", [])})
        except sheets.SheetError as error:
            self._send_json(422, {"error": str(error), "errors": []})
        except (ValueError, TypeError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": f"Invalid request: {error}"})
        except psycopg.Error:
            self._send_json(500, {"error": "Could not read or save in PostgreSQL."})
        return True

    def _send_static(self, request_path: str) -> None:
        relative_path = STATIC_FILES.get(request_path)
        if relative_path is None and request_path.startswith("/assets/reference/"):
            image_name = Path(unquote(request_path)).name
            if image_name in REFERENCE_IMAGES:
                relative_path = f"assets/reference/{image_name}"
        if relative_path is None:
            self._send_json(404, {"error": "Not found"})
            return

        file_path = ROOT / relative_path
        if not file_path.is_file():
            self._send_json(404, {"error": "Not found"})
            return
        body = file_path.read_bytes()
        content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8" if content_type.startswith("text/") else content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self._rr_endpoint("GET"):
            return
        request_path = unquote(urlsplit(self.path).path)
        if request_path == "/api/health":
            self._send_json(200, {"status": "ok", "database": "postgresql"})
            return
        if request_path.startswith("/api/mock/"):
            params = dict(parse_qsl(urlsplit(self.path).query))
            status, body = rule_engine.mock_api(request_path, params)
            self._send_json(status, body)
            return
        if request_path == "/api/storefront/products":
            with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                rows = connection.execute(
                    "SELECT id, name, configuration FROM products WHERE COALESCE(configuration->>'status', 'active') = 'active' ORDER BY created_at"
                ).fetchall()
            self._send_json(200, [storefront_card(row) for row in rows])
            return
        if request_path.startswith("/api/storefront/products/"):
            try:
                self._send_json(200, load_active_configuration(request_path.removeprefix("/api/storefront/products/")))
            except LookupError as error:
                self._send_json(404, {"error": str(error)})
            return
        params = dict(parse_qsl(urlsplit(self.path).query))
        if request_path == "/api/dashboard":
            product_id = params.get("productId") or None
            if product_id and not PRODUCT_ID_PATTERN.fullmatch(product_id):
                self._send_json(400, {"error": "Invalid product ID."})
                return
            self._send_json(200, dashboard(product_id))
            return
        if request_path == "/api/account":
            contact = normalise_contact(params.get("contact", ""))
            saved = ACCOUNT_CODES.get(contact[1]) if contact else None
            if not contact:
                self._send_json(400, {"error": "Enter a 10-digit mobile number or an email address."})
            elif not saved or saved[0] != params.get("code") or saved[1] < time.time():
                self._send_json(401, {"error": "The code is wrong or has expired. Ask for a new one."})
            else:
                self._send_json(200, {"contact": contact[1], **account_overview(*contact)})
            return
        if request_path.startswith("/api/quotes/"):
            quote_id = request_path.removeprefix("/api/quotes/")
            row = None
            if QUOTE_ID_PATTERN.fullmatch(quote_id):
                with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                    row = connection.execute("SELECT id, product_id, module_id, answers, addons FROM quotes WHERE id = %s", (quote_id,)).fetchone()
            if row is None:
                self._send_json(404, {"error": "Quote not found"})
                return
            self._send_json(200, {"id": row["id"], "productId": row["product_id"], "moduleId": row["module_id"], "values": row["answers"], "addons": row["addons"]})
            return
        if request_path == "/api/applications":
            product_id = params.get("productId")
            with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                rows = connection.execute(
                    """SELECT id, product_id, product_name, plan_id, plan_name, premium, currency, details->>'insurer' AS insurer, created_at
                       FROM applications WHERE %(product)s::text IS NULL OR product_id = %(product)s ORDER BY created_at DESC LIMIT 50""",
                    {"product": product_id},
                ).fetchall()
            self._send_json(200, [{**row, "premium": float(row["premium"]), "created_at": row["created_at"].isoformat()} for row in rows])
            return
        if request_path == "/api/products":
            with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                rows = connection.execute(
                    "SELECT id, name, COALESCE(configuration->>'status', 'active') AS status, configuration->'storefront'->>'category' AS category, configuration->'storefront'->>'lob' AS lob, created_at, updated_at FROM products ORDER BY updated_at DESC, name"
                ).fetchall()
            self._send_json(200, [serialize_product(row, include_configuration=False) for row in rows])
            return
        if request_path.startswith("/api/products/"):
            product_id = request_path.removeprefix("/api/products/")
            with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                row = connection.execute(
                    "SELECT id, name, configuration, created_at, updated_at FROM products WHERE id = %s",
                    (product_id,),
                ).fetchone()
                if row is not None:
                    row["configuration"] = masters.with_masters(connection, row["configuration"] or {}, product_id)
            if row is None:
                self._send_json(404, {"error": "Product not found"})
                return
            self._send_json(200, serialize_product(row))
            return
        if request_path == "/api/masters":
            with psycopg.connect(DATABASE_URL) as connection:
                self._send_json(200, masters.list_masters(connection))
            return
        self._send_static(request_path)

    def _engine_endpoint(self, request_path: str) -> bool:
        """Rule Engine, flow and rating APIs. Stateless: the product configuration travels in the request."""
        handlers = {
            "/api/rules/evaluate": lambda body: rule_engine.evaluate_rules(body.get("rules"), body.get("values"), screen_id=body.get("screenId"), final=bool(body.get("final"))),
            "/api/flow/next": rule_engine.flow_next,
            "/api/rating/quote": self._quote,
        }
        handler = handlers.get(request_path)
        if handler is None:
            return False
        try:
            self._send_json(200, handler(self._read_json()))
        except (ValueError, TypeError, KeyError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": f"Invalid request: {error}"})
        return True

    @staticmethod
    def _quote(body: dict[str, object]) -> dict[str, object]:
        evaluation = rule_engine.evaluate_rules(body.get("rules"), body.get("values"), final=True)
        return {"evaluation": evaluation, "quote": rule_engine.calculate_premium(body.get("rating"), evaluation["values"], evaluation)}

    def _storefront_post(self, request_path: str) -> bool:
        """Quote and buy from the customer storefront. Prices are always worked out here, from the saved product."""
        if request_path == "/api/account/code":
            return self._account_code()
        if request_path.startswith("/api/requests/") and request_path.endswith("/status"):
            return self._request_status(request_path.removeprefix("/api/requests/").removesuffix("/status"))
        if request_path not in ("/api/storefront/quote", "/api/applications", "/api/requests"):
            return False
        try:
            body = self._read_json()
            configuration = load_active_configuration(str(body.get("productId") or ""))
            values = body.get("values") or {}
            addons = [str(item) for item in body.get("addons") or []]
            if request_path == "/api/storefront/quote":
                result = storefront_quote(configuration, values, addons)
                result["quoteId"] = save_quote(configuration, body, values, addons, result)
                self._send_json(200, result)
                return True
            if request_path == "/api/requests":
                self._send_json(201, submit_request(configuration, body))
                return True
            result, plan = check_application(configuration, values, addons, str(body.get("planId") or ""))
            reference = f"POL-{uuid.uuid4().hex[:8].upper()}"
            currency = (configuration.get("rating") or {}).get("currency") or "USD"
            details = {"insurer": plan["insurer"], "addons": plan["addons"], "values": values, "breakdown": plan["quote"], "riskStatus": result["evaluation"]["riskStatus"], "matchedRules": result["evaluation"]["matched"]}
            mobile, email = contact_of(values)
            quote_id = str(body.get("quoteId") or "")
            with psycopg.connect(DATABASE_URL) as connection:
                connection.execute(
                    "INSERT INTO applications (id, product_id, product_name, plan_id, plan_name, premium, currency, details, quote_id, mobile, email) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                    (reference, body["productId"], configuration["productName"], plan["id"], plan["name"], round(plan["premium"], 2), currency, Jsonb(details), quote_id if QUOTE_ID_PATTERN.fullmatch(quote_id) else None, mobile, email),
                )
            self._send_json(201, {"reference": reference, "premium": plan["premium"], "monthly": plan["monthly"], "currency": currency, "plan": plan, "riskStatus": result["evaluation"]["riskStatus"]})
        except LookupError as error:
            self._send_json(404, {"error": str(error)})
        except CustomerError as error:
            self._send_json(422, {"error": str(error), "errors": error.errors})
        except (ValueError, TypeError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": f"Invalid request: {error}"})
        except psycopg.Error:
            self._send_json(500, {"error": "Could not save the application."})
        return True

    def _account_code(self) -> bool:
        """Demo one-time code. A real deployment sends it by SMS or email instead of returning it."""
        try:
            contact = normalise_contact(self._read_json().get("contact", ""))
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": f"Invalid request: {error}"})
            return True
        if not contact:
            self._send_json(422, {"error": "Enter a 10-digit mobile number or an email address."})
            return True
        code = f"{uuid.uuid4().int % 1000000:06d}"
        ACCOUNT_CODES[contact[1]] = (code, time.time() + 30 * 60)
        self._send_json(200, {"sentTo": contact[1], "channel": contact[0], "demoCode": code})
        return True

    def _request_status(self, request_id: str) -> bool:
        try:
            status = str(self._read_json().get("status") or "")
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": f"Invalid request: {error}"})
            return True
        if not REQUEST_ID_PATTERN.fullmatch(request_id) or status not in REQUEST_STATUSES:
            self._send_json(400, {"error": f"Status must be one of: {', '.join(REQUEST_STATUSES)}."})
            return True
        with psycopg.connect(DATABASE_URL) as connection:
            updated = connection.execute("UPDATE requests SET status = %s, updated_at = NOW() WHERE id = %s", (status, request_id)).rowcount
        self._send_json(200 if updated else 404, {"id": request_id, "status": status} if updated else {"error": "Request not found"})
        return True

    def _masters_write(self, method: str) -> bool:
        """POST /api/masters, PUT and DELETE /api/masters/<id>: shared auxiliary masters."""
        request_path = urlsplit(self.path).path
        if not (request_path == "/api/masters" or request_path.startswith("/api/masters/")):
            return False
        master_id = request_path.removeprefix("/api/masters").strip("/")
        try:
            with psycopg.connect(DATABASE_URL) as connection:
                if method == "POST" and not master_id:
                    result, status = masters.create_master(connection, self._read_json()), 201
                elif method == "PUT" and master_id:
                    result, status = masters.update_master(connection, master_id, self._read_json()), 200
                elif method == "DELETE" and master_id:
                    result, status = masters.delete_master(connection, master_id), 200
                else:
                    result, status = {"error": "Not found"}, 404
            self._send_json(status, result)
        except LookupError as error:
            self._send_json(404, {"error": str(error)})
        except masters.MasterError as error:
            self._send_json(422, {"error": str(error), "errors": error.errors})
        except (ValueError, TypeError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": f"Invalid request: {error}"})
        except psycopg.Error:
            self._send_json(500, {"error": "Could not save the master to PostgreSQL."})
        return True

    def do_POST(self) -> None:
        if self._rr_endpoint("POST"):
            return
        if self._masters_write("POST"):
            return
        if self._engine_endpoint(urlsplit(self.path).path):
            return
        if self._storefront_post(urlsplit(self.path).path):
            return
        if urlsplit(self.path).path != "/api/products":
            self._send_json(404, {"error": "Not found"})
            return
        try:
            payload = self._read_json()
            name = str(payload.get("name", "")).strip()
            configuration = payload.get("configuration")
            if not name or len(name) > 120:
                raise ValueError("Product name must contain 1 to 120 characters.")
            if not isinstance(configuration, dict):
                raise ValueError("Product configuration is required.")
            product_id = f"PRD-{uuid.uuid4().hex[:8].upper()}"
            configuration["productName"] = name
            with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                masters.adopt_references(connection, configuration, product_id)
                configuration.pop("references", None)  # lists live in the shared aux_masters table
                masters.ensure_lob(connection, configuration)
                connection.row_factory = dict_row
                row = connection.execute(
                    """INSERT INTO products (id, name, configuration)
                       VALUES (%s, %s, %s)
                       RETURNING id, name, configuration, created_at, updated_at""",
                    (product_id, name, Jsonb(configuration)),
                ).fetchone()
            self._send_json(201, serialize_product(row))
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": str(error)})
        except psycopg.Error:
            self._send_json(500, {"error": "Could not save product to PostgreSQL."})

    def do_PUT(self) -> None:
        if self._rr_endpoint("PUT"):
            return
        if self._masters_write("PUT"):
            return
        request_path = urlsplit(self.path).path
        if not request_path.startswith("/api/products/"):
            self._send_json(404, {"error": "Not found"})
            return
        product_id = request_path.removeprefix("/api/products/")
        try:
            payload = self._read_json()
            name = str(payload.get("name", "")).strip()
            configuration = payload.get("configuration")
            if not PRODUCT_ID_PATTERN.fullmatch(product_id):
                raise ValueError("Invalid product ID.")
            if not name or len(name) > 120:
                raise ValueError("Product name must contain 1 to 120 characters.")
            if not isinstance(configuration, dict):
                raise ValueError("Product configuration is required.")
            configuration["productName"] = name
            with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
                if connection.execute("SELECT 1 FROM products WHERE id = %s", (product_id,)).fetchone():
                    masters.adopt_references(connection, configuration, product_id)
                configuration.pop("references", None)  # lists live in the shared aux_masters table
                masters.ensure_lob(connection, configuration)
                connection.row_factory = dict_row
                row = connection.execute(
                    """UPDATE products
                       SET name = %s, configuration = %s, updated_at = NOW()
                       WHERE id = %s
                       RETURNING id, name, configuration, created_at, updated_at""",
                    (name, Jsonb(configuration), product_id),
                ).fetchone()
            if row is None:
                self._send_json(404, {"error": "Product not found"})
                return
            self._send_json(200, serialize_product(row))
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as error:
            self._send_json(400, {"error": str(error)})
        except psycopg.Error:
            self._send_json(500, {"error": "Could not save product to PostgreSQL."})

    def do_DELETE(self) -> None:
        if self._rr_endpoint("DELETE"):
            return
        if self._masters_write("DELETE"):
            return
        request_path = urlsplit(self.path).path
        if not request_path.startswith("/api/products/"):
            self._send_json(404, {"error": "Not found"})
            return
        product_id = request_path.removeprefix("/api/products/")
        with psycopg.connect(DATABASE_URL, row_factory=dict_row) as connection:
            count = connection.execute("SELECT COUNT(*) AS count FROM products").fetchone()["count"]
            if count <= 1:
                self._send_json(409, {"error": "Keep at least one product in the workspace."})
                return
            deleted = connection.execute(
                "DELETE FROM products WHERE id = %s RETURNING id", (product_id,)
            ).fetchone()
        if deleted is None:
            self._send_json(404, {"error": "Product not found"})
            return
        self._send_json(200, {"deleted": product_id})

    def log_message(self, format_string: str, *args: object) -> None:
        print(f"{self.log_date_time_string()} {self.address_string()} {format_string % args}")


def main() -> None:
    ensure_database()
    server = ThreadingHTTPServer((HOST, PORT), ProductHandler)
    print(f"Product POC running at http://{HOST}:{PORT}  (APP_ENV={APP_ENV})")
    server.serve_forever()


if __name__ == "__main__":
    main()