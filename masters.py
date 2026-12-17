"""Auxiliary masters: shared code / description lists (Line of Business, Claim type, City...).

Masters live in their own table, not inside a product, so every product can use them.
A master with no product tags is shared by all products; a tagged master is only offered
to the tagged products. Every value has a code (sent to back-office APIs) and a description
(what the customer sees, and what rules compare against).

Table aux_masters:
    id           TEXT  the key fields point at (field.referenceId), e.g. "claim-type"
    code         TEXT  unique master code, e.g. "CLAIM_TYPE"
    name         TEXT  master name shown in the studio, e.g. "Claim type"
    description  TEXT  optional note
    product_ids  JSONB product tags; [] = all products
    parent_id    TEXT  linked (dependent) master, e.g. Car model -> Car make
    items        JSONB [{code, description, parent}]  parent = code of the parent master's value
    system       TEXT  "lob" (Line of Business), "module" (Underwriting, Claims...) or "process"
                       (New business, Renewal..., linked under Module). System masters can't be
                       deleted or tagged, and codes products use can't be removed.

Products receive the masters they may use as configuration["references"] in the shape the
studio and storefront already read: {id, name, code, values[], codes{}, parentListId, parentMap{}}.
"""
from __future__ import annotations

import re

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

LOB_ID = "lob"
STANDARD_LOBS = [("MOT", "Motor"), ("TWL", "Two wheeler"), ("HLT", "Health"), ("LIF", "Life"), ("TRV", "Travel")]
MASTER_CODE = re.compile(r"^[A-Z][A-Z0-9_]{1,19}$")
ITEM_CODE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{0,19}$")
PRODUCT_ID = re.compile(r"^PRD-[A-F0-9]{8}$")
MODULE_ID, PROCESS_ID, PURPOSE_ID, SPLIT_ID = "sys-module", "sys-process", "sys-purpose", "sys-split"
# Split-box presets for text fields: code = box sizes, description = name. "letters" in the name allows letters too.
STANDARD_SPLITS = [("4-4-4", "Aadhaar"), ("5-4-1", "PAN (letters and numbers)"), ("4-4-4-4", "Card"), ("5-5", "Mobile"), ("3-3", "Pincode")]
STANDARD_PURPOSES = [("ITEM_RATING", "Item rating"), ("PREM_RATING", "Premium rating"), ("UW_RULES", "Underwriting rules"),
                     ("VALIDATION", "Validation rules"), ("REFERRAL", "Referral rules"), ("CLAIM_RULES", "Claim rules")]
BULK_HEADERS = ["Master Code", "Master Name", "Master Description", "Status", "Product Tags", "Linked Master Code",
                "Value Code", "Value Description", "Parent Value Code"]
STANDARD_MODULES = [("UW", "Underwriting"), ("CLM", "Claims"), ("SRV", "Policy servicing")]
STANDARD_PROCESSES = [("NB", "New business", "UW"), ("REN", "Renewal", "UW"), ("END", "Endorsement", "SRV"),
                      ("CAN", "Cancellation", "SRV"), ("FNOL", "Claim intimation", "CLM"), ("CLS", "Claim settlement", "CLM")]
COLUMNS = "id, code, name, description, product_ids, parent_id, items, system, status, updated_at"


class MasterError(ValueError):
    """A problem the studio user can fix; sent back as 422 with field errors."""

    def __init__(self, message: str, errors: dict | None = None):
        super().__init__(message)
        self.errors = errors or {}


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-") or "list"


def suggest_code(description: str, taken: set[str]) -> str:
    """A short code for a value: one word -> first 4 letters, several words -> initials, numbers -> digits."""
    text = str(description).upper()
    words = re.findall(r"[A-Z0-9]+", text)
    if not words:
        base = "V"
    elif not re.search(r"[A-Z]", text):
        base = "".join(words)[:8]
    elif len(words) == 1:
        base = words[0][:4]
    else:
        base = "".join(word[0] for word in words)[:5]
    code, number = base, 2
    while code in taken:
        code, number = f"{base}{number}", number + 1
    taken.add(code)
    return code


