"""Read and write simple spreadsheets without extra packages.

    read_book(name, data)  -> [(sheet name, [[cell text, ...], ...]), ...]
    write_xlsx(sheets)     -> bytes of an .xlsx workbook; sheets = [(name, rows)]

.xlsx and .csv always work. Old binary .xls files (what some back-office tools export) need the
optional xlrd package (pip install xlrd); without it the user is asked to save as .xlsx first.
Cells come back as text; whole numbers lose the trailing ".0" Excel gives them.
"""
from __future__ import annotations

import csv
import io
import re
import zipfile
from datetime import date, datetime, timedelta
from xml.sax.saxutils import escape

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
MAX_ROWS = 60000


class SheetError(ValueError):
    pass


def _text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float):
        return str(int(value)) if value.is_integer() else repr(value)
    return str(value).strip()


def excel_date(value: str) -> str:
    """'45737' (an Excel serial day) or '21/03/2025' -> '2025-03-21'; anything else unchanged."""
    text = str(value or "").strip()
    if re.fullmatch(r"\d{4,5}(\.0+)?", text):
        return (date(1899, 12, 30) + timedelta(days=int(float(text)))).isoformat()
    match = re.fullmatch(r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})", text)
    if match:
        day, month, year = (int(part) for part in match.groups())
        try:
            return date(year, month, day).isoformat()
        except ValueError:
            return text
    return text[:10] if re.match(r"\d{4}-\d{2}-\d{2}", text) else text


def _column_index(ref: str) -> int:
    letters = re.match(r"[A-Z]+", ref).group(0)
    index = 0
    for letter in letters:
        index = index * 26 + ord(letter) - 64
    return index - 1


def _read_xlsx(data: bytes) -> list[tuple[str, list[list[str]]]]:
    from xml.etree import ElementTree as ET
    try:
        book = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as error:
        raise SheetError("This file is not a valid .xlsx workbook.") from error
    shared: list[str] = []
    if "xl/sharedStrings.xml" in book.namelist():
        root = ET.fromstring(book.read("xl/sharedStrings.xml"))
        for item in root.findall("m:si", NS):
            shared.append("".join(node.text or "" for node in item.iter(f"{{{NS['m']}}}t")))
    workbook = ET.fromstring(book.read("xl/workbook.xml"))
    rels = ET.fromstring(book.read("xl/_rels/workbook.xml.rels"))
    targets = {rel.get("Id"): rel.get("Target") for rel in rels}
    result = []
    for sheet in workbook.find("m:sheets", NS):
        target = targets.get(sheet.get(f"{{{NS['r']}}}id"), "")
        path = target.lstrip("/") if target.startswith("/") else f"xl/{target}"
        root = ET.fromstring(book.read(path))
        rows: list[list[str]] = []
        for row in root.iter(f"{{{NS['m']}}}row"):
            number = int(row.get("r") or len(rows) + 1) - 1
            if number >= MAX_ROWS:
                raise SheetError(f"Sheet {sheet.get('name')} has more than {MAX_ROWS} rows.")
            while len(rows) < number:
                rows.append([])
            cells: list[str] = []
            for cell in row.findall("m:c", NS):
                column = _column_index(cell.get("r")) if cell.get("r") else len(cells)
                kind = cell.get("t")
                value_node = cell.find("m:v", NS)
                if kind == "inlineStr":
                    value = "".join(node.text or "" for node in cell.iter(f"{{{NS['m']}}}t"))
                elif value_node is None:
                    value = ""
                elif kind == "s":
                    value = shared[int(value_node.text)]
                elif kind in ("str", "b", "e"):
                    value = value_node.text or ""
                else:
                    try:
                        value = _text(float(value_node.text))
                    except (TypeError, ValueError):
                        value = value_node.text or ""
                while len(cells) < column:
                    cells.append("")
                cells.append(str(value).strip())
            rows.append(cells)
        result.append((sheet.get("name") or f"Sheet{len(result) + 1}", rows))
    return result


def _read_xls(data: bytes) -> list[tuple[str, list[list[str]]]]:
    try:
        import xlrd  # optional
    except ImportError as error:
        raise SheetError("Old .xls files need the xlrd package on the server (pip install xlrd). Or open the file in Excel and save it as .xlsx.") from error
    book = xlrd.open_workbook(file_contents=data)
    result = []
    for sheet in book.sheets():
        if sheet.nrows > MAX_ROWS:
            raise SheetError(f"Sheet {sheet.name} has more than {MAX_ROWS} rows.")
        result.append((sheet.name, [[_text(cell.value) for cell in sheet.row(index)] for index in range(sheet.nrows)]))
    return result


def read_book(name: str, data: bytes) -> list[tuple[str, list[list[str]]]]:
    lower = str(name or "").lower()
    if data[:2] == b"PK" or lower.endswith(".xlsx"):
        return _read_xlsx(data)
    if data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" or lower.endswith(".xls"):
        return _read_xls(data)
    text = data.decode("utf-8-sig", errors="replace")
    sample = text[:2000]
    dialect = "excel-tab" if sample.count("\t") > sample.count(",") else "excel"
    rows = [[cell.strip() for cell in row] for row in csv.reader(io.StringIO(text), dialect)]
    if len(rows) > MAX_ROWS:
        raise SheetError(f"The file has more than {MAX_ROWS} rows.")
    return [(re.sub(r"\.[a-z]+$", "", name or "Sheet1") or "Sheet1", rows)]


def _column_name(index: int) -> str:
    name = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        name = chr(65 + remainder) + name
    return name


def _sheet_xml(rows: list[list], bold_rows: set[int]) -> str:
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>']
    for r, row in enumerate(rows):
        cells = []
        for c, value in enumerate(row):
            if value is None or value == "":
                continue
            ref = f"{_column_name(c)}{r + 1}"
            style = ' s="1"' if r in bold_rows else ""
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                cells.append(f'<c r="{ref}"{style}><v>{value}</v></c>')
            else:
                text = escape(str(value)).replace("\n", "&#10;")
                cells.append(f'<c r="{ref}" t="inlineStr"{style}><is><t xml:space="preserve">{text}</t></is></c>')
        out.append(f'<row r="{r + 1}">{"".join(cells)}</row>')
    out.append("</sheetData></worksheet>")
    return "".join(out)


def write_xlsx(sheets: list[tuple[str, list[list]]], bold: dict[str, set[int]] | None = None) -> bytes:
    """sheets: [(sheet name, rows)]. bold: {sheet name: {row index, ...}} for header rows."""
    bold = bold or {}
    names, used = [], set()
    for name, _ in sheets:
        clean = re.sub(r"[\[\]:*?/\\]", "_", str(name))[:31] or "Sheet"
        base, number = clean, 2
        while clean.lower() in used:
            clean = f"{base[:28]}_{number}"
            number += 1
        used.add(clean.lower())
        names.append(clean)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as book:
        overrides = "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(len(sheets)))
        book.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + overrides + "</Types>")
        book.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        sheet_tags = "".join(f'<sheet name="{escape(name)}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, name in enumerate(names))
        book.writestr("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheet_tags + "</sheets></workbook>")
        rels = "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(len(sheets)))
        rels += f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        book.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels + "</Relationships>")
        book.writestr("xl/styles.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>')
        for i, (name, rows) in enumerate(sheets):
            book.writestr(f"xl/worksheets/sheet{i + 1}.xml", _sheet_xml(rows, bold.get(name) or bold.get(names[i]) or set()))
    return buffer.getvalue()


def stamp() -> str:
    return datetime.now().strftime("%d%m%Y%H%M%S")
