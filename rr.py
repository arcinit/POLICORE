"""Rule & Rating Engine: decision tables and versioned rule / rating sets.

A rule or rating set is a small program the studio builds without code:

    Definition    business process (Module, e.g. UW), purpose (e.g. Item rating), name, effective date,
                  optional pre-conditions: run the set only when they hold
    Inputs        User Defined Variable  <-  input parameter (a field key of the product, e.g. vehicleAge)
    Formulas      run top to bottom; each sets one variable from an expression or a decision table
                      Loading   = if ( Age > 60 ) then 0.25 elseif ( Age > 45 ) then 0.1 else 0
                      BaseRate  = Mot_BaseRate_DT          (decision-table lookup, keys bound by name)
                      Premium   = roundoff( SumInsured * BaseRate / 100 * ( 1 + Loading ), 2 )
    Outputs       set a target (BasePremium, Decision, Message, or any field key) from a variable

Several versions of a set can exist; each has an effective date. At run time the newest version whose
effective date is on or before the as-of date is used.

Expression language (what the Expression Editor buttons insert):
    numbers 12.5 · text 'MCOM' · + - * / % · == != > >= < <= · && || ! · ( )
    if <cond> then <expr> [elseif <cond> then <expr>]... [else <expr>]
    A name that is not a variable is read as text, so  then MCOM else Plan1  gives 'MCOM'
    (the validator lists these so typos stand out).
    Functions: see FUNCTIONS below (isblank, substring, datediff, roundoff, Minimum, LookUp, ...).

Decision tables: key columns + a value column (or, with one horizontal key, one value column per
horizontal value). Cells may hold * (matches anything). Range lookups (VLOOKUP / HLOOKUP with the
range flag) compare a numeric key: selection "Max" takes the largest key at or below the value
(band start), "Min" the smallest key at or above it (band end).

Spreadsheet layout for import / export matches the back-office tool's export:
    Rule set sheet: Module Id / RuleSet Id / Effective Date / Repeat Rating rows, then Condition,
    Input Parameter, Formula/Decision and Output Parameter blocks, each with its header row.
    Decision table sheet: Decision Table ID / Description / Effective Date / Version No / Y / X rows,
    a header row of key names, then data rows.
"""
from __future__ import annotations

import math
import re
from datetime import date, timedelta
from typing import Any

from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

import sheets

SET_ID = re.compile(r"^[A-Za-z][A-Za-z0-9_\-]{1,59}$")
VARIABLE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,59}$")
CONDITIONS = ["EQ", "NE", "GT", "GE", "LT", "LE", "IN", "NOTIN", "ISBLANK", "ISNOTBLANK"]
CONDITION_SYMBOL = {"=": "EQ", "==": "EQ", "!=": "NE", "<>": "NE", ">": "GT", ">=": "GE", "<": "LT", "<=": "LE"}
DATA_TYPES = ["NUMBER", "STRING", "DATE"]
LOOKUP_TYPES = ["LOOKUP", "VLOOKUP", "HLOOKUP"]
# Output targets the quote understands; any other target is written back into the answers.
OUTPUT_TARGETS = {
    "BasePremium": "Premium before plan factor, fees and add-ons (replaces sum insured x base rate)",
    "RatePercent": "Base rate % used with the sum insured",
    "LoadingFactor": "Multiplies the premium (1.1 = +10%)",
    "Decision": "ACCEPT, REFER or DECLINE",
    "Message": "Reason shown with REFER or DECLINE",
}
SYSTEM_PARAMETERS = [
    ("ProductCode", "Product ID of the product being quoted"),
    ("PlanCode", "Plan being priced"),
    ("QuoteDate", "Today's date"),
]
COLUMNS_SET = "id, version, module, purpose, name, description, effective_date, reason, definition, product_ids, updated_at"
COLUMNS_DT = "id, version, description, effective_date, reason, keys, hkey, hvalues, rows, updated_at"


class RRError(ValueError):
    """A problem the studio user can fix; sent back as 422."""

    def __init__(self, message: str, errors: list | None = None):
        super().__init__(message)
        self.errors = errors or []


class EvalError(ValueError):
    pass


# ---------------------------------------------------------------- values

def is_blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and value.strip() == "")


def to_number(value: Any, strict: bool = True) -> float:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if is_blank(value):
        return 0.0
    try:
        return float(str(value).strip().replace(",", ""))
    except ValueError:
        if strict:
            raise EvalError(f"'{value}' is not a number")
        return math.nan


def is_number(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return True
    if is_blank(value):
        return False
    return not math.isnan(to_number(value, strict=False))


def to_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "Y" if value else "N"
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return f"{value:.10f}".rstrip("0").rstrip(".")
    return str(value)


def truthy(value: Any) -> bool:
    if isinstance(value, str):
        return value.strip().lower() not in ("", "false", "0", "n", "no")
    if isinstance(value, float) and math.isnan(value):
        return False
    return bool(value)


def same(left: Any, right: Any) -> bool:
    if is_blank(left) and is_blank(right):
        return True
    if is_number(left) and is_number(right):
        return abs(to_number(left) - to_number(right)) < 1e-9
    return to_text(left).strip().lower() == to_text(right).strip().lower()


def order(left: Any, right: Any) -> int:
    if is_number(left) and is_number(right):
        a, b = to_number(left), to_number(right)
    else:
        da, db = parse_date(left, strict=False), parse_date(right, strict=False)
        if da and db:
            a, b = da.toordinal(), db.toordinal()
        else:
            a, b = to_text(left).lower(), to_text(right).lower()
    return (a > b) - (a < b)


def parse_date(value: Any, strict: bool = True) -> date | None:
    if isinstance(value, date):
        return value
    text = sheets.excel_date(to_text(value)) if value not in (None, "") else ""
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        if strict:
            raise EvalError(f"'{to_text(value)}' is not a date (use dd/MM/yyyy or yyyy-MM-dd)")
        return None


def _add_months(day: date, months: int) -> date:
    month_index = day.month - 1 + months
    year, month = day.year + month_index // 12, month_index % 12 + 1
    last = (date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)).day
    return date(year, month, min(day.day, last))


def coerce(value: Any, data_type: str) -> Any:
    if is_blank(value):
        return None
    if isinstance(value, list):
        value = value[0] if len(value) == 1 else ",".join(to_text(item) for item in value)
    if data_type == "NUMBER":
        return to_number(value)
    if data_type == "DATE":
        return parse_date(value).isoformat()
    return to_text(value)


# ---------------------------------------------------------------- expression parser

TOKEN = re.compile(r"""\s*(?:
    (?P<num>\d+\.\d*|\.\d+|\d+) |
    (?P<str>'[^']*'|"[^"]*") |
    (?P<op>==|!=|<>|>=|<=|&&|\|\||[-+*/%(),<>!=]) |
    (?P<name>[A-Za-z_][A-Za-z0-9_.]*)
)""", re.VERBOSE)
KEYWORDS = {"if", "then", "elseif", "else", "and", "or", "not"}


def tokenize(text: str) -> list[tuple[str, str]]:
    tokens, position, source = [], 0, str(text or "")
    while position < len(source):
        if source[position:].strip() == "":
            break
        match = TOKEN.match(source, position)
        if not match or match.end() == position:
            raise EvalError(f"Unexpected character '{source[position:].strip()[:1]}' at position {position + 1}")
        kind = match.lastgroup
        value = match.group(kind)
        if kind == "name" and value.lower() in KEYWORDS:
            kind, value = "kw", value.lower()
        tokens.append((kind, value))
        position = match.end()
    # "else if" -> "elseif"
    merged: list[tuple[str, str]] = []
    for token in tokens:
        if token == ("kw", "if") and merged and merged[-1] == ("kw", "else"):
            merged[-1] = ("kw", "elseif")
        else:
            merged.append(token)
    return merged


class Parser:
    def __init__(self, text: str):
        self.tokens = tokenize(text)
        self.index = 0

    def peek(self, offset: int = 0):
        position = self.index + offset
        return self.tokens[position] if position < len(self.tokens) else ("end", "")

    def take(self, kind: str | None = None, value: str | None = None):
        token = self.peek()
        if (kind and token[0] != kind) or (value is not None and token[1] != value):
            wanted = value or kind
            found = token[1] or "the end"
            raise EvalError(f"Expected {wanted} but found {found}")
        self.index += 1
        return token

    def parse(self):
        if not self.tokens:
            raise EvalError("The expression is empty")
        node = self.expression()
        if self.peek()[0] != "end":
            raise EvalError(f"Unexpected '{self.peek()[1]}' — check the brackets and operators")
        return node

    def expression(self):
        if self.peek() == ("kw", "if"):
            return self.conditional()
        return self.logical_or()

    def conditional(self):
        self.take("kw", "if")
        branches = [(self.logical_or(), self.branch())]
        otherwise = None
        while True:
            token = self.peek()
            if token == ("kw", "elseif"):
                self.index += 1
                branches.append((self.logical_or(), self.branch()))
            elif token == ("kw", "else"):
                self.index += 1
                otherwise = self.expression()
                break
            else:
                break
        return ("if", branches, otherwise)

    def branch(self):
        self.take("kw", "then")
        return self.expression()

    def logical_or(self):
        node = self.logical_and()
        while self.peek() in (("op", "||"), ("kw", "or")):
            self.index += 1
            node = ("or", node, self.logical_and())
        return node

    def logical_and(self):
        node = self.comparison()
        while self.peek() in (("op", "&&"), ("kw", "and")):
            self.index += 1
            node = ("and", node, self.comparison())
        return node

    def comparison(self):
        node = self.additive()
        token = self.peek()
        if token[0] == "op" and token[1] in ("==", "!=", "<>", ">", ">=", "<", "<=", "="):
            self.index += 1
            operator = {"=": "==", "<>": "!="}.get(token[1], token[1])
            node = ("cmp", operator, node, self.additive())
        return node

    def additive(self):
        node = self.term()
        while self.peek()[0] == "op" and self.peek()[1] in ("+", "-"):
            operator = self.take()[1]
            node = ("math", operator, node, self.term())
        return node

    def term(self):
        node = self.unary()
        while self.peek()[0] == "op" and self.peek()[1] in ("*", "/", "%"):
            operator = self.take()[1]
            node = ("math", operator, node, self.unary())
        return node

    def unary(self):
        token = self.peek()
        if token == ("op", "-"):
            self.index += 1
            return ("neg", self.unary())
        if token in (("op", "!"), ("kw", "not")):
            self.index += 1
            return ("not", self.unary())
        return self.primary()

    def primary(self):
        kind, value = self.peek()
        if kind == "num":
            self.index += 1
            return ("lit", float(value))
        if kind == "str":
            self.index += 1
            return ("lit", value[1:-1])
        if (kind, value) == ("op", "("):
            self.index += 1
            node = self.expression()
            self.take("op", ")")
            return node
        if (kind, value) == ("kw", "if"):
            return self.conditional()
        if kind == "name":
            self.index += 1
            if self.peek() == ("op", "("):
                self.index += 1
                args = []
                if self.peek() != ("op", ")"):
                    args.append(self.expression())
                    while self.peek() == ("op", ","):
                        self.index += 1
                        args.append(self.expression())
                self.take("op", ")")
                return ("call", value, args)
            return ("var", value)
        raise EvalError(f"Unexpected '{value or 'end of expression'}'")


