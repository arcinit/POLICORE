"""Rule, flow and rating engine for the API.

Python port of engine.js. Both must give the same answers; check with:
    python3 rule_engine.py --selftest
"""
from __future__ import annotations

import math
import re
from typing import Any

NUMERIC_OPERATORS = {"greater", "greaterEqual", "less", "lessEqual"}


def is_empty(value: Any) -> bool:
    return value is None or value == "" or value is False or (isinstance(value, list) and not value)


def js_string(value: Any) -> str:
    """String(value ?? "") as JavaScript would render it."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, list):
        return ",".join(js_string(item) for item in value)
    return str(value)


def js_number(value: Any) -> float:
    """Number(value) as JavaScript would parse it; NaN when not numeric."""
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    text = js_string(value).strip()
    if text == "":
        return 0.0
    try:
        return float(text)
    except ValueError:
        return math.nan


def _normal(value: Any) -> str:
    return js_string(value).strip().lower()


def compare(actual: Any, operator: str, expected: Any) -> bool:
    if operator == "isEmpty":
        return is_empty(actual)
    if operator == "isNotEmpty":
        return not is_empty(actual)
    if isinstance(actual, list):
        items = [_normal(item) for item in actual]
        wanted = _normal(expected)
        if operator == "notEquals":
            return wanted not in items
        if operator == "in":
            return any(item.strip() in items for item in wanted.split(","))
        return wanted in items
    if operator in NUMERIC_OPERATORS:
        if is_empty(actual):
            return False
        left, right = js_number(actual), js_number(expected)
        if math.isnan(left) or math.isnan(right) or math.isinf(left) or math.isinf(right):
            return False
        return {"greater": left > right, "greaterEqual": left >= right, "less": left < right, "lessEqual": left <= right}[operator]
    left, right = _normal(actual), _normal(expected)
    if operator == "notEquals":
        return left != right
    if operator == "contains":
        return right in left
    if operator == "in":
        return left in [item.strip() for item in right.split(",")]
    return left == right


def match_group(group: dict | None, values: dict) -> bool:
    conditions = [condition for condition in (group or {}).get("conditions") or [] if condition and condition.get("field")]
    if not conditions:
        return True
    results = [compare(values.get(condition["field"]), condition.get("operator", "equals"), condition.get("value")) for condition in conditions]
    return any(results) if (group or {}).get("logic") == "any" else all(results)


def evaluate_rules(rules: list | None, values: dict | None, screen_id: str | None = None, final: bool = False) -> dict:
    working = dict(values or {})
    result: dict[str, Any] = {"matched": [], "trace": [], "factors": 1, "rate": None, "riskStatus": "standard", "blocked": False, "blockMessage": "", "route": "", "setValues": {}, "errors": {}}
    matched_ids: set[str] = set()
    for rule in rules or []:
        entry = {"id": rule.get("id"), "name": rule.get("name")}
        scope = rule.get("scope")
        if not rule.get("enabled"):
            result["trace"].append({**entry, "status": "off"})
            continue
        if not final and screen_id and scope and scope != "any" and scope != screen_id:
            result["trace"].append({**entry, "status": "out_of_scope"})
            continue
        dependency = rule.get("dependency")
        if dependency and dependency not in matched_ids:
            result["trace"].append({**entry, "status": "waiting", "detail": f"Needs {dependency}"})
            continue
        if not match_group(rule, working):
            result["trace"].append({**entry, "status": "no_match"})
            continue
        matched_ids.add(rule.get("id"))
        result["matched"].append(entry)
        result["trace"].append({**entry, "status": "matched"})
        action, value, target = rule.get("action"), rule.get("actionValue"), rule.get("target")
        if action == "multiply":
            factor = js_number(value)
            result["factors"] *= factor if factor and not math.isnan(factor) else 1
        elif action == "setRate":
            rate = js_number(value)
            if not math.isnan(rate) and not math.isinf(rate):
                result["rate"] = rate
        elif action == "setValue" and target:
            working[target] = value
            result["setValues"][target] = value
        elif action == "validate" and not final:
            key = target or ((rule.get("conditions") or [{}])[0].get("field")) or "_form"
            result["errors"][key] = js_string(value) or f"{rule.get('name')} failed"
        elif action == "set":
            result["riskStatus"] = js_string(value) or "standard"
        elif action == "route" and not final:
            result["route"] = js_string(value)
        elif action == "block" and not final:
            result["blocked"] = True
            result["blockMessage"] = js_string(value) or "This application needs a manual review."
    result["values"] = working
    return result


def calculate_premium(rating: dict | None, values: dict, evaluation: dict | None) -> dict:
    config = rating or {}
    insured = js_number(values.get(config.get("valueField")) or 0)
    insured = 0.0 if math.isnan(insured) else insured
    rate = (evaluation or {}).get("rate")
    rate_percent = rate if rate is not None else js_number(config.get("baseRate") or 0)
    factors = (evaluation or {}).get("factors", 1)
    base_premium = (evaluation or {}).get("basePremium")  # from a rating set (Rule & Rating Engine)
    base = float(base_premium) if base_premium is not None else insured * (rate_percent / 100)
    fees = []
    for fee in config.get("fees") or []:
        if fee.get("field") and compare(values.get(fee["field"]), fee.get("operator") or "equals", fee.get("value")):
            amount = js_number(fee.get("amount"))
            fees.append({"label": fee.get("label") or fee["field"], "amount": 0 if math.isnan(amount) else amount})
    fee_total = sum(fee["amount"] for fee in fees)
    premium = max(base * factors + fee_total, js_number(config.get("minimumPremium") or 0))
    return {"insured": insured, "ratePercent": rate_percent, "rateOverridden": rate is not None, "base": base, "factors": factors, "fees": fees, "feeTotal": fee_total, "premium": premium,
            "fromRatingSet": base_premium is not None}


def quote_plans(payload: dict | None) -> dict:
    """Quote every plan of a product for the storefront comparison page. Mirrors quotePlans in engine.js."""
    payload = payload or {}
    rating = payload.get("rating") or {}
    rating_set = payload.get("ratingSet") or None  # outputs of the product's rating set, worked out by the server
    start_values = {**(payload.get("values") or {}), **((rating_set or {}).get("values") or {})}
    evaluation = evaluate_rules(payload.get("rules"), start_values, final=True)
    values = evaluation["values"]
    if rating_set:
        if rating_set.get("RatePercent") is not None:
            evaluation["rate"] = rating_set["RatePercent"]
        if rating_set.get("LoadingFactor") is not None:
            evaluation["factors"] *= rating_set["LoadingFactor"] or 1
        if rating_set.get("BasePremium") is not None:
            evaluation["basePremium"] = rating_set["BasePremium"]
    chosen = set(payload.get("addons") or [])
    addons = [addon for addon in rating.get("addons") or [] if addon and addon.get("id")]
    configured = [plan for plan in payload.get("plans") or [] if plan and plan.get("id")]
    plans = configured or [{"id": "STANDARD", "insurer": payload.get("productName") or "Standard cover", "name": "Standard plan", "factor": 1, "highlights": [], "included": []}]

    def blank(value: Any) -> bool:
        return value is None or value == ""

    def number_or_one(value: Any) -> float:
        number = js_number(value)
        return 1 if math.isnan(number) or number == 0 else number

    results = []
    for plan in plans:
        eligible = match_group(plan.get("eligibleWhen"), values) and (rating_set or {}).get("Decision") != "DECLINE"
        plan_rating = {**rating, "baseRate": rating.get("baseRate") if blank(plan.get("baseRate")) else plan.get("baseRate"), "minimumPremium": rating.get("minimumPremium") if blank(plan.get("minimumPremium")) else plan.get("minimumPremium")}
        factor = number_or_one(plan.get("factor"))
        quote = calculate_premium(plan_rating, values, {**evaluation, "factors": evaluation["factors"] * factor})
        included = list(dict.fromkeys(plan.get("included") or []))
        extras = []
        for addon in addons:
            if addon["id"] in chosen:
                amount = js_number(addon.get("amount"))
                is_included = addon["id"] in included
                extras.append({"id": addon["id"], "label": addon.get("label") or addon["id"], "amount": 0 if is_included or math.isnan(amount) else amount, "included": is_included})
        addon_total = sum(extra["amount"] for extra in extras)
        premium = quote["premium"] + addon_total
        stars = js_number(plan.get("stars"))
        results.append({
            "id": plan["id"], "insurer": plan.get("insurer") or "", "name": plan.get("name") or "", "badge": plan.get("badge") or "",
            "stars": 0 if math.isnan(stars) else stars, "highlights": plan.get("highlights") or [], "included": included, "planFactor": factor,
            "eligible": eligible, "reason": "" if eligible else js_string((rating_set or {}).get("Message") if (rating_set or {}).get("Decision") == "DECLINE" else plan.get("declineMessage") or "Not available for these answers."),
            "quote": quote, "addons": extras, "addonTotal": addon_total, "premium": premium, "monthly": premium / 12,
            "covered": sum(1 for extra in extras if extra["included"]),
        })
    open_plans = [plan for plan in results if plan["eligible"]]
    lowest = None
    best = None
    for plan in open_plans:
        if lowest is None or plan["premium"] < lowest["premium"]:
            lowest = plan
        if best is None or plan["covered"] > best["covered"] or (plan["covered"] == best["covered"] and plan["premium"] < best["premium"]):
            best = plan
    result = {"evaluation": evaluation, "plans": results, "lowestId": lowest["id"] if lowest else None, "bestMatchId": best["id"] if best else None}
    if rating_set:
        result["ratingSet"] = {key: rating_set.get(key) for key in ("setId", "version", "executed", "Decision", "Message", "errors") if rating_set.get(key) is not None}
    return result


def resolve_next_screen(screens: list | None, current_id: str, values: dict, preferred: list) -> str | None:
    screens = screens or []
    ids = [screen.get("id") for screen in screens]
    for candidate in preferred:
        if candidate and candidate != current_id and candidate in ids:
            return candidate
    start = ids.index(current_id) + 1 if current_id in ids else len(ids)
    for screen in screens[start:]:
        if match_group(screen.get("visibleWhen"), values):
            return screen.get("id")
    return None


def flow_next(payload: dict) -> dict:
    screen_id = payload.get("screenId")
    evaluation = evaluate_rules(payload.get("rules"), payload.get("values"), screen_id=screen_id)
    stopped = evaluation["blocked"] or evaluation["errors"]
    next_screen = screen_id if stopped else resolve_next_screen(
        payload.get("screens"), screen_id, evaluation["values"],
        [evaluation["route"], payload.get("apiNextScreenId"), payload.get("configuredNextScreenId")],
    )
    return {"status": 200, "screenId": screen_id, "nextScreenId": next_screen, "evaluation": evaluation}


def _hash(text: str) -> int:
    value = 7
    for character in text:
        value = (value * 31 + ord(character)) & 0xFFFFFFFF
    return value


def mock_api(path: str, params: dict) -> tuple[int, dict]:
    """Stand-in back-office services, matching mockApi() in engine.js."""
    if path.endswith("/mock/vehicle"):
        registration = js_string(params.get("registration")).strip().upper()
        if not registration:
            return 400, {"error": "registration is required"}
        catalogue = [("Toyota", "Corolla", "Sedan"), ("Honda", "Civic", "Hatchback"), ("Ford", "Ranger", "Utility"), ("Hyundai", "i30", "Hatchback"), ("Mazda", "CX-5", "SUV"), ("Tesla", "Model 3", "Sedan")]
        code = _hash(registration)
        make, model, body_type = catalogue[code % len(catalogue)]
        return 200, {"registration": registration, "found": True, "make": make, "model": model, "bodyType": body_type, "year": 2008 + code % 17}
    if path.endswith("/mock/postcode"):
        postcode = js_string(params.get("postcode")).strip()
        if not re.fullmatch(r"\d{4}", postcode):
            return 400, {"error": "postcode must be 4 digits"}
        known = {"2148": ("Blacktown", "NSW", "High"), "2000": ("Sydney", "NSW", "Medium"), "3000": ("Melbourne", "VIC", "Medium"), "4000": ("Brisbane", "QLD", "Low")}
        suburb, state, risk_zone = known.get(postcode, ("Regional area", "NSW", "Low"))
        return 200, {"postcode": postcode, "suburb": suburb, "state": state, "riskZone": risk_zone}
    if path.endswith("/mock/pincode"):
        pincode = js_string(params.get("pincode")).strip()
        if not re.fullmatch(r"\d{6}", pincode):
            return 400, {"error": "pincode must be 6 digits"}
        known = {"400001": ("Mumbai", "Maharashtra", "Tier 1"), "110001": ("New Delhi", "Delhi", "Tier 1"), "560001": ("Bengaluru", "Karnataka", "Tier 1"), "600001": ("Chennai", "Tamil Nadu", "Tier 1"), "411001": ("Pune", "Maharashtra", "Tier 2"), "302001": ("Jaipur", "Rajasthan", "Tier 2")}
        city, state, city_tier = known.get(pincode, ("Other city", "India", "Tier 3"))
        return 200, {"pincode": pincode, "city": city, "state": state, "cityTier": city_tier}
    return 404, {"error": f"No mock service for {path}"}


if __name__ == "__main__":
    import json
    import sys

    if "--selftest" in sys.argv:
        rules = [
            {"id": "R-01", "name": "Age", "enabled": True, "scope": "any", "logic": "all", "conditions": [{"field": "vehicleAge", "operator": "greater", "value": 10}], "action": "multiply", "actionValue": 1.25},
            {"id": "R-02", "name": "2148", "enabled": True, "scope": "any", "logic": "all", "conditions": [{"field": "vehicleAge", "operator": "greaterEqual", "value": 20}, {"field": "postcode", "operator": "equals", "value": "2148"}], "action": "setRate", "actionValue": 0.2},
        ]
        result = evaluate_rules(rules, {"vehicleAge": "22", "postcode": "2148"})
        assert result["factors"] == 1.25 and result["rate"] == 0.2, result
        print(json.dumps(result, indent=2))
        print("selftest ok")