def ensure_table(connection) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS aux_masters (
            id TEXT PRIMARY KEY,
            code TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            product_ids JSONB NOT NULL DEFAULT '[]',
            parent_id TEXT,
            items JSONB NOT NULL DEFAULT '[]',
            system TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    # active | inactive. Inactive masters are not offered to new fields; fields that use one keep working.
    connection.execute("ALTER TABLE aux_masters ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'")
    if connection.execute("SELECT 1 FROM aux_masters LIMIT 1").fetchone() is None:
        migrate_from_products(connection)
    ensure_system_masters(connection)


def ensure_system_masters(connection) -> None:
    """Module and Process masters for the Screen Wizard starter (Module -> Product -> Process -> Screen)."""
    def free_code(code: str) -> str:
        base, number = code, 2
        while connection.execute("SELECT 1 FROM aux_masters WHERE code = %s", (code,)).fetchone():
            code, number = f"SYS_{base}" if number == 2 else f"SYS_{base}{number}", number + 1
        return code

    if connection.execute("SELECT 1 FROM aux_masters WHERE system = 'module'").fetchone() is None:
        connection.execute(
            "INSERT INTO aux_masters (id, code, name, description, items, system) VALUES (%s, %s, 'Module', %s, %s, 'module')",
            (MODULE_ID, free_code("MODULE"), "Business area a screen belongs to. First step of the Screen Wizard.",
             Jsonb([{"code": code, "description": desc, "parent": ""} for code, desc in STANDARD_MODULES])),
        )
    if connection.execute("SELECT 1 FROM aux_masters WHERE system = 'process'").fetchone() is None:
        module = connection.execute("SELECT id FROM aux_masters WHERE system = 'module'").fetchone()
        module_id = module["id"] if isinstance(module, dict) else module[0]
        connection.execute(
            "INSERT INTO aux_masters (id, code, name, description, parent_id, items, system) VALUES (%s, %s, 'Process', %s, %s, %s, 'process')",
            (PROCESS_ID, free_code("PROCESS"), "Journey inside a module, e.g. New business under Underwriting.", module_id,
             Jsonb([{"code": code, "description": desc, "parent": parent} for code, desc, parent in STANDARD_PROCESSES])),
        )


def ensure_purpose_master(connection) -> None:
    """Purpose master for the Rule & Rating Engine (Item rating, Underwriting rules...)."""
    if connection.execute("SELECT 1 FROM aux_masters WHERE system = 'purpose'").fetchone() is None:
        code, number = "RR_PURPOSE", 2
        while connection.execute("SELECT 1 FROM aux_masters WHERE code = %s", (code,)).fetchone():
            code, number = f"RR_PURPOSE{number}", number + 1
        connection.execute(
            "INSERT INTO aux_masters (id, code, name, description, items, system) VALUES (%s, %s, 'Rule / rating purpose', %s, %s, 'purpose')",
            (PURPOSE_ID, code, "What a rule or rating set is for. Chosen in the Rule & Rating Engine.",
             Jsonb([{"code": item_code, "description": desc, "parent": ""} for item_code, desc in STANDARD_PURPOSES])),
        )


def ensure_split_master(connection) -> None:
    """Split-box formats offered as presets in the field settings (Aadhaar 4-4-4...)."""
    if connection.execute("SELECT 1 FROM aux_masters WHERE system = 'split'").fetchone() is None:
        code, number = "SPLIT_FORMAT", 2
        while connection.execute("SELECT 1 FROM aux_masters WHERE code = %s", (code,)).fetchone():
            code, number = f"SPLIT_FORMAT{number}", number + 1
        connection.execute(
            "INSERT INTO aux_masters (id, code, name, description, items, system) VALUES (%s, %s, 'Split box formats', %s, %s, 'split')",
            (SPLIT_ID, code, "Presets for text fields split into boxes. Code = characters per box (e.g. 4-4-4); description = name. Put 'letters' in the name to allow letters.",
             Jsonb([{"code": item_code, "description": desc, "parent": ""} for item_code, desc in STANDARD_SPLITS])),
        )


def migrate_from_products(connection) -> None:
    """One time: move each product's own reference lists into shared masters.

    A list that several products hold with the same values becomes one untagged (shared) master.
    A list only one product has is tagged to that product. Same id but different values: the
    later copies get a new id and their fields are re-pointed.
    Also creates the Line of Business master and stores each product's LOB code.
    """
    products = connection.execute("SELECT id, configuration FROM products ORDER BY created_at").fetchall()
    masters: dict[str, dict] = {}
    renames: dict[str, dict[str, str]] = {}  # product id -> {old list id: new id}
    for product_id, configuration in products:
        for ref in (configuration or {}).get("references") or []:
            if not ref.get("id") or not isinstance(ref.get("values"), list):
                continue
            signature = (ref.get("name"), tuple(ref["values"]), ref.get("parentListId") or "", tuple(sorted((ref.get("parentMap") or {}).items())))
            target = ref["id"]
            number = 2
            while target in masters and masters[target]["signature"] != signature:
                target = f"{ref['id']}-{number}"
                number += 1
            if target != ref["id"]:
                renames.setdefault(product_id, {})[ref["id"]] = target
            entry = masters.setdefault(target, {"ref": ref, "signature": signature, "products": []})
            entry["products"].append(product_id)

    codes_taken: set[str] = set()
    created: dict[str, dict] = {}
    for master_id, entry in masters.items():
        ref = entry["ref"]
        code = re.sub(r"[^A-Z0-9]+", "_", master_id.upper()).strip("_")[:20] or "LIST"
        if not code[0].isalpha():
            code = f"L_{code}"[:20]
        base, number = code, 2
        while code in codes_taken:
            code, number = f"{base[:17]}_{number}", number + 1
        codes_taken.add(code)
        taken: set[str] = set()
        items = [{"code": suggest_code(value, taken), "description": str(value), "parent": ""} for value in ref["values"]]
        created[master_id] = {"id": master_id, "code": code, "name": ref.get("name") or master_id, "items": items,
                              "product_ids": entry["products"] if len(entry["products"]) == 1 else [],
                              "parent": ref.get("parentListId") or "", "parentMap": ref.get("parentMap") or {}, "owner": entry["products"][0]}

    for master in created.values():
        parent_id = renames.get(master["owner"], {}).get(master["parent"], master["parent"]) if master["parent"] else None
        parent = created.get(parent_id) if parent_id else None
        if parent:
            by_description = {item["description"].lower(): item["code"] for item in parent["items"]}
            for item in master["items"]:
                item["parent"] = by_description.get(str(master["parentMap"].get(item["description"], "")).lower(), "")
        connection.execute(
            "INSERT INTO aux_masters (id, code, name, product_ids, parent_id, items) VALUES (%s, %s, %s, %s, %s, %s)",
            (master["id"], master["code"], master["name"], Jsonb(master["product_ids"]), parent_id if parent else None, Jsonb(master["items"])),
        )

    # Line of Business: the standard lines plus any category a product already uses.
    lobs = list(STANDARD_LOBS)
    taken = {code for code, _ in lobs}
    for _, configuration in products:
        category = str(((configuration or {}).get("storefront") or {}).get("category") or "").strip()
        if category and category.lower() != "other" and not any(desc.lower() == category.lower() for _, desc in lobs):
            lobs.append((suggest_code(category, taken), category))
    lob_items = [{"code": code, "description": desc, "parent": ""} for code, desc in lobs]
    connection.execute(
        "INSERT INTO aux_masters (id, code, name, description, items, system) VALUES (%s, 'LOB', 'Line of Business', %s, %s, 'lob')",
        (LOB_ID, "What a product insures. Customers browse the storefront by it.", Jsonb(lob_items)),
    )

    for product_id, configuration in products:
        configuration = configuration or {}
        changed = False
        for old, new in renames.get(product_id, {}).items():
            for screen in configuration.get("screens") or []:
                for field in screen.get("fields") or []:
                    if field.get("referenceId") == old:
                        field["referenceId"] = new
                        changed = True
        store = configuration.setdefault("storefront", {})
        category = str(store.get("category") or "")
        match = next((item for item in lob_items if item["description"].lower() == category.lower()), None)
        if match:
            store["lob"], store["category"] = match["code"], match["description"]
            changed = True
        if changed:
            connection.execute("UPDATE products SET configuration = %s WHERE id = %s", (Jsonb(configuration), product_id))


def _row(row: dict) -> dict:
    return {"id": row["id"], "code": row["code"], "name": row["name"], "description": row["description"] or "",
            "productIds": row["product_ids"] or [], "parentId": row["parent_id"] or "", "items": row["items"] or [],
            "system": row["system"] or "", "status": row.get("status") or "active", "updatedAt": row["updated_at"].isoformat()}


def usage(connection) -> dict[str, list]:
    """Which fields use each master: {master id: [{productId, productName, fieldId, label, screenId}]}."""
    connection.row_factory = dict_row
    used: dict[str, list] = {}
    for row in connection.execute("SELECT id, name, configuration FROM products ORDER BY name").fetchall():
        for screen in (row["configuration"] or {}).get("screens") or []:
            for field in screen.get("fields") or []:
                if field.get("referenceId"):
                    used.setdefault(field["referenceId"], []).append({"productId": row["id"], "productName": row["name"], "fieldId": field.get("id"), "label": field.get("label") or field.get("id"), "screenId": screen.get("id")})
    return used


def list_masters(connection) -> list[dict]:
    connection.row_factory = dict_row
    rows = connection.execute(f"SELECT {COLUMNS} FROM aux_masters ORDER BY system IS NULL, name").fetchall()
    used = usage(connection)
    lob_use: dict[str, list] = {}
    for row in connection.execute("SELECT id, name, configuration->'storefront'->>'lob' AS lob FROM products").fetchall():
        if row["lob"]:
            lob_use.setdefault(row["lob"], []).append({"productId": row["id"], "productName": row["name"]})
    result = []
    for row in rows:
        master = _row(row)
        master["usedBy"] = used.get(row["id"], [])
        if master["system"] == "lob":
            master["lobProducts"] = lob_use
        elif master["system"] in ("module", "process"):
            master["lobProducts"] = journey_use(connection, "moduleCode" if master["system"] == "module" else "processCode")
        result.append(master)
    return result


def journey_use(connection, key: str) -> dict[str, list]:
    """{code: [{productId, productName}]} for the module or process codes products' journeys use."""
    result: dict[str, list] = {}
    for row in connection.execute("SELECT id, name, configuration->'modules' AS modules FROM products").fetchall():
        for journey in row["modules"] or []:
            code = (journey or {}).get(key)
            if code and not any(entry["productId"] == row["id"] for entry in result.get(code, [])):
                result.setdefault(code, []).append({"productId": row["id"], "productName": row["name"]})
    return result


def project(masters: list[dict], product_id: str | None, configuration: dict | None = None) -> list[dict]:
    """The masters a product may use, in the shape fields read (values = descriptions)."""
    wanted = {field.get("referenceId") for screen in (configuration or {}).get("screens") or [] for field in screen.get("fields") or []}
    by_id = {master["id"]: master for master in masters}
    result = []
    for master in masters:
        if master.get("system"):
            continue
        tags = master.get("productIds") or []
        if tags and product_id not in tags and master["id"] not in wanted:
            continue
        if master.get("status") == "inactive" and master["id"] not in wanted:
            continue
        parent = by_id.get(master.get("parentId") or "")
        parent_desc = {item["code"]: item["description"] for item in (parent or {}).get("items") or []}
        entry = {"id": master["id"], "name": master["name"], "code": master["code"],
                 "values": [item["description"] for item in master["items"]],
                 "codes": {item["description"]: item["code"] for item in master["items"]},
                 "status": master.get("status") or "active"}
        if parent:
            entry["parentListId"] = parent["id"]
            entry["parentMap"] = {item["description"]: parent_desc[item["parent"]] for item in master["items"] if item.get("parent") in parent_desc}
        result.append(entry)
    return result


def with_masters(connection, configuration: dict, product_id: str | None) -> dict:
    """Give a product configuration the shared masters it may use."""
    connection.row_factory = dict_row
    masters = [_row(row) for row in connection.execute(f"SELECT {COLUMNS} FROM aux_masters").fetchall()]
    return {**configuration, "references": project(masters, product_id, configuration)}


def _clean(payload: dict, connection, current: dict | None) -> dict:
    connection.row_factory = dict_row
    errors: dict[str, str] = {}
    name = str(payload.get("name") or "").strip()
    code = str(payload.get("code") or "").strip().upper()
    description = str(payload.get("description") or "").strip()[:200]
    system = (current or {}).get("system") or ""
    if not 1 <= len(name) <= 60:
        errors["name"] = "Give the master a name (up to 60 characters)."
    if system:
        code = current["code"]
    elif not MASTER_CODE.fullmatch(code):
        errors["code"] = "Code: 2–20 capital letters, numbers or _, starting with a letter, e.g. CLAIM_TYPE."
    elif connection.execute("SELECT 1 FROM aux_masters WHERE code = %s AND id <> %s", (code, (current or {}).get("id", ""))).fetchone():
        errors["code"] = f"Another master already uses the code {code}."

    product_ids = [] if system else [str(item) for item in payload.get("productIds") or []]
    if any(not PRODUCT_ID.fullmatch(item) for item in product_ids):
        errors["productIds"] = "Unknown product in the tags."
    elif product_ids:
        found = {row["id"] for row in connection.execute("SELECT id FROM products WHERE id = ANY(%s)", (product_ids,)).fetchall()}
        if set(product_ids) - found:
            errors["productIds"] = "A tagged product no longer exists. Refresh and try again."
        elif current:
            outside = sorted({entry["productName"] for entry in usage(connection).get(current["id"], []) if entry["productId"] not in product_ids})
            if outside:
                errors["productIds"] = f"{', '.join(outside)} still use{'s' if len(outside) == 1 else ''} this master. Tag {'it' if len(outside) == 1 else 'them'} too, or change those fields first."
    product_ids = list(dict.fromkeys(product_ids))

    parent_id = str(current["parent_id"] or "") if system else str(payload.get("parentId") or "")
    parent = None
    if parent_id:
        parent = connection.execute(f"SELECT {COLUMNS} FROM aux_masters WHERE id = %s", (parent_id,)).fetchone()
        seen, cursor = set(), parent_id
        while cursor and cursor not in seen:  # no loops: the parent must not hang below this master
            if current and cursor == current["id"]:
                errors["parentId"] = "A master can't be linked to a list that depends on it."
                break
            seen.add(cursor)
            row = connection.execute("SELECT parent_id FROM aux_masters WHERE id = %s", (cursor,)).fetchone()
            cursor = row["parent_id"] if row else None
        if parent is None or (parent["system"] and not system):
            errors["parentId"] = "Choose another master to link to."
    parent_codes = {item["code"] for item in (parent or {}).get("items") or []}

    items, codes, descriptions, item_errors = [], set(), set(), []
    for index, raw in enumerate(payload.get("items") or []):
        item_code = str((raw or {}).get("code") or "").strip().upper()
        item_desc = re.sub(r"\s+", " ", str((raw or {}).get("description") or "")).strip()
        item_parent = str((raw or {}).get("parent") or "").strip().upper() if parent_id else ""
        if not item_code and not item_desc:
            continue
        if not item_desc or len(item_desc) > 80:
            item_errors.append(f"Row {index + 1}: add a description (up to 80 characters).")
        elif item_desc.lower() in descriptions:
            item_errors.append(f"Row {index + 1}: “{item_desc}” is in the list twice.")
        if not ITEM_CODE.fullmatch(item_code):
            item_errors.append(f"Row {index + 1}: code must be 1–20 capital letters, numbers, _ or -.")
        elif item_code in codes:
            item_errors.append(f"Row {index + 1}: code {item_code} is used twice.")
        if item_parent and item_parent not in parent_codes:
            item_errors.append(f"Row {index + 1}: “{item_parent}” is not a code in the linked master.")
        codes.add(item_code)
        descriptions.add(item_desc.lower())
        items.append({"code": item_code, "description": item_desc, "parent": item_parent})
    if not items:
        item_errors.append("Add at least one value with a code and a description.")
    if item_errors:
        errors["items"] = " ".join(item_errors[:4]) + (f" (+{len(item_errors) - 4} more)" if len(item_errors) > 4 else "")
    if system == "lob" and current:
        used = {row["lob"] for row in connection.execute("SELECT DISTINCT configuration->'storefront'->>'lob' AS lob FROM products").fetchall() if row["lob"]}
        missing = sorted(used - codes)
        if missing:
            errors["items"] = f"Products still use {', '.join(missing)}. Move them to another line of business first."
    status = str(payload.get("status") or (current or {}).get("status") or "active")
    if status not in ("active", "inactive"):
        errors["status"] = "Status must be active or inactive."
    elif system and status == "inactive":
        errors["status"] = "System masters are always active."
    if system in ("module", "process") and current:
        used = set(journey_use(connection, "moduleCode" if system == "module" else "processCode"))
        missing = sorted(used - codes)
        if missing:
            errors["items"] = f"Product journeys still use {', '.join(missing)}. Change those journeys first."
    if errors:
        raise MasterError(next(iter(errors.values())), errors)
    return {"name": name, "code": code, "description": description, "product_ids": product_ids, "parent_id": parent_id or None, "items": items, "status": status}


def create_master(connection, payload: dict) -> dict:
    data = _clean(payload, connection, None)
    master_id, number = _slug(data["name"]), 2
    base = master_id
    while connection.execute("SELECT 1 FROM aux_masters WHERE id = %s", (master_id,)).fetchone():
        master_id, number = f"{base}-{number}", number + 1
    connection.execute(
        "INSERT INTO aux_masters (id, code, name, description, product_ids, parent_id, items, status) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
        (master_id, data["code"], data["name"], data["description"], Jsonb(data["product_ids"]), data["parent_id"], Jsonb(data["items"]), data["status"]),
    )
    return {"id": master_id}


def update_master(connection, master_id: str, payload: dict) -> dict:
    connection.row_factory = dict_row
    current = connection.execute(f"SELECT {COLUMNS} FROM aux_masters WHERE id = %s", (master_id,)).fetchone()
    if current is None:
        raise LookupError("Master not found")
    data = _clean(payload, connection, current)
    connection.execute(
        "UPDATE aux_masters SET code = %s, name = %s, description = %s, product_ids = %s, parent_id = %s, items = %s, status = %s, updated_at = NOW() WHERE id = %s",
        (data["code"], data["name"], data["description"], Jsonb(data["product_ids"]), data["parent_id"], Jsonb(data["items"]), data["status"], master_id),
    )
    if current["system"] == "lob":  # keep each product's storefront category in step with its LOB description
        names = {item["code"]: item["description"] for item in data["items"]}
        for row in connection.execute("SELECT id, configuration FROM products").fetchall():
            store = (row["configuration"] or {}).get("storefront") or {}
            if store.get("lob") in names and store.get("category") != names[store["lob"]]:
                store["category"] = names[store["lob"]]
                connection.execute("UPDATE products SET configuration = jsonb_set(configuration, '{storefront}', %s) WHERE id = %s", (Jsonb(store), row["id"]))
    return {"id": master_id}


def delete_master(connection, master_id: str) -> dict:
    connection.row_factory = dict_row
    current = connection.execute(f"SELECT {COLUMNS} FROM aux_masters WHERE id = %s", (master_id,)).fetchone()
    if current is None:
        raise LookupError("Master not found")
    if current["system"]:
        raise MasterError(f"{current['name']} is a system master and can't be deleted.")
    used = usage(connection).get(master_id, [])
    if used:
        names = ", ".join(f"{entry['label']} ({entry['productName']})" for entry in used[:4])
        raise MasterError(f"{current['name']} is used by {len(used)} field{'s' if len(used) != 1 else ''}: {names}. Change their options source first.")
    children = [row["name"] for row in connection.execute("SELECT name FROM aux_masters WHERE parent_id = %s", (master_id,)).fetchall()]
    if children:
        raise MasterError(f"{', '.join(children)} {'is' if len(children) == 1 else 'are'} linked to {current['name']}. Unlink first.")
    connection.execute("DELETE FROM aux_masters WHERE id = %s", (master_id,))
    return {"deleted": master_id}


def ensure_lob(connection, configuration: dict) -> None:
    """Before a product is saved: keep storefront.lob (code) and storefront.category (description) in step.
    A save without a LOB code (older studio tab, import) gets it from the category name."""
    connection.row_factory = dict_row
    row = connection.execute("SELECT items FROM aux_masters WHERE id = %s", (LOB_ID,)).fetchone()
    items = (row or {}).get("items") or []
    store = configuration.setdefault("storefront", {})
    match = next((item for item in items if item["code"] == store.get("lob")), None) \
        or next((item for item in items if item["description"].lower() == str(store.get("category") or "").strip().lower()), None)
    if match:
        store["lob"], store["category"] = match["code"], match["description"]
    else:
        store.pop("lob", None)


def adopt_references(connection, configuration: dict, product_id: str) -> None:
    """Before a product is saved: lists it brings that no master has yet (the motor example, an import,
    an older studio tab) become masters tagged to this product, so its dropdowns keep their options.
    Lists that already exist as masters are left as they are: the shared master wins."""
    refs = [ref for ref in configuration.get("references") or [] if isinstance(ref, dict) and ref.get("id") and isinstance(ref.get("values"), list)]
    if not refs:
        return
    connection.row_factory = dict_row
    existing = {row["id"] for row in connection.execute("SELECT id FROM aux_masters").fetchall()}
    codes = {row["code"] for row in connection.execute("SELECT code FROM aux_masters").fetchall()}
    new = [ref for ref in refs if ref["id"] not in existing]
    for ref in sorted(new, key=lambda entry: bool(entry.get("parentListId"))):  # parents first
        code = re.sub(r"[^A-Z0-9]+", "_", str(ref["id"]).upper()).strip("_")[:20] or "LIST"
        if not code[0].isalpha():
            code = f"L_{code}"[:20]
        base, number = code, 2
        while code in codes:
            code, number = f"{base[:17]}_{number}", number + 1
        codes.add(code)
        taken: set[str] = set()
        values = list(dict.fromkeys(str(value).strip() for value in ref["values"] if str(value).strip()))
        items = [{"code": suggest_code(value, taken), "description": value, "parent": ""} for value in values]
        parent_id = ref.get("parentListId") or None
        if parent_id:
            parent = connection.execute("SELECT items FROM aux_masters WHERE id = %s", (parent_id,)).fetchone()
            if parent:
                by_text = {item["description"].lower(): item["code"] for item in parent["items"]}
                for item in items:
                    item["parent"] = by_text.get(str((ref.get("parentMap") or {}).get(item["description"], "")).lower(), "")
            else:
                parent_id = None
        connection.execute(
            "INSERT INTO aux_masters (id, code, name, product_ids, parent_id, items) VALUES (%s, %s, %s, %s, %s, %s)",
            (ref["id"], code, str(ref.get("name") or ref["id"])[:60], Jsonb([product_id]), parent_id, Jsonb(items)),
        )
        existing.add(ref["id"])


# ---------------------------------------------------------------- bulk upload

def bulk_export(connection, template: bool = False) -> bytes:
    """Every master as one row per value (or an example template) in the bulk-upload layout."""
    import sheets
    connection.row_factory = dict_row
    rows: list[list] = [BULK_HEADERS]
    if template:
        rows += [["CLAIM_TYPE", "Claim type", "Reason for a claim", "active", "", "", "ACC", "Accident", ""],
                 ["CLAIM_TYPE", "Claim type", "Reason for a claim", "active", "", "", "THEFT", "Theft", ""],
                 ["CAR_MAKE", "Car make", "", "active", "", "", "MAR", "Maruti Suzuki", ""],
                 ["CAR_MODEL", "Car model", "Models under each make", "active", "", "CAR_MAKE", "SWIFT", "Swift", "MAR"]]
    else:
        names = {row["id"]: row["name"] for row in connection.execute("SELECT id, name FROM products").fetchall()}
        codes = {row["id"]: row["code"] for row in connection.execute("SELECT id, code FROM aux_masters").fetchall()}
        for row in connection.execute(f"SELECT {COLUMNS} FROM aux_masters ORDER BY system IS NULL, name").fetchall():
            tags = ", ".join(names.get(item, item) for item in row["product_ids"] or [])
            for item in row["items"] or [{"code": "", "description": "", "parent": ""}]:
                rows.append([row["code"], row["name"], row["description"] or "", row["status"] or "active", tags,
                             codes.get(row["parent_id"] or "", ""), item.get("code", ""), item.get("description", ""), item.get("parent", "")])
    help_rows = [["How to fill the Masters sheet"], [],
                 ["Column", "What to put"],
                 ["Master Code", "2–20 capital letters, numbers or _ (e.g. CLAIM_TYPE). Rows with the same code form one master."],
                 ["Master Name", "Name shown in the studio. Needed for a new master."],
                 ["Master Description", "Optional note."],
                 ["Status", "active or inactive (blank = active)."],
                 ["Product Tags", "Blank = every product. Or product names / IDs separated by commas."],
                 ["Linked Master Code", "For a dependent list (Car model under Car make): the parent master's code."],
                 ["Value Code", "Code sent to APIs. Blank = made from the description."],
                 ["Value Description", "What customers see."],
                 ["Parent Value Code", "With a linked master: the parent value's code (e.g. MAR)."],
                 [], ["Merge (default) adds new values and updates descriptions; existing values not in the file stay."],
                 ["Replace makes each master in the file hold exactly the values in the file."],
                 ["Nothing is saved if any row has an error: the preview lists every problem first."]]
    return sheets.write_xlsx([("Masters", rows), ("Read me", help_rows)], {"Masters": {0}, "Read me": {0, 2}})


def _bulk_groups(book: list) -> tuple[list[dict], list[str]]:
    """Rows of the first sheet with the bulk headers, grouped by master code."""
    problems: list[str] = []
    for sheet_name, rows in book:
        header_index = next((index for index, row in enumerate(rows[:10]) if any(cell.strip().lower() == "master code" for cell in row)), None)
        if header_index is None:
            continue
        header = [cell.strip().lower() for cell in rows[header_index]]
        column = {name: header.index(name.lower()) if name.lower() in header else None for name in BULK_HEADERS}
        if column["Value Description"] is None:
            problems.append(f"Sheet {sheet_name}: add a “Value Description” column.")
            return [], problems
        groups: dict[str, dict] = {}
        for number, row in enumerate(rows[header_index + 1:], start=header_index + 2):
            get = lambda name: (row[column[name]].strip() if column[name] is not None and column[name] < len(row) else "")
            if not any(cell.strip() for cell in row):
                continue
            code = get("Master Code").upper()
            if not code:
                problems.append(f"Row {number}: Master Code is empty.")
                continue
            group = groups.setdefault(code, {"code": code, "name": "", "description": "", "status": "", "tags": "", "parent": "", "items": [], "rows": []})
            for key, name in (("name", "Master Name"), ("description", "Master Description"), ("status", "Status"), ("tags", "Product Tags"), ("parent", "Linked Master Code")):
                if get(name) and not group[key]:
                    group[key] = get(name).upper() if key == "parent" else get(name)
            if get("Value Description") or get("Value Code"):
                group["items"].append({"code": get("Value Code").upper(), "description": get("Value Description"), "parent": get("Parent Value Code").upper(), "row": number})
            group["rows"].append(number)
        return list(groups.values()), problems
    return [], ["No sheet has a “Master Code” header. Download the template to see the layout."]


def bulk_import(connection, name: str, data: bytes, mode: str = "merge", dry_run: bool = True) -> dict:
    """Create or update many masters from a spreadsheet. All or nothing: any error and nothing is saved."""
    import psycopg
    import sheets
    connection.row_factory = dict_row
    groups, problems = _bulk_groups(sheets.read_book(name, data))
    plan: list[dict] = []
    if not groups and not problems:
        problems.append("The file has no master rows.")
    products = connection.execute("SELECT id, name FROM products").fetchall()
    by_name = {row["name"].lower(): row["id"] for row in products} | {row["id"].lower(): row["id"] for row in products}
    file_codes = {group["code"] for group in groups}
    # parents first, so a linked master in the same file exists before its children
    ordered, placed = [], set()
    for _ in range(len(groups) + 1):
        for group in groups:
            if group["code"] not in placed and (not group["parent"] or group["parent"] not in file_codes or group["parent"] in placed):
                ordered.append(group)
                placed.add(group["code"])
    ordered += [group for group in groups if group["code"] not in placed]

    class _DryRun(Exception):
        pass

    try:
        with connection.transaction():
            for group in ordered:
                entry = {"code": group["code"], "name": group["name"], "rows": f"{group['rows'][0]}–{group['rows'][-1]}" if len(group["rows"]) > 1 else str(group["rows"][0]),
                         "action": "", "added": 0, "updated": 0, "removed": 0, "values": len(group["items"]), "errors": []}
                plan.append(entry)
                current = connection.execute(f"SELECT {COLUMNS} FROM aux_masters WHERE code = %s", (group["code"],)).fetchone()
                tags, unknown = [], []
                for tag in [part.strip() for part in group["tags"].split(",") if part.strip()]:
                    (tags.append(by_name[tag.lower()]) if tag.lower() in by_name else unknown.append(tag))
                if unknown:
                    entry["errors"].append(f"Unknown product tag{'s' if len(unknown) > 1 else ''}: {', '.join(unknown)}.")
                parent_id = ""
                if group["parent"]:
                    parent = connection.execute("SELECT id FROM aux_masters WHERE code = %s", (group["parent"],)).fetchone()
                    if parent is None:
                        entry["errors"].append(f"Linked master {group['parent']} does not exist.")
                    else:
                        parent_id = parent["id"]
                taken = {item["code"] for item in group["items"] if item["code"]}
                if current and mode == "merge":
                    taken |= {item["code"] for item in current["items"] or []}
                for item in group["items"]:
                    if not item["code"] and item["description"]:
                        existing = next((old["code"] for old in (current or {}).get("items") or [] if old["description"].lower() == item["description"].lower()), None)
                        item["code"] = existing or suggest_code(item["description"], taken)
                new_items = [{"code": item["code"], "description": item["description"], "parent": item["parent"]} for item in group["items"]]
                if current and mode == "merge":
                    for item in group["items"]:
                        clash = next((old for old in current["items"] or [] if old["description"].lower() == item["description"].lower() and old["code"] != item["code"]), None)
                        if clash:
                            entry["errors"].append(f"Row {item['row']}: “{item['description']}” already exists with code {clash['code']}. Use {clash['code']} or leave Value Code empty.")
                if current:
                    old = {item["code"]: item for item in current["items"] or []}
                    if mode == "replace":
                        items = new_items
                    else:
                        merged = dict(old)
                        for item in new_items:
                            merged[item["code"]] = {**old.get(item["code"], {}), **{k: v for k, v in item.items() if v or k == "parent"}}
                        items = list(merged.values())
                    entry["added"] = sum(1 for item in new_items if item["code"] not in old)
                    entry["updated"] = sum(1 for item in new_items if item["code"] in old and (old[item["code"]]["description"] != item["description"] or (old[item["code"]].get("parent") or "") != item["parent"]))
                    entry["removed"] = sum(1 for code in old if code not in {item["code"] for item in items})
                    payload = {"name": group["name"] or current["name"], "code": group["code"], "description": group["description"] or current["description"],
                               "productIds": tags if group["tags"] else (current["product_ids"] or []), "parentId": parent_id if group["parent"] else (current["parent_id"] or ""),
                               "items": items, "status": (group["status"] or current["status"] or "active").lower()}
                    changed = entry["added"] or entry["updated"] or entry["removed"] or any(
                        payload[key] != value for key, value in (("name", current["name"]), ("description", current["description"]), ("status", current["status"] or "active")))
                    entry["action"] = "update" if changed else "unchanged"
                    if not entry["errors"] and changed:
                        try:
                            with connection.transaction():
                                update_master(connection, current["id"], payload)
                        except MasterError as error:
                            entry["errors"].append(re.sub(r"^Row \d+: ", "", str(error)))
                else:
                    entry["action"], entry["added"] = "create", len(new_items)
                    if not group["name"]:
                        entry["errors"].append("New master: add a Master Name.")
                    if not entry["errors"]:
                        try:
                            with connection.transaction():
                                create_master(connection, {"name": group["name"], "code": group["code"], "description": group["description"], "productIds": tags,
                                                           "parentId": parent_id, "items": new_items, "status": (group["status"] or "active").lower()})
                        except MasterError as error:
                            entry["errors"].append(re.sub(r"^Row \d+: ", "", str(error)))
            if dry_run or problems or any(entry["errors"] for entry in plan):
                raise _DryRun()
    except _DryRun:
        pass
    except psycopg.Error as error:
        problems.append(f"Database error: {error.__class__.__name__}")
    failed = bool(problems or any(entry["errors"] for entry in plan))
    summary = {"create": sum(1 for e in plan if e["action"] == "create"), "update": sum(1 for e in plan if e["action"] == "update"),
               "unchanged": sum(1 for e in plan if e["action"] == "unchanged"), "values": sum(e["added"] + e["updated"] for e in plan)}
    return {"plan": plan, "problems": problems, "summary": summary, "saved": not dry_run and not failed, "ok": not failed, "mode": mode}