def parse(text: str):
    return Parser(text).parse()


def names_in(node, found: set | None = None, calls: set | None = None) -> tuple[set, set]:
    """Variable names and function names an expression uses."""
    found = set() if found is None else found
    calls = set() if calls is None else calls
    if not isinstance(node, tuple):
        return found, calls
    kind = node[0]
    if kind == "var":
        found.add(node[1])
    elif kind == "call":
        calls.add(node[1])
        first_is_table = node[1].lower() in TABLE_FUNCTIONS
        for position, arg in enumerate(node[2]):
            if first_is_table and position == 0 and arg[0] == "var":
                continue  # LookUp(Mot_Rate_DT, ...): the table name is not a variable
            names_in(arg, found, calls)
    elif kind == "if":
        for condition, result in node[1]:
            names_in(condition, found, calls)
            names_in(result, found, calls)
        if node[2] is not None:
            names_in(node[2], found, calls)
    else:
        for part in node[1:]:
            if isinstance(part, tuple):
                names_in(part, found, calls)
    return found, calls


# ---------------------------------------------------------------- functions

def _round(value: Any, places: Any = 0, mode: str = "half") -> float:
    number, digits = to_number(value), int(to_number(places))
    factor = 10 ** digits
    if mode == "up":
        return math.ceil(round(number * factor, 9)) / factor
    if mode == "down":
        return math.floor(round(number * factor, 9)) / factor
    scaled = number * factor
    return (math.floor(scaled + 0.5) if scaled >= 0 else -math.floor(-scaled + 0.5)) / factor


def _flatten(args: list) -> list:
    out = []
    for arg in args:
        if isinstance(arg, list):
            out.extend(arg)
        elif isinstance(arg, str) and "," in arg and all(is_number(part) for part in arg.split(",")):
            out.extend(arg.split(","))
        else:
            out.append(arg)
    return [item for item in out if not is_blank(item)]


def _datediff(first: Any, second: Any, unit: Any = "D") -> float:
    a, b = parse_date(first), parse_date(second)
    unit = to_text(unit).upper()[:1] or "D"
    if unit == "D":
        return float((b - a).days)
    months = (b.year - a.year) * 12 + b.month - a.month - (1 if b.day < a.day else 0)
    return float(months if unit == "M" else int(months / 12))


def _adjustdate(day: Any, amount: Any, unit: Any = "D") -> str:
    start, count, unit = parse_date(day), int(to_number(amount)), to_text(unit).upper()[:1] or "D"
    if unit == "D":
        return (start + timedelta(days=count)).isoformat()
    return _add_months(start, count * (12 if unit == "Y" else 1)).isoformat()


def _substring(text: Any, start: Any, length: Any = None) -> str:
    value, begin = to_text(text), int(to_number(start))
    return value[begin:] if length is None else value[begin:begin + int(to_number(length))]


FUNCTIONS: dict[str, tuple[Any, str]] = {
    "isblank": (lambda value: is_blank(value), "isblank(x): true when x is empty"),
    "isnotblank": (lambda value: not is_blank(value), "isnotblank(x): true when x has a value"),
    "substring": (_substring, "substring(text, start, length): part of a text, start counts from 0"),
    "length": (lambda value: float(len(to_text(value))), "Length(text): number of characters"),
    "right": (lambda value, count: to_text(value)[-int(to_number(count)):] if int(to_number(count)) else "", "Right(text, n): last n characters"),
    "indexof": (lambda value, part: float(to_text(value).find(to_text(part))), "indexOf(text, part): position of part, -1 if missing"),
    "converttodate": (lambda value: parse_date(value).isoformat(), "converttodate(text): a date from dd/MM/yyyy or yyyy-MM-dd"),
    "adjustdate": (_adjustdate, "adjustdate(date, n, 'D'|'M'|'Y'): date moved by n days, months or years"),
    "addyear": (lambda day, count: _adjustdate(day, count, "Y"), "AddYear(date, n): date n years later"),
    "eomonth": (lambda day, months=0: (_add_months(parse_date(day).replace(day=1), int(to_number(months)) + 1) - timedelta(days=1)).isoformat(), "EoMonth(date, n): last day of the month n months later"),
    "year": (lambda day: float(parse_date(day).year), "year(date)"),
    "month": (lambda day: float(parse_date(day).month), "month(date)"),
    "datediff": (_datediff, "datediff(from, to, 'D'|'M'|'Y'): whole days, months or years between two dates"),
    "converttobigdecimal": (lambda value: to_number(value), "converttobigdecimal(x): x as a number"),
    "roundoff": (lambda value, places=0: _round(value, places), "roundoff(x, places): round half up"),
    "roundup": (lambda value, places=0: _round(value, places, "up"), "roundUp(x, places)"),
    "rounddown": (lambda value, places=0: _round(value, places, "down"), "roundDown(x, places)"),
    "minimum": (lambda *values: min(to_number(v) for v in _flatten(list(values))) if _flatten(list(values)) else 0.0, "Minimum(a, b, ...)"),
    "maximum": (lambda *values: max(to_number(v) for v in _flatten(list(values))) if _flatten(list(values)) else 0.0, "Maximum(a, b, ...)"),
    "maxvalue": (lambda *values: max(to_number(v) for v in _flatten(list(values))) if _flatten(list(values)) else 0.0, "maxValue(list): largest value"),
    "absolute": (lambda value: abs(to_number(value)), "Absolute(x)"),
    "average": (lambda *values: (sum(to_number(v) for v in _flatten(list(values))) / len(_flatten(list(values)))) if _flatten(list(values)) else 0.0, "Average(a, b, ...)"),
    "avgvalue": (lambda *values: (sum(to_number(v) for v in _flatten(list(values))) / len(_flatten(list(values)))) if _flatten(list(values)) else 0.0, "avgValue(list)"),
    "sum": (lambda *values: float(sum(to_number(v) for v in _flatten(list(values)))), "Sum(a, b, ...)"),
    "sumvalue": (lambda *values: float(sum(to_number(v) for v in _flatten(list(values)))), "sumValue(list)"),
    "power": (lambda base, exponent: to_number(base) ** to_number(exponent), "Power(x, y): x to the power y"),
}
# Need the run context (decision tables, web calls): handled in Evaluator.call
TABLE_FUNCTIONS = {"lookup": "LookUp(DT, key1, key2, ...): value from a decision table, keys in column order",
                   "vlookup": "VlookUp(DT, key1, ..., rangeValue): last key compared as a range (largest at or below)",
                   "hlookup": "HlookUp(DT, columnValue, key1, ...): picks the column by its heading, then the row",
                   "sqlservice": "SQLService(MAP, key1, ..., default): lookup in a decision table / map, default when nothing matches"}
CONTEXT_FUNCTIONS = {"callwebservice": "CallWebService('/api/mock/...'): calls a mock API and returns its JSON value or field"}
FUNCTION_HELP = {**{name: help_text for name, (_, help_text) in FUNCTIONS.items()}, **TABLE_FUNCTIONS, **CONTEXT_FUNCTIONS}
FUNCTION_NAMES = set(FUNCTION_HELP)


# ---------------------------------------------------------------- decision tables

def dt_lookup(table: dict, bound: dict | list, lookup_type: str = "LOOKUP", range_key: str = "",
              selection: str = "Max", default: Any = None, column_value: Any = None) -> Any:
    """Find a value in a decision table.

    bound: {key name: value} (keys bound by name) or [values] (positional, in key order).
    LOOKUP: every key must match (cells with * match anything).
    VLOOKUP with range_key: that key is compared as a number, the others must match.
    HLOOKUP: column_value picks the value column by its heading (exactly, or as a range when range_key == '*h').
    """
    keys = list(table.get("keys") or [])
    rows = table.get("rows") or []
    if isinstance(bound, list):
        bound = {key: bound[index] for index, key in enumerate(keys) if index < len(bound)}
    lower = {name.lower(): value for name, value in bound.items()}
    exact = [index for index, key in enumerate(keys) if key.lower() != (range_key or "").lower()]
    range_index = next((index for index, key in enumerate(keys) if range_key and key.lower() == range_key.lower()), None)
    for index in exact:
        if keys[index].lower() not in lower:
            raise EvalError(f"{table.get('id')}: no value for key {keys[index]}")
    candidates = []
    for row in rows:
        if all(to_text(row[index]).strip() == "*" or same(row[index], lower[keys[index].lower()]) for index in exact if index < len(row)):
            candidates.append(row)
    if range_index is not None and lookup_type in ("VLOOKUP", "HLOOKUP"):
        wanted = to_number(lower.get(keys[range_index].lower()))
        scored = []
        for row in candidates:
            cell = row[range_index] if range_index < len(row) else ""
            if to_text(cell).strip() == "*":
                scored.append((wanted, row))
            elif is_number(cell):
                scored.append((to_number(cell), row))
        if selection == "Min":
            above = [item for item in scored if item[0] >= wanted - 1e-9]
            candidates = [min(above, key=lambda item: item[0])[1]] if above else []
        else:
            below = [item for item in scored if item[0] <= wanted + 1e-9]
            candidates = [max(below, key=lambda item: item[0])[1]] if below else []
    if not candidates:
        if default is None:
            raise EvalError(f"{table.get('id')}: no row matches {', '.join(f'{k}={to_text(v)}' for k, v in bound.items())}")
        return default
    row = candidates[0]
    offset = len(keys)
    hvalues = table.get("hvalues") or []
    if hvalues:
        if column_value is None:
            raise EvalError(f"{table.get('id')} has value columns by {table.get('hkey') or 'heading'}; use HlookUp")
        position = next((index for index, heading in enumerate(hvalues) if same(heading, column_value)), None)
        if position is None and is_number(column_value):
            numeric = [(to_number(h), i) for i, h in enumerate(hvalues) if is_number(h)]
            below = [item for item in numeric if item[0] <= to_number(column_value)]
            position = max(below)[1] if below else None
        if position is None:
            if default is None:
                raise EvalError(f"{table.get('id')}: no column {to_text(column_value)}")
            return default
        cell = row[offset + position] if offset + position < len(row) else ""
    else:
        cell = row[offset] if offset < len(row) else ""
    return to_number(cell) if is_number(cell) else cell


# ---------------------------------------------------------------- evaluation

class Evaluator:
    def __init__(self, variables: dict, tables: dict, mock_api=None):
        self.variables = variables  # name -> value; lookups are case-sensitive first, then case-insensitive
        self.tables = tables        # id (lower) -> table
        self.mock_api = mock_api
        self.literals: set[str] = set()

    def table(self, name: Any) -> dict:
        table = self.tables.get(to_text(name).lower())
        if table is None:
            raise EvalError(f"Decision table {to_text(name)} not found")
        return table

    def has(self, name: str) -> bool:
        return name in self.variables or any(key.lower() == name.lower() for key in self.variables)

    def variable(self, name: str) -> Any:
        if name in self.variables:
            return self.variables[name]
        for key, value in self.variables.items():
            if key.lower() == name.lower():
                return value
        self.literals.add(name)
        return name  # an unknown name is text, e.g. MCOM

    def eval(self, node) -> Any:
        kind = node[0]
        if kind == "lit":
            return node[1]
        if kind == "var":
            return self.variable(node[1])
        if kind == "neg":
            return -to_number(self.eval(node[1]))
        if kind == "not":
            return not truthy(self.eval(node[1]))
        if kind == "and":
            return truthy(self.eval(node[1])) and truthy(self.eval(node[2]))
        if kind == "or":
            return truthy(self.eval(node[1])) or truthy(self.eval(node[2]))
        if kind == "cmp":
            left, right = self.eval(node[2]), self.eval(node[3])
            operator = node[1]
            if operator == "==":
                return same(left, right)
            if operator == "!=":
                return not same(left, right)
            result = order(left, right)
            return {">": result > 0, ">=": result >= 0, "<": result < 0, "<=": result <= 0}[operator]
        if kind == "math":
            left, right = self.eval(node[2]), self.eval(node[3])
            operator = node[1]
            if operator == "+" and ((not is_blank(left) and not is_number(left)) or (not is_blank(right) and not is_number(right))):
                return to_text(left) + to_text(right)
            a, b = to_number(left), to_number(right)
            if operator == "+":
                return a + b
            if operator == "-":
                return a - b
            if operator == "*":
                return a * b
            if b == 0:
                raise EvalError("Division by zero")
            return a / b if operator == "/" else math.fmod(a, b)
        if kind == "if":
            for condition, result in node[1]:
                if truthy(self.eval(condition)):
                    return self.eval(result)
            return self.eval(node[2]) if node[2] is not None else None
        if kind == "call":
            return self.call(node[1], node[2])
        raise EvalError(f"Unknown expression part {kind}")

    def call(self, name: str, arg_nodes: list) -> Any:
        key = name.lower()
        if key in TABLE_FUNCTIONS:
            if not arg_nodes:
                raise EvalError(f"{name} needs a decision table name")
            first = arg_nodes[0]
            table = self.table(first[1] if first[0] == "var" else self.eval(first))
            args = [self.eval(arg) for arg in arg_nodes[1:]]
            if key == "sqlservice":
                default = args.pop() if len(args) > len(table.get("keys") or []) else None
                return dt_lookup(table, args, default=default)
            if key == "hlookup":
                return dt_lookup(table, args[1:], "HLOOKUP", column_value=args[0] if args else None)
            if key == "vlookup":
                keys = table.get("keys") or []
                return dt_lookup(table, args, "VLOOKUP", range_key=keys[len(args) - 1] if args and len(args) <= len(keys) else "")
            return dt_lookup(table, args)
        if key == "callwebservice":
            args = [self.eval(arg) for arg in arg_nodes]
            if not self.mock_api or not args:
                raise EvalError("CallWebService needs an API path")
            path = to_text(args[0])
            status, body = self.mock_api(path.split("?")[0], dict(part.split("=", 1) for part in path.split("?", 1)[1].split("&") if "=" in part) if "?" in path else {})
            if status >= 400:
                raise EvalError(f"CallWebService {path} returned {status}")
            if len(args) > 1 and isinstance(body, dict):
                return body.get(to_text(args[1]))
            return body
        entry = FUNCTIONS.get(key)
        if entry is None:
            raise EvalError(f"Unknown function {name}")
        args = [self.eval(arg) for arg in arg_nodes]
        try:
            return entry[0](*args)
        except TypeError as error:
            raise EvalError(f"{name}: wrong number of values — {entry[1]}") from error


def check_conditions(rows: list, lookup) -> tuple[bool, list]:
    """Pre-condition rows [{field, op, value, logic}] read left to right; logic joins a row to the next."""
    result, detail, joiner = None, [], "AND"
    for row in rows or []:
        if not row.get("field"):
            continue
        actual = lookup(row["field"])
        op = CONDITION_SYMBOL.get(row.get("op"), row.get("op") or "EQ")
        expected = row.get("value")
        if op == "ISBLANK":
            hit = is_blank(actual)
        elif op == "ISNOTBLANK":
            hit = not is_blank(actual)
        elif op in ("IN", "NOTIN"):
            options = [part.strip() for part in to_text(expected).split(",") if part.strip()]
            hit = any(same(actual, option) for option in options)
            hit = hit if op == "IN" else not hit
        elif op == "EQ":
            hit = same(actual, expected)
        elif op == "NE":
            hit = not same(actual, expected)
        else:
            comparison = order(actual, expected) if not is_blank(actual) else -1
            hit = {"GT": comparison > 0, "GE": comparison >= 0, "LT": comparison < 0, "LE": comparison <= 0}.get(op, False)
        detail.append({"field": row["field"], "op": op, "value": expected, "actual": actual, "met": hit})
        result = hit if result is None else (result and hit if joiner == "AND" else result or hit)
        joiner = (row.get("logic") or "AND").upper()
    return (True if result is None else result), detail


def run_set(definition: dict, values: dict, tables: dict, mock_api=None, context: dict | None = None) -> dict:
    """Run one rule / rating set version on the answers. Returns outputs and a step-by-step trace."""
    values = dict(values or {})
    context = context or {}
    variables: dict[str, Any] = {}
    trace, errors = [], []
    system = {"ProductCode": context.get("productId", ""), "PlanCode": context.get("planId", ""), "QuoteDate": date.today().isoformat()}

    def raw(name: str) -> Any:
        if name in values:
            return values[name]
        if name in system:
            return system[name]
        for key, value in values.items():
            if key.lower() == name.lower():
                return value
        return None

    for item in definition.get("inputs") or []:
        name, parameter = item.get("variable"), item.get("parameter")
        if not name:
            continue
        value = raw(f"{parameter}.{item['key']}") if item.get("key") else None
        value = raw(parameter) if value is None else value
        if is_blank(value) and not is_blank(item.get("default")):
            value = item.get("default")
        try:
            variables[name] = coerce(value, item.get("dataType") or "STRING")
            if is_blank(value) and not item.get("ignoreOnFailure", True):
                raise EvalError(f"{parameter} has no value")
            trace.append({"step": "input", "variable": name, "value": variables[name], "from": parameter})
        except EvalError as error:
            variables[name] = None
            errors.append(f"Input {name}: {error}")
            trace.append({"step": "input", "variable": name, "value": None, "from": parameter, "error": str(error)})

    pre = definition.get("preconditions") or {}
    if pre.get("enabled"):
        met, detail = check_conditions(pre.get("rows"), lambda field: variables[field] if field in variables else raw(field))
        trace.append({"step": "precondition", "met": met, "detail": detail})
        if not met:
            return {"executed": False, "reason": "Pre-conditions not met", "outputs": {}, "variables": variables, "trace": trace, "errors": errors, "literals": []}

    evaluator = Evaluator(variables, tables, mock_api)
    for index, formula in enumerate(definition.get("formulas") or []):
        name = formula.get("variable")
        if not name:
            continue
        entry = {"step": "formula", "index": index, "variable": name, "type": formula.get("type") or "EX"}
        condition = formula.get("precondition") or {}
        if condition.get("enabled"):
            met, detail = check_conditions(condition.get("rows"), lambda field: evaluator.variable(field) if field in variables else raw(field))
            if not met:
                variables.setdefault(name, None)
                trace.append({**entry, "skipped": True, "detail": detail, "value": variables[name]})
                continue
        try:
            if (formula.get("type") or "EX") == "DT":
                dt = formula.get("dt") or {}
                table = evaluator.table(dt.get("table") or formula.get("expression"))
                bound = {}
                for key in table.get("keys") or []:
                    if evaluator.has(key):
                        bound[key] = evaluator.variable(key)
                    elif raw(key) is not None:
                        bound[key] = raw(key)
                    else:
                        raise EvalError(f"{table['id']} needs a variable called {key} (add it as an input or formula)")
                default = dt.get("default")
                value = dt_lookup(table, bound, (dt.get("lookupType") or "LOOKUP").upper(), dt.get("rangeKey") or "",
                                  dt.get("selection") or "Max", None if is_blank(default) else default,
                                  evaluator.variable(table["hkey"]) if table.get("hvalues") and table.get("hkey") else None)
                entry["keys"] = {key: to_text(val) for key, val in bound.items()}
            else:
                value = evaluator.eval(parse(formula.get("expression") or ""))
            if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
                raise EvalError("The result is not a number")
            variables[name] = value
            entry["value"] = value
        except (EvalError, RecursionError) as error:
            variables[name] = None
            entry["value"], entry["error"] = None, str(error)
            errors.append(f"{name}: {error}")
        trace.append(entry)

    outputs: dict[str, Any] = {}
    for item in definition.get("outputs") or []:
        target, name = item.get("target"), item.get("variable")
        if not target or not name:
            continue
        key = f"{target}[{item['key']}]" if item.get("key") else target
        value = evaluator.variable(name)
        if item.get("aggregate") and key in outputs:
            value = to_number(outputs[key], strict=False) + to_number(value, strict=False)
        outputs[key] = value
        trace.append({"step": "output", "target": key, "variable": name, "value": value})
    return {"executed": True, "outputs": outputs, "variables": variables, "trace": trace, "errors": errors, "literals": sorted(evaluator.literals)}


# ---------------------------------------------------------------- validation

def _clean_conditions(rows: list, where: str, errors: list, section: str = "definition", owner: int | None = None) -> list:
    clean = []
    for position, row in enumerate(rows or []):
        field = str((row or {}).get("field") or "").strip()
        if not field:
            continue
        op = CONDITION_SYMBOL.get(str(row.get("op") or "EQ"), str(row.get("op") or "EQ").upper())
        if op not in CONDITIONS:
            errors.append({"section": section, "index": owner, "message": f"{where} row {position + 1}: unknown condition {op}."})
        value = str(row.get("value") or "").strip()
        if op not in ("ISBLANK", "ISNOTBLANK") and value == "":
            errors.append({"section": section, "index": owner, "message": f"{where} row {position + 1}: give a value to compare {field} with."})
        logic = str(row.get("logic") or "AND").upper()
        clean.append({"field": field, "op": op, "value": value, "logic": "OR" if logic == "OR" else "AND"})
    return clean


def clean_definition(payload: dict, table_ids: set[str], strict_tables: bool = True) -> tuple[dict, list, list]:
    """Tidy a rule set from the studio. Returns (definition, errors, warnings).
    strict_tables=False (imports): a missing decision table is a warning, so a set can come in before its tables."""
    errors: list[dict] = []
    warnings: list[dict] = []

    def table_missing(label: str, table: str, index: int):
        (err if strict_tables else warn)("formulas", f"{label}: decision table {table} does not exist{'' if strict_tables else ' yet — import it'}.", index)

    def err(section: str, message: str, index: int | None = None):
        errors.append({"section": section, "index": index, "message": message})

    def warn(section: str, message: str, index: int | None = None):
        warnings.append({"section": section, "index": index, "message": message})

    module = str(payload.get("module") or "").strip().upper()
    purpose = str(payload.get("purpose") or "").strip()
    set_id = str(payload.get("id") or "").strip()
    name = str(payload.get("name") or "").strip()
    effective = sheets.excel_date(payload.get("effectiveDate") or "")
    if not module:
        err("definition", "Choose a business process.")
    if not purpose:
        err("definition", "Choose a purpose.")
    if not SET_ID.fullmatch(set_id):
        err("definition", "Rule/Rating Set Id: 2–60 letters, numbers, _ or -, starting with a letter (e.g. VPC_Office_Premium).")
    if not 1 <= len(name) <= 120:
        err("definition", "Give the set a name (up to 120 characters).")
    try:
        date.fromisoformat(effective)
    except ValueError:
        err("definition", "Choose an effective date.")
    repeat = payload.get("repeat") or {}
    pre = payload.get("preconditions") or {}
    pre_rows = _clean_conditions(pre.get("rows"), "Condition for execution", errors)
    if pre.get("enabled") and not pre_rows:
        err("definition", "Add at least one condition, or switch pre-conditions off.")

    defined: dict[str, str] = {}
    inputs = []
    for index, raw in enumerate(payload.get("inputs") or []):
        variable = str((raw or {}).get("variable") or "").strip()
        parameter = str((raw or {}).get("parameter") or "").strip()
        if not variable and not parameter:
            continue
        if not VARIABLE.fullmatch(variable):
            err("inputs", f"Input row {index + 1}: variable name must start with a letter and use letters, numbers or _.", index)
        elif variable.lower() in defined:
            err("inputs", f"Input row {index + 1}: {variable} is defined twice.", index)
        if not parameter:
            err("inputs", f"Input row {index + 1}: choose the input parameter for {variable or 'this variable'}.", index)
        data_type = str(raw.get("dataType") or "STRING").upper()
        if data_type not in DATA_TYPES:
            data_type = "STRING"
        defined[variable.lower()] = "input"
        inputs.append({"variable": variable, "parameter": parameter, "dataType": data_type, "key": str(raw.get("key") or "").strip(),
                       "default": str(raw.get("default") or "").strip(), "ignoreOnFailure": bool(raw.get("ignoreOnFailure", True)),
                       "scope": [str(part) for part in raw.get("scope") or []][:15]})

    formulas, literals = [], set()
    later = {str((raw or {}).get("variable") or "").strip().lower(): index for index, raw in enumerate(payload.get("formulas") or [])}
    for index, raw in enumerate(payload.get("formulas") or []):
        raw = raw or {}
        variable = str(raw.get("variable") or "").strip()
        kind = "DT" if str(raw.get("type") or "EX").upper() == "DT" else "EX"
        expression = str(raw.get("expression") or "").strip()
        label = f"Formula {index + 1}{f' ({variable})' if variable else ''}"
        if not variable and not expression:
            continue
        if not VARIABLE.fullmatch(variable):
            err("formulas", f"{label}: User Defined Variable must start with a letter and use letters, numbers or _.", index)
        elif variable.lower() in defined and defined[variable.lower()] == "input":
            warn("formulas", f"{label}: replaces the input {variable}.", index)
        dt = None
        if kind == "DT":
            source = raw.get("dt") or {}
            table = str(source.get("table") or expression).strip()
            expression = table
            if not table:
                err("formulas", f"{label}: choose a decision table.", index)
            elif table.lower() not in table_ids:
                table_missing(label, table, index)
            lookup_type = str(source.get("lookupType") or "LOOKUP").upper()
            dt = {"table": table, "lookupType": lookup_type if lookup_type in LOOKUP_TYPES else "LOOKUP",
                  "rangeKey": str(source.get("rangeKey") or "").strip(), "selection": "Min" if source.get("selection") == "Min" else "Max",
                  "conditions": [str(item) for item in source.get("conditions") or []][:10], "default": str(source.get("default") or "").strip(),
                  "version": str(source.get("version") or "")}
            if dt["lookupType"] != "LOOKUP" and not dt["rangeKey"]:
                err("formulas", f"{label}: choose the key compared as a range for {dt['lookupType']}.", index)
        elif not expression:
            err("formulas", f"{label}: write the expression.", index)
        else:
            try:
                names, calls = names_in(parse(expression))
                unknown = sorted(call for call in calls if call.lower() not in FUNCTION_NAMES)
                if unknown:
                    err("formulas", f"{label}: unknown function {', '.join(unknown)}.", index)
                for call_node in _table_calls(parse(expression)):
                    if call_node.lower() not in table_ids:
                        table_missing(label, call_node, index)
                for used in sorted(names):
                    if used.lower() in defined:
                        continue
                    if used.lower() in later and later[used.lower()] > index:
                        warn("formulas", f"{label}: {used} is used before it is set (formula {later[used.lower()] + 1}).", index)
                    else:
                        literals.add(used)
            except EvalError as error:
                err("formulas", f"{label}: {error}.", index)
        condition = raw.get("precondition") or {}
        condition_rows = _clean_conditions(condition.get("rows"), f"{label} pre-condition", errors, "formulas", index)
        if condition.get("enabled") and not condition_rows:
            err("formulas", f"{label}: add a pre-condition or untick it.", index)
        if VARIABLE.fullmatch(variable):
            defined[variable.lower()] = "formula"
        formulas.append({"variable": variable, "type": kind, "expression": expression, "dt": dt,
                         "precondition": {"enabled": bool(condition.get("enabled")), "rows": condition_rows}})

    outputs = []
    for index, raw in enumerate(payload.get("outputs") or []):
        target = str((raw or {}).get("target") or "").strip()
        variable = str((raw or {}).get("variable") or "").strip()
        if not target and not variable:
            continue
        if not target:
            err("outputs", f"Output row {index + 1}: choose what to set.", index)
        if not variable:
            err("outputs", f"Output row {index + 1}: choose the variable that gives the value.", index)
        elif variable.lower() not in defined:
            err("outputs", f"Output row {index + 1}: {variable} is not an input or formula variable.", index)
        outputs.append({"target": target, "variable": variable, "key": str(raw.get("key") or "").strip(),
                        "aggregate": bool(raw.get("aggregate")), "scope": [str(part) for part in raw.get("scope") or []][:15]})
    if not formulas and not outputs:
        err("formulas", "Add at least one formula.")
    if literals:
        warn("formulas", f"Read as text (not variables): {', '.join(sorted(literals)[:12])}{' …' if len(literals) > 12 else ''}. Quote them ('MCOM') or add an input if they should be variables.")
    definition = {
        "module": module, "purpose": purpose, "id": set_id, "name": name, "description": str(payload.get("description") or "").strip()[:300],
        "effectiveDate": effective, "reason": str(payload.get("reason") or "").strip()[:200],
        "repeat": {"enabled": bool(repeat.get("enabled")), "on": str(repeat.get("on") or "").strip()},
        "preconditions": {"enabled": bool(pre.get("enabled")), "rows": pre_rows},
        "inputs": inputs, "formulas": formulas, "outputs": outputs,
        "productIds": [str(item) for item in payload.get("productIds") or []][:50],
    }
    return definition, errors, warnings


def _table_calls(node, found: list | None = None) -> list:
    """Decision-table names used through LookUp / VlookUp / HlookUp / SQLService calls."""
    found = [] if found is None else found
    if isinstance(node, tuple) and node and isinstance(node[0], str):
        if node[0] == "call" and node[1].lower() in TABLE_FUNCTIONS and node[2] and node[2][0][0] in ("var", "lit"):
            found.append(to_text(node[2][0][1]))
        children = node[1:]
    elif isinstance(node, (tuple, list)):
        children = node
    else:
        return found
    for child in children:
        if isinstance(child, (tuple, list)):
            _table_calls(child, found)
    return found


# ---------------------------------------------------------------- storage

def ensure_tables(connection) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS rr_decision_tables (
            id TEXT NOT NULL,
            version INTEGER NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            effective_date DATE NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            keys JSONB NOT NULL DEFAULT '[]'::jsonb,
            hkey TEXT NOT NULL DEFAULT '',
            hvalues JSONB NOT NULL DEFAULT '[]'::jsonb,
            rows JSONB NOT NULL DEFAULT '[]'::jsonb,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (id, version)
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS rr_rule_sets (
            id TEXT NOT NULL,
            version INTEGER NOT NULL,
            module TEXT NOT NULL,
            purpose TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            effective_date DATE NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            definition JSONB NOT NULL,
            product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (id, version)
        )
        """
    )


def _dt_row(row: dict, with_rows: bool = True) -> dict:
    result = {"id": row["id"], "version": row["version"], "description": row["description"], "effectiveDate": row["effective_date"].isoformat(),
              "reason": row["reason"], "keys": row["keys"] or [], "hkey": row["hkey"] or "", "hvalues": row["hvalues"] or [],
              "rowCount": len(row["rows"] or []), "updatedAt": row["updated_at"].isoformat()}
    if with_rows:
        result["rows"] = row["rows"] or []
    return result


def _set_row(row: dict) -> dict:
    definition = row["definition"] or {}
    return {**definition, "id": row["id"], "version": row["version"], "module": row["module"], "purpose": row["purpose"], "name": row["name"],
            "description": row["description"], "effectiveDate": row["effective_date"].isoformat(), "reason": row["reason"],
            "productIds": row["product_ids"] or [], "updatedAt": row["updated_at"].isoformat()}


def list_tables(connection) -> list[dict]:
    connection.row_factory = dict_row
    rows = connection.execute(f"SELECT id, version, description, effective_date, reason, keys, hkey, hvalues, jsonb_array_length(rows) AS row_count, updated_at FROM rr_decision_tables ORDER BY lower(id), version DESC").fetchall()
    used = table_use(connection)
    return [{"id": row["id"], "version": row["version"], "description": row["description"], "effectiveDate": row["effective_date"].isoformat(),
             "reason": row["reason"], "keys": row["keys"] or [], "hkey": row["hkey"] or "", "hvalues": row["hvalues"] or [],
             "rowCount": row["row_count"], "updatedAt": row["updated_at"].isoformat(), "usedBy": used.get(row["id"].lower(), [])} for row in rows]


def get_table(connection, table_id: str, version: int | None = None) -> dict:
    connection.row_factory = dict_row
    if version is None:
        row = connection.execute(f"SELECT {COLUMNS_DT} FROM rr_decision_tables WHERE lower(id) = lower(%s) ORDER BY version DESC LIMIT 1", (table_id,)).fetchone()
    else:
        row = connection.execute(f"SELECT {COLUMNS_DT} FROM rr_decision_tables WHERE lower(id) = lower(%s) AND version = %s", (table_id, version)).fetchone()
    if row is None:
        raise LookupError("Decision table not found")
    return _dt_row(row)


def table_use(connection) -> dict[str, list]:
    """{table id (lower): ["SET_ID v3", ...]} rule sets that use each decision table."""
    connection.row_factory = dict_row
    used: dict[str, list] = {}
    for row in connection.execute("SELECT id, version, definition FROM rr_rule_sets").fetchall():
        names = set()
        for formula in (row["definition"] or {}).get("formulas") or []:
            if formula.get("type") == "DT" and (formula.get("dt") or {}).get("table"):
                names.add(formula["dt"]["table"].lower())
            elif formula.get("expression"):
                try:
                    names.update(name.lower() for name in _table_calls(parse(formula["expression"])))
                except EvalError:
                    pass
        for name in names:
            used.setdefault(name, []).append(f"{row['id']} v{row['version']}")
    return used


def clean_table(payload: dict) -> dict:
    errors = []
    table_id = str(payload.get("id") or "").strip()
    if not SET_ID.fullmatch(table_id):
        errors.append("Decision Table ID: 2–60 letters, numbers, _ or -, starting with a letter (e.g. Mot_BaseRate_DT).")
    effective = sheets.excel_date(payload.get("effectiveDate") or "")
    try:
        date.fromisoformat(effective)
    except ValueError:
        errors.append("Choose an effective date.")
    keys = [str(key).strip() for key in payload.get("keys") or [] if str(key).strip()]
    if not keys:
        errors.append("Add at least one key column.")
    if len({key.lower() for key in keys}) != len(keys):
        errors.append("Key column names must be different.")
    if any(not VARIABLE.fullmatch(key) for key in keys):
        errors.append("Key column names are variable names: letters, numbers or _, starting with a letter.")
    hvalues = [str(value).strip() for value in payload.get("hvalues") or [] if str(value).strip()]
    width = len(keys) + max(1, len(hvalues))
    rows = []
    for index, raw in enumerate(payload.get("rows") or []):
        cells = [str(cell if cell is not None else "").strip() for cell in (raw or [])][:width]
        if not any(cells):
            continue
        cells += [""] * (width - len(cells))
        if any(cell == "" for cell in cells[:len(keys)]):
            errors.append(f"Row {index + 1}: fill every key (use * to match anything).")
        rows.append(cells)
        if len(errors) > 6:
            break
    if not rows:
        errors.append("Add at least one row.")
    if errors:
        raise RRError(errors[0], [{"section": "table", "index": None, "message": message} for message in errors])
    return {"id": table_id, "description": str(payload.get("description") or "").strip()[:200], "effectiveDate": effective,
            "reason": str(payload.get("reason") or "").strip()[:200], "keys": keys, "hkey": str(payload.get("hkey") or "").strip(),
            "hvalues": hvalues, "rows": rows}


def save_table(connection, payload: dict, version: int | None = None, new_version: bool = False) -> dict:
    """Create a table (version 0), update a version, or (new_version) save as the next version."""
    connection.row_factory = dict_row
    data = clean_table(payload)
    existing = connection.execute("SELECT id, max(version) AS top FROM rr_decision_tables WHERE lower(id) = lower(%s) GROUP BY id", (data["id"],)).fetchone()
    if version is None or new_version:
        if existing and not new_version:
            raise RRError(f"A decision table {existing['id']} already exists. Open it and save a new version instead.")
        if existing:
            data["id"] = existing["id"]
        version = (existing["top"] + 1) if existing else 0
        connection.execute(
            "INSERT INTO rr_decision_tables (id, version, description, effective_date, reason, keys, hkey, hvalues, rows) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (data["id"], version, data["description"], data["effectiveDate"], data["reason"], Jsonb(data["keys"]), data["hkey"], Jsonb(data["hvalues"]), Jsonb(data["rows"])))
    else:
        updated = connection.execute(
            "UPDATE rr_decision_tables SET description = %s, effective_date = %s, reason = %s, keys = %s, hkey = %s, hvalues = %s, rows = %s, updated_at = NOW() WHERE lower(id) = lower(%s) AND version = %s",
            (data["description"], data["effectiveDate"], data["reason"], Jsonb(data["keys"]), data["hkey"], Jsonb(data["hvalues"]), Jsonb(data["rows"]), data["id"], version)).rowcount
        if not updated:
            raise LookupError("Decision table not found")
    return {"id": data["id"], "version": version}


def delete_table(connection, table_id: str, version: int) -> dict:
    connection.row_factory = dict_row
    versions = connection.execute("SELECT count(*) AS n FROM rr_decision_tables WHERE lower(id) = lower(%s)", (table_id,)).fetchone()["n"]
    if versions <= 1:
        users = table_use(connection).get(table_id.lower(), [])
        if users:
            raise RRError(f"{table_id} is used by {', '.join(users[:4])}. Change those formulas first.")
    deleted = connection.execute("DELETE FROM rr_decision_tables WHERE lower(id) = lower(%s) AND version = %s", (table_id, version)).rowcount
    if not deleted:
        raise LookupError("Decision table not found")
    return {"deleted": table_id, "version": version}


def table_index(connection, as_of: str | None = None) -> dict[str, dict]:
    """Every decision table's version in force on the as-of date (newest effective on or before it)."""
    connection.row_factory = dict_row
    as_of = as_of or date.today().isoformat()
    rows = connection.execute(
        f"""SELECT DISTINCT ON (lower(id)) {COLUMNS_DT} FROM rr_decision_tables
            ORDER BY lower(id), (effective_date <= %s) DESC, effective_date DESC, version DESC""", (as_of,)).fetchall()
    return {row["id"].lower(): _dt_row(row) for row in rows}


def table_ids(connection) -> set[str]:
    connection.row_factory = dict_row
    return {row["id"].lower() for row in connection.execute("SELECT DISTINCT id FROM rr_decision_tables").fetchall()}


def list_sets(connection) -> list[dict]:
    connection.row_factory = dict_row
    rows = connection.execute(f"SELECT {COLUMNS_SET} FROM rr_rule_sets ORDER BY lower(id), version DESC").fetchall()
    used = set_use(connection)
    result = []
    for row in rows:
        item = _set_row(row)
        definition = row["definition"] or {}
        result.append({key: item[key] for key in ("id", "version", "module", "purpose", "name", "description", "effectiveDate", "reason", "productIds", "updatedAt")}
                      | {"counts": {"conditions": len((definition.get("preconditions") or {}).get("rows") or []), "inputs": len(definition.get("inputs") or []),
                                    "formulas": len(definition.get("formulas") or []), "outputs": len(definition.get("outputs") or [])},
                         "usedBy": used.get(row["id"].lower(), [])})
    return result


def set_use(connection) -> dict[str, list]:
    """{set id (lower): [{productId, productName}]} products whose rating uses each set."""
    connection.row_factory = dict_row
    used: dict[str, list] = {}
    for row in connection.execute("SELECT id, name, configuration->'rating'->>'ruleSetId' AS set_id FROM products").fetchall():
        if row["set_id"]:
            used.setdefault(row["set_id"].lower(), []).append({"productId": row["id"], "productName": row["name"]})
    return used


def get_set(connection, set_id: str, version: int | None = None) -> dict:
    connection.row_factory = dict_row
    if version is None:
        row = connection.execute(f"SELECT {COLUMNS_SET} FROM rr_rule_sets WHERE lower(id) = lower(%s) ORDER BY version DESC LIMIT 1", (set_id,)).fetchone()
    else:
        row = connection.execute(f"SELECT {COLUMNS_SET} FROM rr_rule_sets WHERE lower(id) = lower(%s) AND version = %s", (set_id, version)).fetchone()
    if row is None:
        raise LookupError("Rule / rating set not found")
    return _set_row(row)


def active_set(connection, set_id: str, as_of: str | None = None) -> dict | None:
    connection.row_factory = dict_row
    row = connection.execute(
        f"""SELECT {COLUMNS_SET} FROM rr_rule_sets WHERE lower(id) = lower(%s)
            ORDER BY (effective_date <= %s) DESC, effective_date DESC, version DESC LIMIT 1""", (set_id, as_of or date.today().isoformat())).fetchone()
    return _set_row(row) if row else None


def validate(connection, payload: dict) -> dict:
    definition, errors, warnings = clean_definition(payload, table_ids(connection))
    return {"definition": definition, "errors": errors, "warnings": warnings}


def save_set(connection, payload: dict, version: int | None = None, new_version: bool = False) -> dict:
    connection.row_factory = dict_row
    definition, errors, warnings = clean_definition(payload, table_ids(connection))
    if errors:
        raise RRError("Please correct the error(s).", errors)
    existing = connection.execute("SELECT id, max(version) AS top FROM rr_rule_sets WHERE lower(id) = lower(%s) GROUP BY id", (definition["id"],)).fetchone()
    body = {key: definition[key] for key in ("repeat", "preconditions", "inputs", "formulas", "outputs")}
    if version is None or new_version:
        if existing and not new_version:
            raise RRError(f"A set with Id {existing['id']} already exists. Open it and create a new version instead.",
                          [{"section": "definition", "index": None, "message": f"Id {existing['id']} is taken."}])
        if existing:
            definition["id"] = existing["id"]
        version = (existing["top"] + 1) if existing else 1
        connection.execute(
            "INSERT INTO rr_rule_sets (id, version, module, purpose, name, description, effective_date, reason, definition, product_ids) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (definition["id"], version, definition["module"], definition["purpose"], definition["name"], definition["description"],
             definition["effectiveDate"], definition["reason"], Jsonb(body), Jsonb(definition["productIds"])))
    else:
        updated = connection.execute(
            "UPDATE rr_rule_sets SET module = %s, purpose = %s, name = %s, description = %s, effective_date = %s, reason = %s, definition = %s, product_ids = %s, updated_at = NOW() WHERE lower(id) = lower(%s) AND version = %s",
            (definition["module"], definition["purpose"], definition["name"], definition["description"], definition["effectiveDate"],
             definition["reason"], Jsonb(body), Jsonb(definition["productIds"]), definition["id"], version)).rowcount
        if not updated:
            raise LookupError("Rule / rating set not found")
    return {"id": definition["id"], "version": version, "warnings": warnings}


def copy_set(connection, set_id: str, version: int, new_id: str) -> dict:
    source = get_set(connection, set_id, version)
    return save_set(connection, {**source, "id": new_id, "name": f"{source['name']} (copy)" if new_id.lower() == set_id.lower() else source["name"]})


def delete_set(connection, set_id: str, version: int) -> dict:
    connection.row_factory = dict_row
    versions = connection.execute("SELECT count(*) AS n FROM rr_rule_sets WHERE lower(id) = lower(%s)", (set_id,)).fetchone()["n"]
    if versions <= 1:
        users = set_use(connection).get(set_id.lower(), [])
        if users:
            raise RRError(f"{', '.join(user['productName'] for user in users)} price{'s' if len(users) == 1 else ''} with this set. Choose another rating set there first.")
    deleted = connection.execute("DELETE FROM rr_rule_sets WHERE lower(id) = lower(%s) AND version = %s", (set_id, version)).rowcount
    if not deleted:
        raise LookupError("Rule / rating set not found")
    return {"deleted": set_id, "version": version}


def test_run(connection, payload: dict, mock_api=None) -> dict:
    """Run a set (saved, or the unsaved one from the editor) on sample answers."""
    definition = payload.get("definition")
    if not isinstance(definition, dict):
        definition = get_set(connection, str(payload.get("id") or ""), payload.get("version"))
    clean, errors, warnings = clean_definition(definition, table_ids(connection))
    if errors:
        return {"executed": False, "errors": [error["message"] for error in errors], "warnings": warnings, "trace": [], "outputs": {}}
    values = payload.get("values") if isinstance(payload.get("values"), dict) else {}
    result = run_set(clean, values, table_index(connection, payload.get("asOf")), mock_api, payload.get("context") or {})
    result["warnings"] = warnings
    return result


def parameters(connection) -> list[dict]:
    """Input parameters a set can read: every field key of every product, plus system values."""
    connection.row_factory = dict_row
    found: dict[str, dict] = {}
    for row in connection.execute("SELECT id, name, configuration FROM products ORDER BY name").fetchall():
        for screen in (row["configuration"] or {}).get("screens") or []:
            for field in screen.get("fields") or []:
                key = field.get("id")
                if not key:
                    continue
                entry = found.setdefault(key, {"code": key, "description": field.get("label") or key, "type": field.get("type") or "", "products": []})
                if row["name"] not in entry["products"]:
                    entry["products"].append(row["name"])
    system = [{"code": code, "description": text, "type": "System", "products": []} for code, text in SYSTEM_PARAMETERS]
    return system + sorted(found.values(), key=lambda item: item["code"].lower())


# ---------------------------------------------------------------- quote integration

def rate_product(connection, configuration: dict, values: dict, product_id: str = "", mock_api=None) -> dict | None:
    """Run the product's rating set (configuration.rating.ruleSetId) and translate its outputs for the quote."""
    set_id = ((configuration or {}).get("rating") or {}).get("ruleSetId")
    if not set_id:
        return None
    chosen = active_set(connection, set_id)
    if chosen is None:
        return {"setId": set_id, "error": f"Rating set {set_id} not found", "outputs": {}}
    result = run_set(chosen, values, table_index(connection), mock_api, {"productId": product_id})
    outputs = result.get("outputs") or {}
    summary = {"setId": chosen["id"], "version": chosen["version"], "executed": result["executed"], "outputs": outputs, "errors": result["errors"][:5]}
    for key in ("BasePremium", "RatePercent", "LoadingFactor"):
        if key in outputs and is_number(outputs[key]):
            summary[key] = to_number(outputs[key])
    decision = to_text(outputs.get("Decision")).strip().upper()
    if decision in ("DECLINE", "REFER", "ACCEPT"):
        summary["Decision"] = decision
        if decision != "ACCEPT":
            summary["Message"] = to_text(outputs.get("Message")) or ("Not available for these answers." if decision == "DECLINE" else "Needs a manual review.")
    summary["values"] = {key: value for key, value in outputs.items() if key not in OUTPUT_TARGETS and "[" not in key}
    return summary


# ---------------------------------------------------------------- import / export

def _iteration(scope: list) -> list:
    """Back-office iteration columns: No of Iteration + (Label, Condition Type, Condition Value) x 5."""
    parts = [str(part) for part in scope or []]
    return [len(parts) // 3] + parts if parts else [0]


def export_sets(connection, keys: list[tuple[str, int]]) -> tuple[str, bytes]:
    chosen = [get_set(connection, set_id, version) for set_id, version in keys]
    if not chosen:
        raise RRError("Select at least one version to export.")
    meta = [["Module Id", "Project Id", "Field Name", "Field Class", "Field Tag", "Is Repeatable", "No of Iteration", "Iteration Label1", "Iteration Label2", "Iteration Label3"]]
    for item in parameters(connection):
        meta.append([chosen[0]["module"], chosen[0]["purpose"], item["code"], "SYSTEM" if item["type"] == "System" else "FIELD", item["description"], 1, 0])
    books = [("Metadata Details", meta)]
    bold = {"Metadata Details": {0}}
    iteration_head = ["No of Iteration"] + [f"Iteration {part}{n}" for n in range(1, 6) for part in ("Label", "Condition Type", "Condition Value")]
    for entry in chosen:
        pre = entry.get("preconditions") or {}
        conditions = [[row["field"], row["op"], row["value"], row.get("logic", ""), 0] for row in pre.get("rows") or []] if pre.get("enabled") else []
        inputs = [[item["variable"], item["parameter"], "Y" if item.get("ignoreOnFailure", True) else "N", item.get("dataType") or "STRING", *_iteration(item.get("scope") or ([] if not item.get("key") else ["Item", "Key", item["key"]]))] for item in entry.get("inputs") or []]
        formulas = []
        for item in entry.get("formulas") or []:
            if item.get("type") == "DT":
                dt = item.get("dt") or {}
                formulas.append([item["variable"], dt.get("table") or item.get("expression"), "DT", dt.get("version") or 0, dt.get("default") or "",
                                 dt.get("lookupType") or "LOOKUP", 1 if dt.get("lookupType") == "HLOOKUP" else 0, 1 if dt.get("lookupType") == "VLOOKUP" else 0,
                                 "", "", dt.get("rangeKey") or ",".join(dt.get("conditions") or []), dt.get("selection") or ""])
            else:
                formulas.append([item["variable"], item.get("expression") or "", "EX"])
        outputs = [[item["target"], item["variable"], "", "Y" if item.get("aggregate") else "", *_iteration(item.get("scope") or ([] if not item.get("key") else ["Coverage", "Key", item["key"]]))] for item in entry.get("outputs") or []]
        rows: list[list] = [["Module Id", entry["module"], "Project Id", entry["purpose"], "Project Type", "VO"],
                            ["RuleSet Id", entry["id"], "Rule Set Name", entry["name"]],
                            ["Effective Date", entry["effectiveDate"], "Version Number", entry["version"]],
                            ["Repeat Rating", 1 if (entry.get("repeat") or {}).get("enabled") else 0, "Repeat On", (entry.get("repeat") or {}).get("on") or ""],
                            [], None, None, None, None, []]
        cond_start = len(rows) + 2
        rows.append(["Condition Field", "Condition", "Value", "Logical Condition"] + iteration_head)
        rows += conditions
        cond_end = len(rows)
        rows.append([])
        in_start = len(rows) + 2
        rows.append(["User Defined Variable", "Input Parameter", "Ignore On Failure", "DataType"] + iteration_head)
        rows += inputs
        in_end = len(rows)
        rows.append([])
        fx_start = len(rows) + 2
        rows.append(["User Defined Variable", "Expression/DT", "Formula Type", "Version Number", "DefaultValue", "LookUpType", "HRangeFlag", "VRangeFlag", "HLookUpBy", "RowNo", "VlookUpCondition", "LookUpValueSelection"])
        rows += formulas
        fx_end = len(rows)
        rows.append([])
        out_start = len(rows) + 2
        rows.append(["Output Parameter", "User Defined Variable", "Aggregate_On", "Aggregate"] + iteration_head)
        rows += outputs
        out_end = len(rows)
        rows[5] = ["Condition Range", f"A{cond_start}::A{max(cond_start, cond_end)}", "Y" if pre.get("enabled") else "N"]
        rows[6] = ["Input Parameter Range", f"A{in_start}::A{max(in_start, in_end)}"]
        rows[7] = ["Formula/Decision Range", f"A{fx_start}::A{max(fx_start, fx_end)}"]
        rows[8] = ["Output Parameter Range", f"A{out_start}::A{max(out_start, out_end)}"]
        sheet_name = entry["id"] if len(chosen) == 1 or [c["id"] for c in chosen].count(entry["id"]) == 1 else f"{entry['id']}_{entry['version']}"
        books.append((sheet_name, rows))
        bold[sheet_name[:31]] = {cond_start - 2, in_start - 2, fx_start - 2, out_start - 2}
    first = chosen[0]
    return f"{first['module']}-{first['purpose']}.xlsx", sheets.write_xlsx(books, bold)


def _block(rows: list[list[str]], header: tuple[str, str]) -> list[list[str]]:
    start = next((index for index, row in enumerate(rows) if len(row) > 1 and row[0].strip().lower() == header[0].lower() and row[1].strip().lower() == header[1].lower()), None)
    if start is None:
        return []
    block = []
    for row in rows[start + 1:]:
        if not row or not any(cell.strip() for cell in row):
            break
        block.append([cell.strip() for cell in row])
    return block


def _scope(row: list[str], start: int) -> list[str]:
    try:
        count = int(float(row[start])) if len(row) > start and row[start] else 0
    except ValueError:
        count = 0
    return [cell for cell in row[start + 1:start + 1 + count * 3]]


def _key_of(scope: list[str]) -> str:
    for position in range(0, len(scope) - 2, 3):
        if scope[position + 1].lower() == "key":
            return scope[position + 2]
    return ""


def parse_set_sheet(rows: list[list[str]]) -> dict | None:
    cell = lambda r, c: rows[r][c].strip() if r < len(rows) and c < len(rows[r]) else ""
    if cell(1, 0).lower() != "ruleset id":
        return None
    definition: dict = {"module": cell(0, 1), "purpose": cell(0, 3), "id": cell(1, 1), "name": cell(1, 3) or cell(1, 1),
                        "effectiveDate": sheets.excel_date(cell(2, 1)), "repeat": {"enabled": cell(3, 1) in ("1", "Y"), "on": cell(3, 3)}}
    try:
        definition["version"] = int(float(cell(2, 3) or 0))
    except ValueError:
        definition["version"] = 0
    conditions = _block(rows, ("Condition Field", "Condition"))
    flag = next((row[2] for row in rows[:10] if row and row[0].strip().lower() == "condition range" and len(row) > 2), "")
    definition["preconditions"] = {"enabled": bool(conditions) and flag.upper() != "N",
                                   "rows": [{"field": row[0], "op": row[1].upper() if len(row) > 1 else "EQ", "value": row[2] if len(row) > 2 else "", "logic": (row[3] if len(row) > 3 else "") or "AND"} for row in conditions]}
    definition["inputs"] = [{"variable": row[0], "parameter": row[1] if len(row) > 1 else "", "ignoreOnFailure": (row[2] if len(row) > 2 else "Y").upper() != "N",
                             "dataType": (row[3] if len(row) > 3 else "STRING").upper() or "STRING", "scope": _scope(row, 4), "key": _key_of(_scope(row, 4))}
                            for row in _block(rows, ("User Defined Variable", "Input Parameter"))]
    formulas = []
    for row in _block(rows, ("User Defined Variable", "Expression/DT")):
        padded = row + [""] * (12 - len(row))
        if padded[2].upper() == "DT":
            lookup = padded[5].upper() or "LOOKUP"
            if lookup == "VLOOKUP" and padded[7] not in ("1", "True", "TRUE"):
                lookup = "LOOKUP"  # no range flag: an exact lookup
            if lookup == "HLOOKUP" and padded[6] not in ("1", "True", "TRUE"):
                lookup = "LOOKUP"
            formulas.append({"variable": padded[0], "type": "DT", "expression": padded[1],
                             "dt": {"table": padded[1], "version": padded[3], "default": padded[4], "lookupType": lookup if lookup in LOOKUP_TYPES else "LOOKUP",
                                    "rangeKey": padded[10].split(",")[0] if lookup != "LOOKUP" else "", "conditions": [part for part in padded[10].split(",") if part] if lookup == "LOOKUP" else [],
                                    "selection": "Min" if padded[11] == "Min" else "Max"}})
        else:
            formulas.append({"variable": padded[0], "type": "EX", "expression": padded[1]})
    definition["formulas"] = formulas
    definition["outputs"] = [{"target": row[0], "variable": row[1] if len(row) > 1 else "", "aggregate": (row[3] if len(row) > 3 else "").upper() == "Y",
                              "scope": _scope(row, 4), "key": _key_of(_scope(row, 4))} for row in _block(rows, ("Output Parameter", "User Defined Variable"))]
    return definition


def parse_table_sheet(rows: list[list[str]]) -> dict | None:
    cell = lambda r, c: rows[r][c].strip() if r < len(rows) and c < len(rows[r]) else ""
    if cell(0, 0).lower() != "decision table id":
        return None
    try:
        y_count, x_count = int(float(cell(4, 1) or 1)), int(float(cell(5, 1) or 0))
        version = int(float(cell(3, 1) or 0))
    except ValueError as error:
        raise RRError(f"{cell(0, 1)}: Y / X / Version No must be numbers.") from error
    header = [value.strip() for value in rows[6]] if len(rows) > 6 else []
    keys = [re.sub(r"[^A-Za-z0-9_]", "_", name) or f"Key{index + 1}" for index, name in enumerate(header[:y_count])]
    hvalues = [value for value in header[y_count:] if value] if x_count else []
    width = y_count + max(1, len(hvalues))
    data = []
    for row in rows[7:]:
        cells = [value.strip() for value in row][:width]
        if not any(cells):
            continue
        data.append(cells + [""] * (width - len(cells)))
    return {"id": cell(0, 1), "description": cell(1, 1), "effectiveDate": sheets.excel_date(cell(2, 1)), "version": version,
            "keys": keys, "hkey": "Column" if hvalues else "", "hvalues": hvalues, "rows": data}


def import_book(connection, name: str, data: bytes) -> dict:
    """Import rule sets and decision tables from a workbook. Existing ids get a new version."""
    book = sheets.read_book(name, data)
    sets, tables, skipped = [], [], []
    for sheet_name, rows in book:
        table = parse_table_sheet(rows)
        if table:
            tables.append(table)
            continue
        definition = parse_set_sheet(rows)
        if definition:
            sets.append({**definition, "_sheet": sheet_name})
        elif sheet_name.lower() != "metadata details":
            skipped.append(sheet_name)
    if not sets and not tables:
        raise RRError("No rule set or decision table found. The first rows must start with “Module Id / RuleSet Id” (rule set) or “Decision Table ID” (decision table).")
    result = {"tables": [], "sets": [], "skipped": skipped, "warnings": []}
    for table in tables:
        connection.row_factory = dict_row
        exists = connection.execute("SELECT 1 FROM rr_decision_tables WHERE lower(id) = lower(%s)", (table["id"],)).fetchone()
        saved = save_table(connection, table, new_version=bool(exists))
        result["tables"].append({**saved, "rows": len(table["rows"])})
    for definition in sets:
        sheet_name = definition.pop("_sheet", "")
        connection.row_factory = dict_row
        exists = connection.execute("SELECT 1 FROM rr_rule_sets WHERE lower(id) = lower(%s)", (definition["id"],)).fetchone()
        clean, errors, warnings = clean_definition(definition, table_ids(connection), strict_tables=False)
        missing = [warning["message"] for warning in warnings if "does not exist yet" in warning["message"]]
        if missing:
            result["warnings"].append(f"{definition['id']}: {len(missing)} formula(s) use decision tables that are not here yet ({missing[0].split('decision table ')[1].split(' ')[0]}…). Import those tables before running it.")
        blocking = [error for error in errors if error["section"] == "definition"]
        if blocking:
            result["warnings"].append(f"{definition['id'] or sheet_name}: not imported — {blocking[0]['message']}")
            continue
        if errors:
            result["warnings"].append(f"{clean['id']}: imported with {len(errors)} error(s) to correct, e.g. {errors[0]['message']}")
        body = {key: clean[key] for key in ("repeat", "preconditions", "inputs", "formulas", "outputs")}
        top = connection.execute("SELECT max(version) AS top FROM rr_rule_sets WHERE lower(id) = lower(%s)", (clean["id"],)).fetchone()["top"]
        version = definition.get("version") or 1
        if top is not None and connection.execute("SELECT 1 FROM rr_rule_sets WHERE lower(id) = lower(%s) AND version = %s", (clean["id"], version)).fetchone():
            version = top + 1
        connection.execute(
            "INSERT INTO rr_rule_sets (id, version, module, purpose, name, description, effective_date, reason, definition, product_ids) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (clean["id"], version, clean["module"] or "UW", clean["purpose"] or "IMPORTED", clean["name"], clean["description"], clean["effectiveDate"],
             f"Imported from {name}"[:200], Jsonb(body), Jsonb([])))
        result["sets"].append({"id": clean["id"], "version": version, "formulas": len(clean["formulas"]), "existed": bool(exists)})
    return result


def export_tables(connection, keys: list[tuple[str, int]]) -> tuple[str, bytes]:
    books, bold = [], {}
    for table_id, version in keys:
        table = get_table(connection, table_id, version)
        rows: list[list] = [["Decision Table ID", table["id"]], ["Decision Table Description", table["description"]],
                            ["Effective Date", table["effectiveDate"]], ["Version No", table["version"]],
                            ["Y", len(table["keys"])], ["X", 1 if table["hvalues"] else 0],
                            list(table["keys"]) + (list(table["hvalues"]) if table["hvalues"] else [""])]
        rows += [[float(cell) if is_number(cell) and not re.match(r"^0\d", cell) else cell for cell in row] for row in table["rows"]]
        sheet_name = f"{table['id']}_{table['version']}"
        books.append((sheet_name, rows))
        bold[sheet_name[:31]] = {6}
    if not books:
        raise RRError("Select at least one decision table to export.")
    return f"Export-DecisionTable{sheets.stamp()}.xlsx", sheets.write_xlsx(books, bold)


# ---------------------------------------------------------------- example

EXAMPLE_TABLES = [
    {"id": "Mot_BaseRate_DT", "description": "Motor base rate % by vehicle use and age (age is a range: band start)", "effectiveDate": "2026-01-01",
     "keys": ["VehicleUse", "VehicleAge"],
     "rows": [["Personal", "0", "1.6"], ["Personal", "5", "1.9"], ["Personal", "10", "2.4"],
              ["Commercial", "0", "2.6"], ["Commercial", "5", "3.0"], ["Commercial", "10", "3.6"],
              ["Rideshare", "0", "2.9"], ["Rideshare", "5", "3.4"], ["*", "15", "4.2"]]},
    {"id": "Mot_LocationLoading_DT", "description": "Loading by location", "effectiveDate": "2026-01-01",
     "keys": ["Location"], "rows": [["Metro", "0.10"], ["Urban", "0.05"], ["Rural", "0"]]},
]
EXAMPLE_SET = {
    "module": "UW", "purpose": "ITEM_RATING", "id": "CM_Motor_Premium", "name": "Core motor premium",
    "description": "Example: base rate from a decision table, loadings, cover factor and an age decline.",
    "effectiveDate": "2026-01-01", "reason": "Example set",
    "preconditions": {"enabled": True, "rows": [{"field": "SumInsured", "op": "GT", "value": "0", "logic": "AND"}]},
    "inputs": [{"variable": "SumInsured", "parameter": "insuredValue", "dataType": "NUMBER"},
               {"variable": "VehicleAge", "parameter": "vehicleAge", "dataType": "NUMBER", "default": "0"},
               {"variable": "VehicleUse", "parameter": "vehicleUse", "dataType": "STRING", "default": "Personal"},
               {"variable": "Location", "parameter": "location", "dataType": "STRING", "default": "Urban"},
               {"variable": "CoverType", "parameter": "coverType", "dataType": "STRING", "default": "Comprehensive"}],
    "formulas": [
        {"variable": "BaseRate", "type": "DT", "expression": "Mot_BaseRate_DT", "dt": {"table": "Mot_BaseRate_DT", "lookupType": "VLOOKUP", "rangeKey": "VehicleAge", "selection": "Max", "default": "1.8"}},
        {"variable": "LocLoading", "type": "DT", "expression": "Mot_LocationLoading_DT", "dt": {"table": "Mot_LocationLoading_DT", "lookupType": "LOOKUP", "default": "0"}},
        {"variable": "AgeLoading", "type": "EX", "expression": "if ( VehicleAge > 10 ) then 0.15 elseif ( VehicleAge > 5 ) then 0.05 else 0"},
        {"variable": "CoverFactor", "type": "EX", "expression": "if ( CoverType == 'Third party' ) then 0.4 else 1"},
        {"variable": "TechPrem", "type": "EX", "expression": "SumInsured * BaseRate / 100 * CoverFactor"},
        {"variable": "BasePrem", "type": "EX", "expression": "roundoff( TechPrem * ( 1 + AgeLoading + LocLoading ), 2 )"},
        {"variable": "Decision", "type": "EX", "expression": "if ( VehicleAge > 20 ) then 'DECLINE' else 'ACCEPT'"},
        {"variable": "DeclineMsg", "type": "EX", "expression": "'Vehicles older than 20 years need an offline quote.'",
         "precondition": {"enabled": True, "rows": [{"field": "VehicleAge", "op": "GT", "value": "20", "logic": "AND"}]}},
    ],
    "outputs": [{"target": "BasePremium", "variable": "BasePrem"}, {"target": "Decision", "variable": "Decision"}, {"target": "Message", "variable": "DeclineMsg"}],
}


def load_example(connection) -> dict:
    """Add the example decision tables and rating set if they are not there yet. Never overwrites."""
    connection.row_factory = dict_row
    added = []
    for table in EXAMPLE_TABLES:
        if not connection.execute("SELECT 1 FROM rr_decision_tables WHERE lower(id) = lower(%s)", (table["id"],)).fetchone():
            save_table(connection, table)
            added.append(table["id"])
    if not connection.execute("SELECT 1 FROM rr_rule_sets WHERE lower(id) = lower(%s)", (EXAMPLE_SET["id"],)).fetchone():
        save_set(connection, EXAMPLE_SET)
        added.append(EXAMPLE_SET["id"])
    return {"added": added}
