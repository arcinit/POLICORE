/*
 * Rule & Rating Engine (studio side). Talks to /api/rr/* (see rr.py).
 *
 *   Rule / Rating sets   search like the back-office "Search Rating Set" page; each set has versions
 *                        with an effective date. Edit opens a 3-step editor:
 *                        1 New Rating Set (Definition · Input Parameter · Expression & Formula · Output Parameters)
 *                        2 Review (checks + a test run with a step-by-step trace)  3 Confirm Setup (save)
 *   Decision tables      key columns + value; used by DT formulas and LookUp()/VlookUp()/SQLService()
 *   Screen rules         the product's existing IF-THEN screen rules (renderRules in app.js)
 *
 * Uses app.js globals: $, $$, escapeHtml, notify, askText, askConfirm, masters, loadMasters, product,
 * persist, navigate, ICON_EDIT, ICON_TRASH, ICON_COPY.
 */
(function () {
  "use strict";
  const esc = (value) => escapeHtml(value);
  const PAGE = 10;
  const DT_PAGE = 50;
  const PALETTE = [
    [["+", " + "], ["-", " - "], ["*", " * "], ["/", " / "], ["(", "( "], [")", " )"]],
    [["==", " == "], ["!=", " != "], [">", " > "], [">=", " >= "], ["<", " < "], ["<=", " <= "], ["&&", " && "], ["||", " || "]],
    [["if", "if ( "], ["elseif", " elseif ( "], ["then", " ) then "], ["else", " else "]],
    [["isblank", "isblank( "], ["isnotblank", "isnotblank( "], ["substring", "substring( "], ["backspace", "\b"]],
    [["LookUp", "LookUp( "], ["HlookUp", "HlookUp( "], ["VlookUp", "VlookUp( "]],
  ];
  /** Operator blocks of the Expression Editor: [caption, buttons per row, buttons]. */
  const PALETTE_BLOCKS = [["Arithmetic", 3, PALETTE[0]], ["Compare", 4, PALETTE[1]], ["Condition", 2, PALETTE[2]], ["Text", 2, PALETTE[3]], ["Decision table", 1, PALETTE[4]]];
  /** Functions by kind, inserted as name( */
  const FUNCTION_GROUPS = [
    ["Date", ["converttodate", "adjustdate", "year", "month", "datediff", "EoMonth", "AddYear"]],
    ["Number", ["converttobigdecimal", "roundoff", "roundUp", "roundDown", "Minimum", "Maximum", "Absolute", "Average", "Sum", "Power"]],
    ["Text", ["Right", "Length", "indexOf"]],
    ["Service", ["CallWebService"]],
  ];
  const CONDITION_LABEL = { EQ: "= equals", NE: "≠ not equal", GT: "> greater", GE: "≥ at least", LT: "< less", LE: "≤ at most", IN: "in list", NOTIN: "not in list", ISBLANK: "is blank", ISNOTBLANK: "is not blank" };
  const SECTIONS = [["definition", "Rating Set Definition"], ["inputs", "Input Parameter"], ["formulas", "Expression & Formula"], ["outputs", "Output Parameters"]];

  const state = {
    tab: "sets", loaded: false, sets: [], tables: [], meta: null,
    filter: { module: "", purpose: "", id: "", name: "", date: "", version: "" }, applied: null,
    expanded: new Set(), selected: new Set(), page: 0,
    dtFilter: { id: "", description: "", date: "", reason: "" }, dtApplied: null, dtSelected: new Set(), dtPage: 0,
    editor: null, dt: null,
  };

  /* ------------------------------------------------------------ api */

  async function call(path, options = {}) {
    const response = await fetch(path, { ...options, headers: options.raw ? {} : { "Content-Type": "application/json", ...(options.headers || {}) } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || `Request failed (${response.status}).`);
      error.errors = result.errors || [];
      error.status = response.status;
      error.result = result;
      throw error;
    }
    return result;
  }
  const json = (method, body) => ({ method, body: JSON.stringify(body) });
  const setPath = (id, version) => `/api/rr/sets/${encodeURIComponent(id)}${version != null ? `/${version}` : ""}`;
  const tablePath = (id, version) => `/api/rr/tables/${encodeURIComponent(id)}${version != null ? `/${version}` : ""}`;

  async function loadAll() {
    const [sets, tables, meta] = await Promise.all([call("/api/rr/sets"), call("/api/rr/tables"), state.meta ? Promise.resolve(state.meta) : call("/api/rr/parameters")]);
    state.sets = sets; state.tables = tables; state.meta = meta; state.loaded = true;
    if (!masters.length) await loadMasters().catch(() => {});
  }

  const masterItems = (system) => (masters.find((master) => master.system === system)?.items || []);
  const describe = (system, code) => masterItems(system).find((item) => item.code === code)?.description || code;
  const today = () => new Date().toISOString().slice(0, 10);
  const showDate = (iso) => (iso ? iso.split("-").reverse().join("/") : "");
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

  /* ------------------------------------------------------------ page */

  function root() { return $("#rrRoot"); }

  async function show(tab) {
    if (tab) state.tab = tab;
    renderTabs();
    if (state.tab === "screen") return;
    if (!state.loaded) {
      root().innerHTML = `<div class="rr-loading">Loading rule &amp; rating sets…</div>`;
      try { await loadAll(); } catch (error) { root().innerHTML = `<div class="rr-empty"><strong>Could not load the Rule &amp; Rating Engine.</strong><p>${esc(error.message)} Restart <code>python3 server.py</code> so the new tables are created, then refresh.</p></div>`; return; }
    }
    render();
  }

  function renderTabs() {
    $$("[data-rr-tab]").forEach((button) => { button.classList.toggle("active", button.dataset.rrTab === state.tab); button.setAttribute("aria-selected", button.dataset.rrTab === state.tab); });
    root().classList.toggle("hidden", state.tab === "screen");
    $("#rrScreenRules")?.classList.toggle("hidden", state.tab !== "screen");
    const label = $("[data-rr-tab=screen] small");
    if (label) label.textContent = product?.productName || "";
  }

  function render() {
    if (state.tab === "tables") renderTables(); else renderSets();
  }

  /* ------------------------------------------------------------ search: rule / rating sets */

  function moduleOptions(selected, blank = "All") {
    return `<option value="">${blank}</option>${masterItems("module").map((item) => `<option value="${esc(item.code)}" ${item.code === selected ? "selected" : ""}>${esc(item.description)} · ${esc(item.code)}</option>`).join("")}`;
  }
  function purposeOptions(selected, blank = "All") {
    const items = [...masterItems("purpose")];
    if (selected && !items.some((item) => item.code === selected)) items.push({ code: selected, description: selected });
    for (const set of state.sets) if (set.purpose && !items.some((item) => item.code === set.purpose)) items.push({ code: set.purpose, description: set.purpose });
    return `<option value="">${blank}</option>${items.map((item) => `<option value="${esc(item.code)}" ${item.code === selected ? "selected" : ""}>${esc(item.description)}</option>`).join("")}`;
  }

  function filteredGroups() {
    const f = state.applied || {};
    const groups = new Map();
    for (const set of state.sets) {
      if (f.module && set.module !== f.module) continue;
      if (f.purpose && set.purpose !== f.purpose) continue;
      if (f.id && !set.id.toLowerCase().includes(f.id.toLowerCase())) continue;
      if (f.name && !`${set.name} ${set.description}`.toLowerCase().includes(f.name.toLowerCase())) continue;
      if (f.date && set.effectiveDate > f.date) continue;
      if (f.version && String(set.version) !== f.version.trim()) continue;
      if (!groups.has(set.id)) groups.set(set.id, []);
      groups.get(set.id).push(set);
    }
    return [...groups.values()];
  }

  function renderSets() {
    const f = state.filter;
    const groups = filteredGroups();
    const pages = Math.max(1, Math.ceil(groups.length / PAGE));
    state.page = Math.min(state.page, pages - 1);
    const shown = groups.slice(state.page * PAGE, state.page * PAGE + PAGE);
    const versions = groups.reduce((sum, group) => sum + group.length, 0);
    root().innerHTML = `
      <div class="rr-search">
        <form class="rr-filters" data-rr-filter-form>
          <div class="rr-bar">Search Rule / Rating Set</div>
          <label>Business Process<select data-f="module">${moduleOptions(f.module)}</select></label>
          <label>Purpose<select data-f="purpose">${purposeOptions(f.purpose)}</select></label>
          <label>Rule/Rating Set Id<input data-f="id" value="${esc(f.id)}" placeholder="e.g. CM_Motor" /></label>
          <label>Rule/Rating Set Name<input data-f="name" value="${esc(f.name)}" /></label>
          <label>Effective on or before<input type="date" data-f="date" value="${esc(f.date)}" /></label>
          <label>Version Number<input data-f="version" value="${esc(f.version)}" inputmode="numeric" /></label>
          <div class="rr-filter-actions">
            <button type="button" class="button button-primary button-small" data-rr="add-set">${ICON_EDIT} Add</button>
            <button type="submit" class="button button-outline button-small">⌕ Search</button>
            <button type="button" class="text-action" data-rr="clear-filter">Clear</button>
          </div>
          <div class="rr-filter-actions secondary">
            <button type="button" class="button button-outline button-small" data-rr="import">⇪ Import Rule Set</button>
            <button type="button" class="button button-outline button-small" data-rr="export-sets" ${state.selected.size ? "" : "disabled"}>⇩ Export selected${state.selected.size ? ` (${state.selected.size})` : ""}</button>
          </div>
          <p class="rr-hint">Export gives the same sheet layout as the back-office export (Metadata Details + one sheet per set). Import accepts those files (.xlsx; .xls needs <code>pip install xlrd</code>).</p>
        </form>
        <section class="rr-results">
          <div class="rr-results-head"><span>Search Results, showing ${groups.length ? state.page * PAGE + 1 : 0} – ${Math.min(groups.length, state.page * PAGE + PAGE)} of ${plural(groups.length, "set")} · ${plural(versions, "version")}</span>
            <span class="rr-pager"><button type="button" class="button button-outline button-small" data-rr="page" data-step="-1" ${state.page ? "" : "disabled"}>Previous</button><button type="button" class="button button-outline button-small" data-rr="page" data-step="1" ${state.page < pages - 1 ? "" : "disabled"}>Next</button></span></div>
          ${groups.length ? `<table class="rr-table">
            <thead><tr><th></th><th>Rule/Rating Set Id</th><th>Rule/Rating Set Name</th><th>Business process</th><th>Purpose</th><th>Latest</th><th>Used by</th><th>Edit</th><th>View</th></tr></thead>
            <tbody>${shown.map(groupRow).join("")}</tbody></table>`
            : state.sets.length ? `<div class="rr-empty"><strong>No set matches the search.</strong><p>Clear the filters to see all ${plural(state.sets.length, "version")}.</p></div>`
            : `<div class="rr-empty"><strong>No rule or rating sets yet.</strong><p>Add one, import a back-office export, or load a worked example (motor premium from two decision tables).</p><div class="rr-empty-actions"><button type="button" class="button button-primary button-small" data-rr="add-set">Add a set</button><button type="button" class="button button-outline button-small" data-rr="example">Load example</button></div></div>`}
        </section>
      </div>`;
  }

  function groupRow(group) {
    const latest = group[0];
    const open = state.expanded.has(latest.id);
    const used = [...new Map(group.flatMap((set) => set.usedBy || []).map((entry) => [entry.productId, entry])).values()];
    return `<tr class="rr-group ${open ? "open" : ""}">
      <td><button type="button" class="rr-caret" data-rr="toggle" data-id="${esc(latest.id)}" aria-expanded="${open}" title="${open ? "Hide" : "Show"} versions">${open ? "▾" : "▸"}</button></td>
      <td><code>${esc(latest.id)}</code></td><td><strong>${esc(latest.name)}</strong>${latest.description ? `<small>${esc(latest.description)}</small>` : ""}</td>
      <td>${esc(describe("module", latest.module))}</td><td>${esc(describe("purpose", latest.purpose))}</td>
      <td>v${latest.version} · ${showDate(latest.effectiveDate)}<small>${plural(group.length, "version")}</small></td>
      <td>${used.length ? used.map((entry) => `<span class="rr-chip">${esc(entry.productName)}</span>`).join("") : '<span class="rr-muted">—</span>'}</td>
      <td><button type="button" class="mx-icon" data-rr="edit" data-id="${esc(latest.id)}" data-version="${latest.version}" title="Edit v${latest.version}">${ICON_EDIT}</button></td>
      <td><button type="button" class="mx-icon" data-rr="view" data-id="${esc(latest.id)}" data-version="${latest.version}" title="View v${latest.version}">👁</button></td></tr>
      ${open ? `<tr class="rr-versions"><td></td><td colspan="8"><table class="rr-subtable"><thead><tr><th>Select</th><th>Effective Date</th><th>Version number</th><th>Reason for versioning</th><th>Contents</th><th>Copy</th><th>Version</th><th>Delete</th><th>Edit</th><th>View</th></tr></thead><tbody>
        ${group.map((set) => { const key = `${set.id}:${set.version}`; return `<tr>
          <td><input type="checkbox" data-rr-select="${esc(key)}" ${state.selected.has(key) ? "checked" : ""} aria-label="Select ${esc(set.id)} version ${set.version}" /></td>
          <td>${showDate(set.effectiveDate)}${set.effectiveDate > today() ? ' <span class="rr-chip future">future</span>' : ""}</td><td>${set.version}</td><td>${esc(set.reason) || '<span class="rr-muted">—</span>'}</td>
          <td class="rr-muted">${set.counts.inputs} in · ${set.counts.formulas} formulas · ${set.counts.outputs} out</td>
          <td><button type="button" class="mx-icon" data-rr="copy" data-id="${esc(set.id)}" data-version="${set.version}" title="Copy to a new set">${ICON_COPY}</button></td>
          <td><button type="button" class="mx-icon" data-rr="new-version" data-id="${esc(set.id)}" data-version="${set.version}" title="New version from v${set.version}">＋</button></td>
          <td><button type="button" class="mx-icon danger" data-rr="delete" data-id="${esc(set.id)}" data-version="${set.version}" title="Delete v${set.version}">${ICON_TRASH}</button></td>
          <td><button type="button" class="mx-icon" data-rr="edit" data-id="${esc(set.id)}" data-version="${set.version}" title="Edit v${set.version}">${ICON_EDIT}</button></td>
          <td><button type="button" class="mx-icon" data-rr="view" data-id="${esc(set.id)}" data-version="${set.version}" title="View v${set.version}">👁</button></td></tr>`; }).join("")}
      </tbody></table></td></tr>` : ""}`;
  }

  /* ------------------------------------------------------------ search: decision tables */

  function filteredTables() {
    const f = state.dtApplied || {};
    return state.tables.filter((table) => (!f.id || table.id.toLowerCase().includes(f.id.toLowerCase()))
      && (!f.description || table.description.toLowerCase().includes(f.description.toLowerCase()))
      && (!f.date || table.effectiveDate <= f.date)
      && (!f.reason || table.reason.toLowerCase().includes(f.reason.toLowerCase())));
  }

  function renderTables() {
    const f = state.dtFilter;
    const rows = filteredTables();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    state.dtPage = Math.min(state.dtPage, pages - 1);
    const shown = rows.slice(state.dtPage * PAGE, state.dtPage * PAGE + PAGE);
    root().innerHTML = `
      <div class="rr-search">
        <form class="rr-filters" data-rr-dt-filter-form>
          <div class="rr-bar">Decision Table Search</div>
          <label>Decision Table ID<input data-df="id" value="${esc(f.id)}" /></label>
          <label>Description<input data-df="description" value="${esc(f.description)}" /></label>
          <label>Effective on or before<input type="date" data-df="date" value="${esc(f.date)}" /></label>
          <label>Reason For Versioning<input data-df="reason" value="${esc(f.reason)}" /></label>
          <div class="rr-filter-actions">
            <button type="button" class="button button-primary button-small" data-rr="add-table">${ICON_EDIT} Add</button>
            <button type="submit" class="button button-outline button-small">⌕ Search</button>
            <button type="button" class="text-action" data-rr="clear-dt-filter">Clear</button>
          </div>
          <div class="rr-filter-actions secondary">
            <button type="button" class="button button-outline button-small" data-rr="import">⇪ Import</button>
            <button type="button" class="button button-outline button-small" data-rr="export-tables" ${state.dtSelected.size ? "" : "disabled"}>⇩ Export selected${state.dtSelected.size ? ` (${state.dtSelected.size})` : ""}</button>
          </div>
          <p class="rr-hint">Key columns are matched by name: a formula of type DT reads the variables with those names. <code>*</code> in a key cell matches anything.</p>
        </form>
        <section class="rr-results">
          <div class="rr-results-head"><span>Search Results, showing ${rows.length ? state.dtPage * PAGE + 1 : 0} – ${Math.min(rows.length, state.dtPage * PAGE + PAGE)} of ${rows.length}</span>
            <span class="rr-pager"><button type="button" class="button button-outline button-small" data-rr="dt-page" data-step="-1" ${state.dtPage ? "" : "disabled"}>Previous</button><button type="button" class="button button-outline button-small" data-rr="dt-page" data-step="1" ${state.dtPage < pages - 1 ? "" : "disabled"}>Next</button></span></div>
          ${rows.length ? `<table class="rr-table"><thead><tr><th>Select</th><th>ID</th><th>Description</th><th>Effective date</th><th>Version</th><th>Keys → value</th><th>Rows</th><th>Used by</th><th>Edit</th><th>View</th><th></th></tr></thead><tbody>
            ${shown.map((table) => { const key = `${table.id}:${table.version}`; return `<tr>
              <td><input type="checkbox" data-rr-dt-select="${esc(key)}" ${state.dtSelected.has(key) ? "checked" : ""} aria-label="Select ${esc(table.id)} version ${table.version}" /></td>
              <td><code>${esc(table.id)}</code></td><td>${esc(table.description)}${table.reason ? `<small>${esc(table.reason)}</small>` : ""}</td><td>${showDate(table.effectiveDate)}</td><td>${table.version}</td>
              <td class="rr-keys">${table.keys.map((key) => `<span class="rr-chip">${esc(key)}</span>`).join("")}${table.hvalues.length ? ` × <span class="rr-chip alt">${esc(table.hkey || "column")} (${table.hvalues.length})</span>` : ""} → value</td>
              <td>${table.rowCount.toLocaleString()}</td>
              <td>${table.usedBy.length ? table.usedBy.slice(0, 3).map((entry) => `<span class="rr-chip">${esc(entry)}</span>`).join("") + (table.usedBy.length > 3 ? ` +${table.usedBy.length - 3}` : "") : '<span class="rr-muted">—</span>'}</td>
              <td><button type="button" class="mx-icon" data-rr="edit-table" data-id="${esc(table.id)}" data-version="${table.version}" title="Edit">${ICON_EDIT}</button></td>
              <td><button type="button" class="mx-icon" data-rr="view-table" data-id="${esc(table.id)}" data-version="${table.version}" title="View">👁</button></td>
              <td class="rr-nowrap"><button type="button" class="mx-icon" data-rr="version-table" data-id="${esc(table.id)}" data-version="${table.version}" title="New version from v${table.version}">＋</button><button type="button" class="mx-icon danger" data-rr="delete-table" data-id="${esc(table.id)}" data-version="${table.version}" title="Delete v${table.version}">${ICON_TRASH}</button></td></tr>`; }).join("")}
          </tbody></table>` : `<div class="rr-empty"><strong>${state.tables.length ? "No decision table matches the search." : "No decision tables yet."}</strong><p>${state.tables.length ? "Clear the filters." : "Add one, import a back-office export (Export-DecisionTable…xls), or load the example."}</p>${state.tables.length ? "" : '<div class="rr-empty-actions"><button type="button" class="button button-primary button-small" data-rr="add-table">Add a table</button><button type="button" class="button button-outline button-small" data-rr="example">Load example</button></div>'}</div>`}
        </section>
      </div>`;
  }

  /* ------------------------------------------------------------ page events */

  function bindPage() {
    const page = root();
    page.addEventListener("submit", (event) => {
      event.preventDefault();
      if (event.target.matches("[data-rr-filter-form]")) { state.applied = { ...state.filter }; state.page = 0; renderSets(); }
      if (event.target.matches("[data-rr-dt-filter-form]")) { state.dtApplied = { ...state.dtFilter }; state.dtPage = 0; renderTables(); }
    });
    page.addEventListener("input", (event) => {
      const target = event.target;
      if (target.dataset.f) { state.filter[target.dataset.f] = target.value; if (target.tagName === "SELECT") { state.applied = { ...state.filter }; state.page = 0; renderSets(); } }
      if (target.dataset.df) state.dtFilter[target.dataset.df] = target.value;
    });
    page.addEventListener("change", (event) => {
      const target = event.target;
      if (target.dataset.rrSelect) { target.checked ? state.selected.add(target.dataset.rrSelect) : state.selected.delete(target.dataset.rrSelect); renderSets(); }
      if (target.dataset.rrDtSelect) { target.checked ? state.dtSelected.add(target.dataset.rrDtSelect) : state.dtSelected.delete(target.dataset.rrDtSelect); renderTables(); }
    });
    page.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-rr]");
      if (!button) return;
      const { id, version } = button.dataset;
      const number = version == null ? null : Number(version);
      switch (button.dataset.rr) {
        case "toggle": state.expanded.has(id) ? state.expanded.delete(id) : state.expanded.add(id); renderSets(); break;
        case "page": state.page += Number(button.dataset.step); renderSets(); break;
        case "dt-page": state.dtPage += Number(button.dataset.step); renderTables(); break;
        case "clear-filter": state.filter = { module: "", purpose: "", id: "", name: "", date: "", version: "" }; state.applied = null; renderSets(); break;
        case "clear-dt-filter": state.dtFilter = { id: "", description: "", date: "", reason: "" }; state.dtApplied = null; renderTables(); break;
        case "add-set": openEditor("new"); break;
        case "edit": openEditor("edit", id, number); break;
        case "view": openEditor("view", id, number); break;
        case "new-version": openEditor("version", id, number); break;
        case "copy": copySet(id, number); break;
        case "delete": deleteSet(id, number); break;
        case "export-sets": download(`/api/rr/export/sets?keys=${encodeURIComponent([...state.selected].join(","))}`); break;
        case "export-tables": download(`/api/rr/export/tables?keys=${encodeURIComponent([...state.dtSelected].join(","))}`); break;
        case "import": pickImport(); break;
        case "example": loadExample(); break;
        case "add-table": openTable("new"); break;
        case "edit-table": openTable("edit", id, number); break;
        case "view-table": openTable("view", id, number); break;
        case "version-table": openTable("version", id, number); break;
        case "delete-table": deleteTable(id, number); break;
      }
    });
    $$("[data-rr-tab]").forEach((button) => button.addEventListener("click", () => show(button.dataset.rrTab)));
  }

  function download(url) {
    const link = document.createElement("a");
    link.href = url; link.download = ""; document.body.append(link); link.click(); link.remove();
    notify("Export started: check your downloads.");
  }

  async function refresh() { await loadAll(); render(); }

  async function loadExample() {
    try {
      const result = await call("/api/rr/example", json("POST", {}));
      await refresh();
      notify(result.added.length ? `Added ${result.added.join(", ")}.` : "The example is already there.");
    } catch (error) { notify(error.message); }
  }

  function pickImport() {
    const input = document.createElement("input");
    input.type = "file"; input.accept = ".xlsx,.xls,.csv";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      notify(`Importing ${file.name}…`);
      try {
        const result = await call(`/api/rr/import?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file, raw: true });
        await refresh();
        const parts = [...result.sets.map((set) => `${set.id} v${set.version} (${set.formulas} formulas)`), ...result.tables.map((table) => `${table.id} v${table.version} (${table.rows.toLocaleString()} rows)`)];
        if (result.warnings.length || result.skipped.length) {
          await askConfirm({ title: `Imported ${parts.length} item${parts.length === 1 ? "" : "s"}`, message: [`Imported: ${parts.join("; ") || "nothing"}.`, ...result.warnings, ...(result.skipped.length ? [`Skipped sheets: ${result.skipped.join(", ")}.`] : [])].join("\n\n"), confirmLabel: "OK" });
        } else notify(`Imported ${parts.join("; ")}.`);
      } catch (error) { notify(error.message); }
    });
    input.click();
  }

  async function copySet(id, version) {
    const newId = await askText({ title: `Copy ${id} v${version}`, label: "New Rule/Rating Set Id", value: `${id}_Copy`, confirmLabel: "Copy",
      validate: (text) => (/^[A-Za-z][A-Za-z0-9_-]{1,59}$/.test(text) ? (state.sets.some((set) => set.id.toLowerCase() === text.toLowerCase()) ? "That Id is taken." : "") : "Letters, numbers, _ or -, starting with a letter.") });
    if (!newId) return;
    try { await call(`${setPath(id, version)}/copy`, json("POST", { newId })); await refresh(); notify(`Copied to ${newId} v1.`); }
    catch (error) { notify(error.errors?.[0]?.message || error.message); }
  }

  async function deleteSet(id, version) {
    const others = state.sets.filter((set) => set.id === id).length - 1;
    if (!await askConfirm({ title: `Delete ${id} v${version}?`, message: others ? `The other ${plural(others, "version")} stay.` : "This is the only version: the whole set goes.", confirmLabel: "Delete", danger: true })) return;
    try { await call(setPath(id, version), { method: "DELETE" }); state.selected.delete(`${id}:${version}`); await refresh(); notify(`Deleted ${id} v${version}.`); }
    catch (error) { notify(error.message); }
  }

  async function deleteTable(id, version) {
    if (!await askConfirm({ title: `Delete ${id} v${version}?`, message: "Rule sets that look it up will fail until another version exists.", confirmLabel: "Delete", danger: true })) return;
    try { await call(tablePath(id, version), { method: "DELETE" }); state.dtSelected.delete(`${id}:${version}`); await refresh(); notify(`Deleted ${id} v${version}.`); }
    catch (error) { notify(error.message); }
  }

  /* ------------------------------------------------------------ set editor */

  const blankSet = () => ({ module: masterItems("module")[0]?.code || "UW", purpose: masterItems("purpose")[0]?.code || "ITEM_RATING", id: "", name: "", description: "",
    effectiveDate: today(), reason: "", repeat: { enabled: false, on: "" }, preconditions: { enabled: false, rows: [] }, inputs: [], formulas: [], outputs: [] });

  async function openEditor(mode, id, version) {
    let def = blankSet();
    try {
      if (id) def = await call(setPath(id, version));
    } catch (error) { notify(error.message); return; }
    const original = id ? { id: def.id, version: def.version } : null;
    if (mode === "version") { def.effectiveDate = today(); def.reason = ""; }
    def.preconditions ||= { enabled: false, rows: [] };
    def.repeat ||= { enabled: false, on: "" };
    for (const formula of def.formulas || []) { formula.precondition ||= { enabled: false, rows: [] }; formula.dt ||= null; }
    const top = Math.max(0, ...state.sets.filter((set) => set.id === def.id).map((set) => set.version));
    state.editor = { mode, original, def, step: 1, section: "definition", open: new Set(), sorting: false, errors: [], warnings: [], checked: false,
      test: { values: {}, result: null }, nextVersion: top + 1, saving: false, find: "", snapshot: JSON.stringify(def) };
    ensureModal();
    renderEditor();
    validateSoon(0);
  }

  function ensureModal() {
    let modal = $("#rrModal");
    if (modal) return modal;
    modal = document.createElement("section");
    modal.id = "rrModal"; modal.className = "mx-modal-overlay rr-overlay hidden";
    modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true");
    modal.innerHTML = `<div class="rr-modal" id="rrModalBody"></div>`;
    document.body.append(modal);
    bindEditor(modal);
    return modal;
  }

  const readOnly = () => state.editor?.mode === "view";
  const dis = () => (readOnly() ? "disabled" : "");

  function sectionErrors(section) { return (state.editor?.errors || []).filter((error) => error.section === section); }

  function sectionCounts(section) {
    const def = state.editor.def;
    if (section === "definition") {
      // Required items are counted from the definition itself, so the total follows what is switched on.
      const required = [def.module, def.purpose, def.id, def.name, def.effectiveDate];
      if (def.repeat.enabled) required.push(def.repeat.on);
      if (def.preconditions.enabled) for (const row of def.preconditions.rows) required.push(row.field && (["ISBLANK", "ISNOTBLANK"].includes(row.op) || row.value));
      return [required.filter(Boolean).length, required.length, def.preconditions.enabled ? def.preconditions.rows.length : null];
    }
    const list = (def[section] || []).filter((item) => !isBlankRow(section, item));
    const filled = list.filter((item) => section === "inputs" ? item.variable && item.parameter : section === "outputs" ? item.target && item.variable : item.variable && (item.expression || item.dt?.table)).length;
    return [filled, list.length];
  }

  /** A row with nothing typed in it; the server skips these when saving. */
  function isBlankRow(section, item) {
    if (section === "inputs") return !item.variable && !item.parameter && !item.default && !item.key;
    if (section === "outputs") return !item.target && !item.variable && !item.key;
    return !item.variable && !item.expression && !item.dt?.table;
  }

  function blankRowsNote(section) {
    const blank = (state.editor.def[section] || []).filter((item) => isBlankRow(section, item)).length;
    if (!blank || readOnly()) return "";
    return `<p class="rr-blank-note">${plural(blank, "empty row")} ${blank === 1 ? "is" : "are"} skipped when you save. <button type="button" class="text-action" data-ed="drop-blank" data-section="${section}">Remove empty rows</button></p>`;
  }

  function renderEditor() {
    const editor = state.editor;
    const modal = $("#rrModal");
    if (!editor) { modal?.classList.add("hidden"); return; }
    modal.classList.remove("hidden");
    const def = editor.def;
    const title = editor.mode === "new" ? "New Rule / Rating Set" : editor.mode === "version" ? `New version of ${def.id} (v${editor.nextVersion})` : editor.mode === "view" ? `${def.id} · v${def.version}` : `Edit ${def.id} · v${def.version}`;
    const errorCount = editor.errors.length;
    $("#rrModalBody").innerHTML = `
      ${errorCount && editor.checked && (editor.attempted || editor.mode !== "new") ? `<div class="rr-banner ${editor.showErrors ? "open" : ""}" role="alert"><button type="button" class="rr-banner-toggle" data-ed="toggle-errors" aria-expanded="${editor.showErrors ? "true" : "false"}"><span aria-hidden="true">⚠</span> Please correct the error(s) <b>${errorCount}</b> <em>${editor.showErrors ? "Hide ▴" : "Show ▾"}</em></button>${editor.showErrors ? `<ul>${editor.errors.slice(0, 40).map((error) => `<li><button type="button" data-ed="goto" data-section="${esc(error.section)}" data-index="${error.index ?? ""}">${esc(error.message)}</button></li>`).join("")}</ul>` : ""}<button type="button" class="rr-banner-close" data-ed="close" title="Close">✕</button></div>` : ""}
      <header class="rr-ed-head">
        <div><span class="mx-kicker">RATING SET${readOnly() ? " · VIEW ONLY" : ""}</span><h3>${esc(title)}</h3></div>
        <ol class="rr-steps">${["New Rating Set", "Review", "Confirm Setup"].map((label, index) => `<li class="${editor.step === index + 1 ? "on" : editor.step > index + 1 ? "done" : ""}"><button type="button" data-ed="step" data-step="${index + 1}" ${readOnly() && index === 2 ? "disabled" : ""}><b>${index + 1}</b>${label}</button></li>`).join("")}</ol>
        <button type="button" class="mx-close" data-ed="close" title="Close" aria-label="Close">×</button>
      </header>
      <div class="rr-ed-body">
        ${editor.step === 1 ? `<nav class="rr-ed-nav" aria-label="Sections">${SECTIONS.map(([key, label]) => { const [done, total, extra] = sectionCounts(key); const bad = sectionErrors(key).length; const sub = key === "definition" ? (def.id || "Not named yet") : plural(total, key === "formulas" ? "formula" : key === "inputs" ? "input" : "output"); return `<button type="button" class="rr-nav-item ${editor.section === key ? "on" : ""} ${bad ? "has-bad" : ""}" data-ed="section" data-section="${key}" aria-current="${editor.section === key ? "step" : "false"}"><span class="rr-nav-text"><strong>${label}</strong><small title="${esc(sub)}">${esc(sub)}</small>${extra != null ? `<em>${plural(extra, "pre-condition")}</em>` : ""}</span><span class="rr-rings">${ring(done, total, "ok", "Filled")}${ring(bad, bad, bad ? "bad" : "none", "Errors")}</span></button>`; }).join("")}</nav>
        <div class="rr-ed-main" id="rrEdMain">${renderSection()}</div>` : editor.step === 2 ? `<div class="rr-ed-main wide">${renderReview()}</div>` : `<div class="rr-ed-main wide">${renderConfirm()}</div>`}
      </div>
      <footer class="rr-ed-foot">
        <button type="button" class="button button-outline button-small" data-ed="step" data-step="${Math.max(1, editor.step - 1)}" ${editor.step === 1 ? "disabled" : ""}>‹ Back</button>
        <span class="rr-foot-note">${editor.step === 1 ? (errorCount ? `${plural(errorCount, "error")} to correct` : editor.checked ? "No errors" : "Checking…") + (editor.warnings.length ? ` · ${plural(editor.warnings.length, "note")}` : "") : ""}</span>
        ${editor.step < 3 && !(readOnly() && editor.step === 2) ? `<button type="button" class="button button-primary button-small" data-ed="step" data-step="${editor.step + 1}">${editor.step === 1 ? "Review ›" : "Confirm setup ›"}</button>` : ""}
      </footer>`;
  }

  /** Progress ring like the back-office menu: value/total in the middle, caption under it. */
  function ring(value, total, tone, caption) {
    const share = tone === "ok" ? (total ? value / total : 0) : value ? 1 : 0;
    const length = 2 * Math.PI * 17;
    const text = tone === "ok" ? `${value}/${total}` : String(value);
    return `<span class="rr-ring ${tone} ${tone === "ok" && total && value === total ? "full" : ""}" title="${caption}: ${text}"><span class="rr-dial"><svg viewBox="0 0 42 42" aria-hidden="true"><circle cx="21" cy="21" r="17" class="track"/><circle cx="21" cy="21" r="17" class="bar" ${share ? "" : 'stroke-opacity="0"'} stroke-dasharray="${(share * length).toFixed(1)} ${length.toFixed(1)}"/></svg><b>${text}</b></span><small>${caption}</small></span>`;
  }

  /* --- sections */

  function conditionGrid(rows, path, fieldsList) {
    return `<table class="rr-grid"><thead><tr><th>Fields</th><th>Condition</th><th>Value</th><th>Logical Condition</th><th></th></tr></thead><tbody>
      ${rows.map((row, index) => `<tr>
        <td><input list="rrVarList" data-cond="${path}" data-i="${index}" data-k="field" value="${esc(row.field)}" placeholder="variable or field" ${dis()} /></td>
        <td><select data-cond="${path}" data-i="${index}" data-k="op" ${dis()}>${Object.entries(CONDITION_LABEL).map(([code, label]) => `<option value="${code}" ${row.op === code ? "selected" : ""}>${label}</option>`).join("")}</select></td>
        <td><input data-cond="${path}" data-i="${index}" data-k="value" value="${esc(row.value)}" placeholder="${row.op === "IN" || row.op === "NOTIN" ? "02,08" : "value"}" ${["ISBLANK", "ISNOTBLANK"].includes(row.op) || readOnly() ? "disabled" : ""} /></td>
        <td><select data-cond="${path}" data-i="${index}" data-k="logic" ${dis()}><option value="AND" ${row.logic !== "OR" ? "selected" : ""}>AND</option><option value="OR" ${row.logic === "OR" ? "selected" : ""}>OR</option></select></td>
        <td>${readOnly() ? "" : `<button type="button" class="mx-icon danger" data-ed="cond-del" data-path="${path}" data-i="${index}" title="Delete condition">${ICON_TRASH}</button>`}</td></tr>`).join("")}
      </tbody></table>${readOnly() ? "" : `<button type="button" class="button button-outline button-small" data-ed="cond-add" data-path="${path}">＋ Add Condition</button>`}`;
  }

  /** True when every formula is expanded (so the button offers "Collapse all"). */
  function allOpen() {
    const formulas = state.editor.def.formulas;
    return formulas.length > 0 && formulas.every((_, i) => state.editor.open.has(i));
  }

  function variableNames(uptoFormula = Infinity) {
    const def = state.editor.def;
    return [...def.inputs.map((item) => item.variable), ...def.formulas.slice(0, uptoFormula).map((item) => item.variable)].filter(Boolean);
  }

  function datalists() {
    const meta = state.meta || { parameters: [], outputs: [] };
    const vars = [...new Set(variableNames())];
    return `<datalist id="rrVarList">${vars.map((name) => `<option value="${esc(name)}"></option>`).join("")}${meta.parameters.map((item) => `<option value="${esc(item.code)}">${esc(item.description)}</option>`).join("")}</datalist>
      <datalist id="rrOnlyVars">${vars.map((name) => `<option value="${esc(name)}"></option>`).join("")}</datalist>
      <datalist id="rrParamList">${meta.parameters.map((item) => `<option value="${esc(item.code)}">${esc(item.description)}${item.products.length ? ` · ${esc(item.products.slice(0, 2).join(", "))}` : ""}</option>`).join("")}</datalist>
      <datalist id="rrOutList">${meta.outputs.map((item) => `<option value="${esc(item.code)}">${esc(item.description)}</option>`).join("")}${meta.parameters.filter((item) => item.type !== "System").map((item) => `<option value="${esc(item.code)}">write back to the answer ${esc(item.description)}</option>`).join("")}</datalist>`;
  }

  function renderSection() {
    const editor = state.editor;
    const def = editor.def;
    const head = (label, extra = "") => `<div class="rr-sec-head"><h4>${label}</h4>${extra}</div>`;
    if (editor.section === "definition") {
      return `${datalists()}${head("Rating Setup")}
        <div class="rr-form">
          <label>Business Process <b>*</b><select data-def="module" ${dis()}>${moduleOptions(def.module, "Choose")}</select></label>
          <label>Purpose <b>*</b><select data-def="purpose" ${dis()}>${purposeOptions(def.purpose, "Choose")}</select></label>
          <label>Rule/Rating Set Id <b>*</b><input data-def="id" value="${esc(def.id)}" placeholder="e.g. CM_Motor_Premium" ${editor.mode === "new" ? "" : "readonly"} /></label>
          <label>Rule/Rating Set Name <b>*</b><input data-def="name" value="${esc(def.name)}" ${dis()} /></label>
          <label class="span2">Description<input data-def="description" value="${esc(def.description)}" ${dis()} /></label>
          <label>Effective Date <b>*</b><input type="date" data-def="effectiveDate" value="${esc(def.effectiveDate)}" ${dis()} /></label>
          <label>Reason for versioning<input data-def="reason" value="${esc(def.reason)}" placeholder="e.g. New tariff from April" ${dis()} /></label>
          <div class="rr-yesno"><span>Repeat Rating</span>${yesNo("repeat", def.repeat.enabled)}${def.repeat.enabled ? `<label>Repeat On<input data-def="repeatOn" value="${esc(def.repeat.on)}" placeholder="e.g. ItemSectionNo" ${dis()} /></label>` : ""}<small>Stored and exported with the set; the POC rates the answers once.</small></div>
          <div class="rr-yesno"><span>Setup pre-conditions for executing the Rating set</span>${yesNo("pre", def.preconditions.enabled)}</div>
        </div>
        ${def.preconditions.enabled ? `${head("Condition for Rating Execution", "<small>Read top to bottom; Logical Condition joins a row to the next one.</small>")}${conditionGrid(def.preconditions.rows, "pre")}` : ""}`;
    }
    if (editor.section === "inputs") {
      const bad = new Set(sectionErrors("inputs").map((error) => error.index));
      return `${datalists()}${head("Input Parameter", readOnly() ? "" : `<span class="rr-sec-tools"><select data-ed="add-from-product" aria-label="Add every field of a product"><option value="">＋ Add all fields of…</option>${(productRecords || []).map((record) => `<option value="${esc(record.id)}">${esc(record.name)}</option>`).join("")}</select><button type="button" class="button button-primary button-small" data-ed="add-input">＋ Add Input</button></span>`)}
        ${blankRowsNote("inputs")}<p class="rr-hint">A User Defined Variable takes its value from an input parameter: a field key of the product's screens, or a system value. Formulas use the variable name.</p>
        <table class="rr-grid"><thead><tr><th>#</th><th>User Defined Variable</th><th>Rating Parameter</th><th>Data type</th><th>Default</th><th>Key</th><th title="Ignore on failure: a missing value is blank instead of an error">Ignore on failure</th><th></th></tr></thead><tbody>
        ${def.inputs.map((item, index) => `<tr class="${bad.has(index) ? "rr-bad" : ""}" data-row="${index}"><td class="rr-num">${index + 1}</td>
          <td><input data-in="${index}" data-k="variable" value="${esc(item.variable)}" ${dis()} /></td>
          <td class="rr-param"><input list="rrParamList" data-in="${index}" data-k="parameter" value="${esc(item.parameter)}" ${dis()} />${readOnly() ? "" : `<button type="button" class="mx-icon" data-ed="pick-param" data-i="${index}" title="Search parameters">⌕</button>`}</td>
          <td><select data-in="${index}" data-k="dataType" ${dis()}>${["NUMBER", "STRING", "DATE"].map((type) => `<option ${item.dataType === type ? "selected" : ""}>${type}</option>`).join("")}</select></td>
          <td><input data-in="${index}" data-k="default" value="${esc(item.default || "")}" ${dis()} /></td>
          <td><input data-in="${index}" data-k="key" value="${esc(item.key || "")}" placeholder="—" title="Optional: reads parameter.key, e.g. CoverageIncrementalPremium.MOTODM" ${dis()} /></td>
          <td class="rr-center"><input type="checkbox" data-in="${index}" data-k="ignoreOnFailure" ${item.ignoreOnFailure !== false ? "checked" : ""} ${dis()} /></td>
          <td>${readOnly() ? "" : `<button type="button" class="mx-icon danger" data-ed="del-input" data-i="${index}" title="Delete">${ICON_TRASH}</button>`}</td></tr>`).join("") || `<tr><td colspan="8" class="rr-muted rr-center">No inputs yet.</td></tr>`}
        </tbody></table>`;
    }
    if (editor.section === "formulas") {
      const errorsByIndex = new Map();
      for (const error of sectionErrors("formulas")) if (error.index != null) errorsByIndex.set(error.index, [...(errorsByIndex.get(error.index) || []), error.message]);
      const find = editor.find.trim().toLowerCase();
      return `${datalists()}<datalist id="rrTableList">${state.tables.filter((table, index, all) => all.findIndex((other) => other.id === table.id) === index).map((table) => `<option value="${esc(table.id)}">${esc(table.description)}</option>`).join("")}</datalist>
        ${head("Configure Rating", `<span class="rr-sec-tools"><input type="search" data-ed="find" value="${esc(editor.find)}" placeholder="Find a formula" aria-label="Find a formula" />
          <button type="button" class="button button-outline button-small" data-ed="expand-all" ${def.formulas.length ? "" : "disabled"}>${allOpen() ? "Collapse all" : "Expand all"}</button>
          ${readOnly() ? "" : `<button type="button" class="button ${editor.sorting ? "button-primary" : "button-outline"} button-small" data-ed="sort" ${def.formulas.length > 1 || editor.sorting ? "" : 'disabled title="Add two or more formulas to sort them"'}>${editor.sorting ? "Done sorting" : "Sort Formula"}</button>
          <button type="button" class="button button-primary button-small" data-ed="add-formula">＋ Add Formula</button><button type="button" class="button button-outline button-small" data-ed="add-decision">＋ Add Decision</button>`}</span>`)}
        <p class="rr-hint">Formulas run top to bottom. A name that is not a variable is read as text (<code>then MCOM</code> → 'MCOM').${editor.sorting ? " <b>Drag the ✥ handles, or use ↑ ↓, then press Done sorting.</b>" : ""}</p>
        <div class="rr-formulas ${editor.sorting ? "sorting" : ""}">${def.formulas.map((formula, index) => {
          if (find && !`${formula.variable} ${formula.expression}`.toLowerCase().includes(find)) return "";
          const problems = errorsByIndex.get(index) || [];
          const open = editor.open.has(index) && !editor.sorting;
          return `<article class="rr-formula ${open ? "open" : ""} ${problems.length ? "rr-bad" : ""}" data-formula="${index}" ${editor.sorting ? 'draggable="true"' : ""}>
            <header data-ed="toggle-formula" data-i="${index}"><span class="rr-num">${index + 1}</span><span class="rr-fx">${formulaTitle(formula)}</span>
              ${formula.precondition?.enabled ? '<i class="rr-pre-tag" title="Has a pre-condition">if…</i>' : ""}${problems.length ? `<i class="rr-err-tag" title="${esc(problems.join(" "))}">!</i>` : ""}
              ${editor.sorting ? `<span class="rr-sort-btns"><button type="button" data-ed="move" data-i="${index}" data-step="-1" title="Up">↑</button><button type="button" data-ed="move" data-i="${index}" data-step="1" title="Down">↓</button><span class="rr-handle" title="Drag">✥</span></span>` : `<span class="rr-chev">${open ? "▴" : "▾"}</span>`}</header>
            ${open ? formulaBody(formula, index, problems) : ""}
          </article>`; }).join("") || `<div class="rr-empty small"><strong>No formulas yet.</strong><p>Add a formula (an expression) or a decision (a decision-table lookup).</p></div>`}</div>`;
    }
    const bad = new Set(sectionErrors("outputs").map((error) => error.index));
    return `${datalists()}${head("Output Parameters", readOnly() ? "" : `<button type="button" class="button button-primary button-small" data-ed="add-output">＋ Add Output</button>`)}
      ${blankRowsNote("outputs")}<p class="rr-hint">Set = what receives the value. <b>BasePremium</b>, <b>RatePercent</b>, <b>LoadingFactor</b>, <b>Decision</b> (ACCEPT / REFER / DECLINE) and <b>Message</b> feed the product quote; any other name is written back into the answers.</p>
      <table class="rr-grid"><thead><tr><th>#</th><th>Set</th><th>Key</th><th>Value (variable)</th><th title="Add up when the same Set appears more than once">Aggregate</th><th></th></tr></thead><tbody>
      ${def.outputs.map((item, index) => `<tr class="${bad.has(index) ? "rr-bad" : ""}" data-row="${index}"><td class="rr-num">${index + 1}</td>
        <td><input list="rrOutList" data-out="${index}" data-k="target" value="${esc(item.target)}" ${dis()} /></td>
        <td><input data-out="${index}" data-k="key" value="${esc(item.key || "")}" placeholder="—" ${dis()} /></td>
        <td><input list="rrOnlyVars" data-out="${index}" data-k="variable" value="${esc(item.variable)}" ${dis()} /></td>
        <td class="rr-center"><input type="checkbox" data-out="${index}" data-k="aggregate" ${item.aggregate ? "checked" : ""} ${dis()} /></td>
        <td>${readOnly() ? "" : `<button type="button" class="mx-icon danger" data-ed="del-output" data-i="${index}" title="Delete">${ICON_TRASH}</button>`}</td></tr>`).join("") || `<tr><td colspan="6" class="rr-muted rr-center">No outputs yet.</td></tr>`}
      </tbody></table>`;
  }

  function yesNo(name, on) {
    return `<span class="rr-radio"><label><input type="radio" name="rr-${name}" data-yn="${name}" value="1" ${on ? "checked" : ""} ${dis()} />Yes</label><label><input type="radio" name="rr-${name}" data-yn="${name}" value="0" ${on ? "" : "checked"} ${dis()} />No</label></span>`;
  }

  function formulaTitle(formula) {
    const tag = formula.type === "DT" ? '<i class="rr-dt-tag">DT</i>' : "";
    const right = formula.type === "DT" ? (formula.dt?.table || formula.expression) : formula.expression;
    if (!formula.variable && !right) return `${tag}<span class="rr-fx-empty">New ${formula.type === "DT" ? "decision" : "formula"}: write the expression, then name its variable</span>`;
    return `${tag}<b>${esc(formula.variable || "(no variable)")}</b> = ${esc(right || "…")}`;
  }

  function formulaBody(formula, index, problems) {
    const pre = formula.precondition || { enabled: false, rows: [] };
    const table = formula.type === "DT" ? state.tables.find((entry) => entry.id.toLowerCase() === (formula.dt?.table || "").toLowerCase()) : null;
    const dt = formula.dt || {};
    return `<div class="rr-formula-body">
      ${problems.length ? `<ul class="rr-problems">${problems.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : ""}
      <label class="rr-check"><input type="checkbox" data-fx="${index}" data-k="pre" ${pre.enabled ? "checked" : ""} ${dis()} /> Setup pre-conditions for executing the formula</label>
      ${pre.enabled ? conditionGrid(pre.rows, `f${index}`) : ""}
      ${formula.type === "DT" ? `
        <div class="rr-form">
          <label>Decision table <b>*</b><input list="rrTableList" data-fx="${index}" data-k="table" value="${esc(dt.table || "")}" ${dis()} /></label>
          <label>LookUpType<select data-fx="${index}" data-k="lookupType" ${dis()}>${["LOOKUP", "VLOOKUP", "HLOOKUP"].map((type) => `<option ${dt.lookupType === type ? "selected" : ""}>${type}</option>`).join("")}</select></label>
          ${dt.lookupType && dt.lookupType !== "LOOKUP" ? `<label>Range key (compared as a number)<select data-fx="${index}" data-k="rangeKey" ${dis()}><option value="">Choose</option>${(table?.keys || []).map((key) => `<option ${dt.rangeKey === key ? "selected" : ""}>${esc(key)}</option>`).join("")}</select></label>
          <label>LookUpValueSelection<select data-fx="${index}" data-k="selection" ${dis()}><option value="Max" ${dt.selection !== "Min" ? "selected" : ""}>Max: largest at or below the value</option><option value="Min" ${dt.selection === "Min" ? "selected" : ""}>Min: smallest at or above the value</option></select></label>` : ""}
          <label>Default On No Match<input data-fx="${index}" data-k="default" value="${esc(dt.default || "")}" placeholder="blank = error" ${dis()} /></label>
        </div>
        <p class="rr-hint">${table ? `Keys ${table.keys.map((key) => `<code>${esc(key)}</code>`).join(" ")} are read from the variables with the same names${table.hvalues.length ? `; the value column is chosen by <code>${esc(table.hkey || "column")}</code>` : ""}. ${table.rowCount.toLocaleString()} rows, v${table.version}.` : "Choose an existing decision table."}</p>`
      : `<div class="rr-expr">
          <div class="rr-expr-bar"><span>Expression Editor</span><small>Click a button to insert it at the cursor</small></div>
          ${readOnly() ? "" : `<div class="rr-ops">${PALETTE_BLOCKS.map(([caption, perRow, buttons]) => `<div class="rr-op-block"><span class="rr-op-cap">${caption}</span><div class="rr-op-grid" style="--per:${perRow}">${buttons.map(([label, text]) => `<button type="button" class="${label === "backspace" ? "rr-op-back" : ""}" data-ins="${esc(text)}" data-i="${index}" title="${esc(state.meta?.functions?.[label.toLowerCase()] || (label === "backspace" ? "Delete the character before the cursor" : `Insert ${label}`))}">${label === "backspace" ? "⌫ back" : esc(label)}</button>`).join("")}</div></div>`).join("")}</div>
          <div class="rr-fns">${FUNCTION_GROUPS.map(([caption, names]) => `<div class="rr-fn-group"><span class="rr-op-cap">${caption}</span><div>${names.map((name) => `<button type="button" data-ins="${esc(name)}( " data-i="${index}" title="${esc(state.meta?.functions?.[name.toLowerCase()] || name)}">${esc(name)}</button>`).join("")}</div></div>`).join("")}</div>`}
          <div class="rr-code-row">
            <div class="rr-code"><ol aria-hidden="true">${(formula.expression || "").split("\n").map(() => "<li></li>").join("") || "<li></li>"}</ol><textarea data-fx="${index}" data-k="expression" spellcheck="false" rows="${Math.min(14, Math.max(7, (formula.expression || "").split("\n").length + 2, Math.ceil((formula.expression || "").length / 90)))}" placeholder="e.g. if ( VehicleAge > 10 ) then 1.2 else 1" ${readOnly() ? "readonly" : ""}>${esc(formula.expression)}</textarea></div>
            ${readOnly() ? "" : variablePanel(index)}
          </div>
        </div>`}
      <div class="rr-var-row">
        <label for="rrVar${index}">User Defined Variable <b>*</b></label>
        <input id="rrVar${index}" data-fx="${index}" data-k="variable" value="${esc(formula.variable)}" placeholder="e.g. BasePremium" ${dis()} />
        ${formula.type === "DT" && table ? `<button type="button" class="button button-primary button-small" data-ed="edit-dt" data-id="${esc(table.id)}" data-version="${table.version}">Edit DT</button>` : ""}
        ${readOnly() ? "" : `<span class="rr-formula-actions"><button type="button" class="button button-outline button-small" data-ed="dup-formula" data-i="${index}">Duplicate</button><button type="button" class="button button-outline button-small rr-danger" data-ed="del-formula" data-i="${index}">${ICON_TRASH} Delete</button></span>`}
      </div>
    </div>`;
  }

  /** Right of the code box: variables and tables the formula can use; a click inserts the name. */
  function variablePanel(index) {
    const editor = state.editor;
    const term = (editor.varFind || "").trim().toLowerCase();
    const match = (text) => !term || text.toLowerCase().includes(term);
    const inputs = editor.def.inputs.filter((item) => item.variable && match(`${item.variable} ${item.parameter}`));
    const earlier = editor.def.formulas.slice(0, index).filter((item) => item.variable && match(item.variable));
    const tables = state.tables.filter((t, i, all) => all.findIndex((o) => o.id === t.id) === i && match(t.id));
    const item = (name, note, text = name) => `<button type="button" data-ins="${esc(text)}" data-i="${index}" title="Insert ${esc(name)}"><span>${esc(name)}</span>${note ? `<small>${esc(note)}</small>` : ""}</button>`;
    const block = (caption, list) => list.length ? `<span class="rr-vars-cap">${caption} <i>${list.length}</i></span>${list.join("")}` : "";
    const body = block("Inputs", inputs.map((entry) => item(entry.variable, entry.parameter)))
      + block("Earlier formulas", earlier.map((entry) => item(entry.variable, entry.type === "DT" ? "decision" : "")))
      + block("Decision tables", tables.map((t) => item(t.id, `${t.keys.length} keys`, `LookUp( ${t.id}, `)));
    return `<aside class="rr-vars" aria-label="Variables you can use"><input type="search" data-ed="var-find" data-i="${index}" value="${esc(editor.varFind || "")}" placeholder="Find a variable or table" /><div class="rr-vars-list">${body || '<p class="rr-muted">Nothing found. Add inputs, or formulas above this one.</p>'}</div></aside>`;
  }

  /* --- review & confirm */

  function renderReview() {
    const editor = state.editor;
    const def = editor.def;
    const result = editor.test.result;
    return `<div class="rr-review">
      <section class="rr-card">
        <h4>Summary</h4>
        <dl class="rr-facts"><div><dt>Business process</dt><dd>${esc(describe("module", def.module))}</dd></div><div><dt>Purpose</dt><dd>${esc(describe("purpose", def.purpose))}</dd></div>
          <div><dt>Id</dt><dd><code>${esc(def.id || "—")}</code></dd></div><div><dt>Name</dt><dd>${esc(def.name || "—")}</dd></div><div><dt>Effective</dt><dd>${showDate(def.effectiveDate)}</dd></div>
          <div><dt>Runs when</dt><dd>${def.preconditions.enabled ? def.preconditions.rows.map((row) => `${esc(row.field)} ${esc(CONDITION_LABEL[row.op] || row.op)} ${esc(row.value)}`).join(" <i>and/or</i> ") : "always"}</dd></div>
          <div><dt>Contents</dt><dd>${plural(def.inputs.length, "input")} · ${plural(def.formulas.length, "formula")} (${def.formulas.filter((f) => f.type === "DT").length} DT) · ${plural(def.outputs.length, "output")}</dd></div></dl>
        <h4>Checks</h4>
        ${editor.errors.length ? `<ul class="rr-problems">${editor.errors.slice(0, 30).map((error) => `<li><button type="button" class="text-action" data-ed="goto" data-section="${esc(error.section)}" data-index="${error.index ?? ""}">${esc(error.message)}</button></li>`).join("")}</ul>` : '<p class="rr-ok">✓ No errors.</p>'}
        ${editor.warnings.length ? `<ul class="rr-notes">${editor.warnings.slice(0, 20).map((warning) => `<li>${esc(warning.message)}</li>`).join("")}</ul>` : ""}
      </section>
      <section class="rr-card">
        <h4>Test run <small>Answers keyed by input parameter. Nothing is saved.</small></h4>
        <div class="rr-test-form">${def.inputs.filter((item) => item.parameter).map((item) => `<label><span>${esc(item.parameter)} <small>→ ${esc(item.variable)} · ${esc(item.dataType)}</small></span><input data-test="${esc(item.parameter)}" value="${esc(editor.test.values[item.parameter] ?? item.default ?? "")}" ${item.dataType === "DATE" ? 'placeholder="dd/mm/yyyy"' : ""} /></label>`).join("") || '<p class="rr-muted">Add inputs to test.</p>'}</div>
        <button type="button" class="button button-primary button-small" data-ed="run-test" ${editor.errors.length ? "disabled title=\"Correct the errors first\"" : ""}>▶ Run test</button>
        ${result ? `<div class="rr-test-out">
          ${result.executed === false ? `<p class="rr-warn">${esc(result.reason || "Not run")}${result.errors?.length ? `: ${esc(result.errors.join(" "))}` : ""}</p>` : ""}
          ${Object.keys(result.outputs || {}).length ? `<table class="rr-grid compact"><thead><tr><th>Output</th><th>Value</th></tr></thead><tbody>${Object.entries(result.outputs).map(([key, value]) => `<tr><td><code>${esc(key)}</code></td><td><strong>${esc(formatValue(value))}</strong></td></tr>`).join("")}</tbody></table>` : ""}
          ${result.errors?.length && result.executed !== false ? `<ul class="rr-problems">${result.errors.slice(0, 10).map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : ""}
          <details class="rr-trace" ${result.trace?.length < 40 ? "open" : ""}><summary>Step-by-step trace (${result.trace?.length || 0} steps)</summary><table class="rr-grid compact"><thead><tr><th>Step</th><th>Variable</th><th>Value</th><th>Detail</th></tr></thead><tbody>
            ${(result.trace || []).map((step) => `<tr class="${step.error ? "rr-bad" : step.skipped ? "rr-skip" : ""}"><td>${esc(step.step)}${step.index != null ? ` ${step.index + 1}` : ""}</td><td><code>${esc(step.variable || step.target || "")}</code></td><td>${step.step === "precondition" ? (step.met ? "met" : "not met") : esc(formatValue(step.value))}</td><td class="rr-muted">${esc(step.error || (step.skipped ? "skipped: pre-condition not met" : step.from ? `from ${step.from}` : step.keys ? Object.entries(step.keys).map(([k, v]) => `${k}=${v}`).join(", ") : step.detail ? step.detail.map((d) => `${d.field} ${d.op} ${d.value} → ${d.met ? "yes" : "no"}`).join("; ") : ""))}</td></tr>`).join("")}
          </tbody></table></details>
          ${result.literals?.length ? `<p class="rr-muted">Read as text: ${esc(result.literals.join(", "))}</p>` : ""}
        </div>` : ""}
      </section>
    </div>`;
  }

  const formatValue = (value) => (value === null || value === undefined ? "∅ blank" : typeof value === "number" ? (Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6)) : typeof value === "boolean" ? (value ? "true" : "false") : String(value));

  function renderConfirm() {
    const editor = state.editor;
    const def = editor.def;
    const isNew = editor.mode === "new";
    const isVersion = editor.mode === "version";
    return `<section class="rr-card rr-confirm">
      <h4>Confirm Setup</h4>
      ${editor.errors.length ? `<p class="rr-warn">There ${editor.errors.length === 1 ? "is 1 error" : `are ${editor.errors.length} errors`} to correct before saving. <button type="button" class="text-action" data-ed="goto" data-section="${esc(editor.errors[0].section)}" data-index="${editor.errors[0].index ?? ""}">Go to the first one</button></p>` : '<p class="rr-ok">✓ Ready to save.</p>'}
      <dl class="rr-facts"><div><dt>Set</dt><dd><code>${esc(def.id)}</code> · ${esc(def.name)}</dd></div>
        <div><dt>Version</dt><dd>${isNew ? "1 (new set)" : isVersion ? `${editor.nextVersion} (new version)` : `${def.version} (overwrite)`}</dd></div>
        <div><dt>Effective date</dt><dd>${showDate(def.effectiveDate)}${def.effectiveDate > today() ? " · used from that date" : " · in force now"}</dd></div></dl>
      <p class="rr-hint">At quote time the newest version whose effective date has arrived is used. Products choose a set in <b>Product rating</b>.</p>
      <div class="rr-confirm-actions">
        ${isNew ? `<button type="button" class="button button-primary" data-ed="save" data-how="create" ${editor.errors.length ? "disabled" : ""}>Create set</button>`
        : isVersion ? `<button type="button" class="button button-primary" data-ed="save" data-how="version" ${editor.errors.length ? "disabled" : ""}>Save as version ${editor.nextVersion}</button>`
        : `<button type="button" class="button button-primary" data-ed="save" data-how="update" ${editor.errors.length ? "disabled" : ""}>Save version ${def.version}</button><button type="button" class="button button-outline" data-ed="save" data-how="version" ${editor.errors.length ? "disabled" : ""}>Save as new version ${editor.nextVersion}</button>`}
      </div>
    </section>`;
  }

  /* --- editor events */

  let validateTimer = null;
  function validateSoon(delay = 500) {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(async () => {
      const editor = state.editor;
      if (!editor) return;
      try {
        const result = await call("/api/rr/validate", json("POST", editor.def));
        if (state.editor !== editor) return;
        const before = JSON.stringify(editor.errors);
        editor.errors = result.errors; editor.warnings = result.warnings; editor.checked = true;
        if (before !== JSON.stringify(editor.errors) || !document.activeElement?.closest?.("#rrModal")) refreshChrome();
        else refreshChrome();
      } catch (error) { /* keep editing; save will report */ }
    }, delay);
  }

  /** Re-render only the banner, nav counts and footer, so the field being typed in keeps focus. */
  function refreshChrome() {
    const active = document.activeElement;
    const key = active && active.closest?.("#rrModal") ? { sel: selectorOf(active), start: active.selectionStart, end: active.selectionEnd } : null;
    const scroll = $("#rrEdMain")?.scrollTop;
    renderEditor();
    if ($("#rrEdMain") && scroll != null) $("#rrEdMain").scrollTop = scroll;
    if (key?.sel) { const element = $(key.sel, $("#rrModal")); if (element) { element.focus(); try { element.setSelectionRange(key.start, key.end); } catch { /* not a text input */ } } }
  }

  function selectorOf(element) {
    for (const attr of ["data-def", "data-in", "data-out", "data-fx", "data-cond", "data-test", "data-ed"]) {
      if (element.hasAttribute(attr)) {
        let selector = `[${attr}="${CSS.escape(element.getAttribute(attr))}"]`;
        for (const extra of ["data-k", "data-i"]) if (element.hasAttribute(extra)) selector += `[${extra}="${CSS.escape(element.getAttribute(extra))}"]`;
        return selector;
      }
    }
    return null;
  }

  function conditionRows(path) {
    const def = state.editor.def;
    if (path === "pre") return def.preconditions.rows;
    return def.formulas[Number(path.slice(1))].precondition.rows;
  }

  function bindEditor(modal) {
    modal.addEventListener("input", (event) => onEdit(event, false));
    modal.addEventListener("change", (event) => onEdit(event, true));
    modal.addEventListener("click", onEditorClick);
    modal.addEventListener("mousedown", (event) => { if (event.target === modal) closeEditor(); });
    document.addEventListener("keydown", (event) => { if (event.key === "Escape" && state.editor && !$("#rrModal").classList.contains("hidden") && !document.querySelector(".app-dialog-overlay, .rr-picker")) closeEditor(); });
    // drag to sort formulas
    let dragFrom = null;
    modal.addEventListener("dragstart", (event) => { const card = event.target.closest?.("[data-formula]"); if (card) { dragFrom = Number(card.dataset.formula); event.dataTransfer.effectAllowed = "move"; card.classList.add("dragging"); } });
    modal.addEventListener("dragover", (event) => { if (dragFrom != null && event.target.closest?.("[data-formula]")) event.preventDefault(); });
    modal.addEventListener("drop", (event) => {
      const card = event.target.closest?.("[data-formula]");
      if (dragFrom == null || !card) return;
      event.preventDefault();
      moveFormula(dragFrom, Number(card.dataset.formula));
      dragFrom = null;
    });
    modal.addEventListener("dragend", () => { dragFrom = null; });
  }

  function moveFormula(from, to) {
    const list = state.editor.def.formulas;
    if (to < 0 || to >= list.length || from === to) return;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    refreshChrome(); validateSoon();
  }

  function onEdit(event, committed) {
    const editor = state.editor;
    if (!editor || readOnly()) { if (event.target.dataset.test != null && editor) editor.test.values[event.target.dataset.test] = event.target.value; return; }
    const target = event.target;
    const def = editor.def;
    const value = target.type === "checkbox" ? target.checked : target.value;
    let rerender = false;
    if (target.dataset.def) {
      const key = target.dataset.def;
      if (key === "repeatOn") def.repeat.on = value; else def[key] = key === "id" ? value.trim() : value;
    } else if (target.dataset.yn) {
      if (!target.checked) return;
      if (target.dataset.yn === "repeat") def.repeat.enabled = value === "1";
      if (target.dataset.yn === "pre") { def.preconditions.enabled = value === "1"; if (def.preconditions.enabled && !def.preconditions.rows.length) def.preconditions.rows.push({ field: "", op: "EQ", value: "", logic: "AND" }); }
      rerender = true;
    } else if (target.dataset.in != null) {
      def.inputs[Number(target.dataset.in)][target.dataset.k] = value;
    } else if (target.dataset.out != null) {
      def.outputs[Number(target.dataset.out)][target.dataset.k] = value;
    } else if (target.dataset.cond) {
      conditionRows(target.dataset.cond)[Number(target.dataset.i)][target.dataset.k] = value;
      if (target.dataset.k === "op") rerender = true;
    } else if (target.dataset.fx != null) {
      const formula = def.formulas[Number(target.dataset.fx)];
      const key = target.dataset.k;
      if (key === "pre") { formula.precondition.enabled = value; if (value && !formula.precondition.rows.length) formula.precondition.rows.push({ field: "", op: "EQ", value: "", logic: "AND" }); rerender = true; }
      else if (key === "expression" || key === "variable") { formula[key] = value; const header = target.closest(".rr-formula")?.querySelector(".rr-fx"); if (header) header.innerHTML = formulaTitle(formula); if (key === "expression") { const lines = target.parentElement.querySelector("ol"); if (lines) lines.innerHTML = value.split("\n").map(() => "<li></li>").join(""); } }
      else { formula.dt ||= {}; formula.dt[key] = value; if (key === "table") formula.expression = value; if (committed && ["lookupType", "table"].includes(key)) rerender = true; }
    } else if (target.dataset.test != null) {
      editor.test.values[target.dataset.test] = value; return;
    } else if (target.dataset.ed === "find") {
      editor.find = value; refreshChrome(); return;
    } else if (target.dataset.ed === "var-find") {
      editor.varFind = value; refreshChrome(); return;
    } else if (target.dataset.ed === "add-from-product" && committed) {
      addFromProduct(value); return;
    } else if (target.dataset.ed === "insert-var" && committed && value) {
      insertText(Number(target.dataset.i), value); return;
    } else if (target.dataset.ed === "insert-table" && committed && value) {
      insertText(Number(target.dataset.i), `LookUp( ${value}, `); return;
    } else return;
    if (rerender) refreshChrome();
    validateSoon(committed ? 150 : 600);
  }

  function insertText(index, text) {
    const textarea = $(`textarea[data-fx="${index}"]`, $("#rrModal"));
    const formula = state.editor.def.formulas[index];
    if (!textarea) return;
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    if (text === "\b") {
      const from = start === end ? Math.max(0, start - 1) : start;
      textarea.value = textarea.value.slice(0, from) + textarea.value.slice(end);
      textarea.setSelectionRange(from, from);
    } else {
      textarea.value = textarea.value.slice(0, start) + text + textarea.value.slice(end);
      textarea.setSelectionRange(start + text.length, start + text.length);
    }
    formula.expression = textarea.value;
    textarea.focus();
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function addFromProduct(productId) {
    if (!productId) return;
    try {
      const record = await apiRequest(`/api/products/${encodeURIComponent(productId)}`);
      const def = state.editor.def;
      const have = new Set(def.inputs.map((item) => item.parameter));
      const taken = new Set(def.inputs.map((item) => item.variable.toLowerCase()));
      let added = 0;
      for (const screen of record.configuration.screens || []) for (const field of screen.fields || []) {
        if (!field.id || have.has(field.id) || ["Info text", "Heading", "Divider"].includes(field.type)) continue;
        let name = field.id.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([^A-Za-z])/, "V$1");
        name = name.charAt(0).toUpperCase() + name.slice(1);
        while (taken.has(name.toLowerCase())) name += "_2";
        taken.add(name.toLowerCase()); have.add(field.id);
        def.inputs.push({ variable: name, parameter: field.id, dataType: field.type === "Number" ? "NUMBER" : field.type === "Date" ? "DATE" : "STRING", default: "", key: "", ignoreOnFailure: true });
        added += 1;
      }
      refreshChrome(); validateSoon(100);
      notify(added ? `Added ${plural(added, "input")} from ${record.name}.` : `Every field of ${record.name} is already an input.`);
    } catch (error) { notify(error.message); }
  }

  async function onEditorClick(event) {
    const insert = event.target.closest("[data-ins]");
    if (insert) { insertText(Number(insert.dataset.i), insert.dataset.ins); return; }
    const button = event.target.closest("[data-ed]");
    if (!button || button.tagName === "SELECT" || button.tagName === "INPUT") return;
    const editor = state.editor;
    const def = editor.def;
    const index = button.dataset.i == null ? null : Number(button.dataset.i);
    switch (button.dataset.ed) {
      case "close": closeEditor(); return;
      case "toggle-errors": editor.showErrors = !editor.showErrors; break;
      case "step": {
        const step = Number(button.dataset.step);
        if (step >= 2) { editor.attempted = true; await validateNow(); }
        editor.step = step;
        break;
      }
      case "section": editor.section = button.dataset.section; break;
      case "goto": {
        const section = ["inputs", "formulas", "outputs"].includes(button.dataset.section) ? button.dataset.section : "definition";
        editor.step = 1; editor.section = section; editor.showErrors = false;
        if (section === "formulas" && button.dataset.index !== "") { editor.open.add(Number(button.dataset.index)); editor.find = ""; }
        renderEditor();
        const row = button.dataset.index !== "" ? $(`[data-formula="${button.dataset.index}"], [data-row="${button.dataset.index}"]`, $("#rrModal")) : null;
        row?.scrollIntoView({ block: "center" });
        return;
      }
      case "cond-add": conditionRows(button.dataset.path).push({ field: "", op: "EQ", value: "", logic: "AND" }); break;
      case "cond-del": conditionRows(button.dataset.path).splice(index, 1); break;
      case "add-input": def.inputs.push({ variable: "", parameter: "", dataType: "STRING", default: "", key: "", ignoreOnFailure: true }); break;
      case "del-input": def.inputs.splice(index, 1); break;
      case "pick-param": pickParameter(index); return;
      case "drop-blank": { const key = button.dataset.section; def[key] = def[key].filter((item) => !isBlankRow(key, item)); break; }
      case "add-output": def.outputs.push({ target: "", variable: "", key: "", aggregate: false }); break;
      case "del-output": def.outputs.splice(index, 1); break;
      case "add-formula": editor.sorting = false; def.formulas.push({ variable: "", type: "EX", expression: "", dt: null, precondition: { enabled: false, rows: [] } }); editor.open.add(def.formulas.length - 1); editor.find = ""; break;
      case "add-decision": editor.sorting = false; def.formulas.push({ variable: "", type: "DT", expression: "", dt: { table: "", lookupType: "LOOKUP", rangeKey: "", selection: "Max", default: "" }, precondition: { enabled: false, rows: [] } }); editor.open.add(def.formulas.length - 1); editor.find = ""; break;
      case "toggle-formula": if (editor.sorting) { editor.sorting = false; editor.open = new Set([index]); break; } editor.open.has(index) ? editor.open.delete(index) : editor.open.add(index); break;
      case "expand-all": editor.sorting = false; editor.open = allOpen() ? new Set() : new Set(def.formulas.map((_, i) => i)); break;
      case "sort": editor.sorting = !editor.sorting; if (editor.sorting) editor.open = new Set(); break;
      case "move": moveFormula(index, index + Number(button.dataset.step)); return;
      case "dup-formula": {
        const source = def.formulas[index];
        const taken = new Set(def.formulas.map((item) => item.variable.toLowerCase()));
        let name = source.variable ? `${source.variable}_2` : "";
        for (let n = 3; name && taken.has(name.toLowerCase()); n += 1) name = `${source.variable}_${n}`;
        def.formulas.splice(index + 1, 0, structuredClone({ ...source, variable: name }));
        editor.open = new Set([...editor.open].map((i) => (i > index ? i + 1 : i)).concat(index + 1));
        break;
      }
      case "del-formula": def.formulas.splice(index, 1); editor.open = new Set([...editor.open].filter((i) => i !== index).map((i) => (i > index ? i - 1 : i))); break;
      case "edit-dt": openTable("edit", button.dataset.id, Number(button.dataset.version)); return;
      case "run-test": await runTest(); return;
      case "save": await saveSet(button.dataset.how); return;
      default: return;
    }
    refreshChrome();
    if (!["section", "toggle-formula", "expand-all", "toggle-errors", "step", "sort"].includes(button.dataset.ed)) validateSoon(150);
  }

  async function validateNow() {
    clearTimeout(validateTimer);
    try {
      const result = await call("/api/rr/validate", json("POST", state.editor.def));
      Object.assign(state.editor, { errors: result.errors, warnings: result.warnings, checked: true });
    } catch (error) { notify(error.message); }
  }

  async function runTest() {
    const editor = state.editor;
    $$("[data-test]", $("#rrModal")).forEach((input) => { editor.test.values[input.dataset.test] = input.value; });
    try {
      editor.test.result = await call("/api/rr/test", json("POST", { definition: editor.def, values: editor.test.values }));
    } catch (error) { editor.test.result = { executed: false, reason: error.message, outputs: {}, trace: [] }; }
    refreshChrome();
  }

  async function saveSet(how) {
    const editor = state.editor;
    if (editor.saving) return;
    editor.saving = true;
    try {
      const def = editor.def;
      let result;
      if (how === "create") result = await call("/api/rr/sets", json("POST", def));
      else result = await call(setPath(editor.original.id, editor.original.version), json("PUT", { ...def, newVersion: how === "version" }));
      state.editor = null; renderEditor();
      state.expanded.add(result.id);
      await refresh();
      notify(`${result.id} v${result.version} saved.${result.warnings?.length ? ` ${plural(result.warnings.length, "note")} to look at.` : ""}`);
    } catch (error) {
      editor.saving = false;
      if (error.errors?.length) { editor.errors = error.errors; editor.checked = true; editor.showErrors = true; editor.step = 1; refreshChrome(); }
      notify(error.message);
    }
  }

  async function closeEditor() {
    if (!state.editor) return;
    if (!readOnly() && JSON.stringify(state.editor.def) !== state.editor.snapshot) {
      const leave = await askConfirm({ title: "Close the editor?", message: "Unsaved changes to this set are lost.", confirmLabel: "Close", danger: true });
      if (!leave) return;
    }
    clearTimeout(validateTimer);
    state.editor = null; renderEditor();
  }

  /* --- parameter picker (Code / Description search, like the back-office popup) */

  function pickParameter(index) {
    const params = state.meta?.parameters || [];
    const overlay = document.createElement("section");
    overlay.className = "mx-modal-overlay rr-picker";
    overlay.innerHTML = `<div class="rr-picker-box" role="dialog" aria-label="Choose a parameter"><header><strong>Rating Parameter</strong><button type="button" class="mx-close" data-close>×</button></header>
      <div class="rr-picker-search"><input placeholder="Search Code" data-q="code" /><input placeholder="Search Description" data-q="desc" /></div>
      <div class="rr-picker-list"><table class="rr-grid compact"><thead><tr><th>Code</th><th>Description</th><th>Products</th></tr></thead><tbody></tbody></table></div></div>`;
    document.body.append(overlay);
    const body = overlay.querySelector("tbody");
    const draw = () => {
      const code = overlay.querySelector("[data-q=code]").value.toLowerCase();
      const desc = overlay.querySelector("[data-q=desc]").value.toLowerCase();
      body.innerHTML = params.filter((item) => item.code.toLowerCase().includes(code) && item.description.toLowerCase().includes(desc)).slice(0, 300)
        .map((item) => `<tr data-code="${esc(item.code)}" tabindex="0"><td><code>${esc(item.code)}</code></td><td>${esc(item.description)}</td><td class="rr-muted">${esc(item.type === "System" ? "System" : item.products.slice(0, 2).join(", "))}</td></tr>`).join("") || `<tr><td colspan="3" class="rr-muted">No match.</td></tr>`;
    };
    const close = () => overlay.remove();
    const choose = (code) => {
      const item = params.find((entry) => entry.code === code);
      const input = state.editor.def.inputs[index];
      input.parameter = code;
      if (!input.variable) input.variable = code.replace(/[^A-Za-z0-9_]/g, "_").replace(/^./, (c) => c.toUpperCase());
      if (item?.type === "Number") input.dataType = "NUMBER"; else if (item?.type === "Date") input.dataType = "DATE";
      close(); refreshChrome(); validateSoon(100);
    };
    overlay.addEventListener("input", draw);
    overlay.addEventListener("click", (event) => { if (event.target === overlay || event.target.closest("[data-close]")) close(); const row = event.target.closest("tr[data-code]"); if (row) choose(row.dataset.code); });
    overlay.addEventListener("keydown", (event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } if (event.key === "Enter" && event.target.dataset.code) choose(event.target.dataset.code); });
    draw();
    overlay.querySelector("[data-q=code]").focus();
  }

  /* ------------------------------------------------------------ decision table editor */

  async function openTable(mode, id, version) {
    let table = { id: "", description: "", effectiveDate: today(), reason: "", keys: ["Key1"], hkey: "", hvalues: [], rows: [["", ""]] };
    try { if (id) table = await call(tablePath(id, version)); } catch (error) { notify(error.message); return; }
    if (mode === "version") { table.effectiveDate = today(); table.reason = ""; }
    const top = Math.max(-1, ...state.tables.filter((entry) => entry.id === table.id).map((entry) => entry.version));
    state.dt = { mode, original: id ? { id: table.id, version: table.version } : null, table, page: 0, filter: "", nextVersion: top + 1, error: "", pasting: false, snapshot: JSON.stringify(table) };
    let modal = $("#rrDtModal");
    if (!modal) {
      modal = document.createElement("section");
      modal.id = "rrDtModal"; modal.className = "mx-modal-overlay rr-overlay rr-dt-overlay";
      modal.innerHTML = `<div class="rr-modal rr-dt-modal" id="rrDtBody"></div>`;
      document.body.append(modal);
      bindTable(modal);
    }
    modal.classList.remove("hidden");
    renderTableEditor();
  }

  const dtRead = () => state.dt?.mode === "view";

  function tableRows() {
    const dt = state.dt;
    const filter = dt.filter.trim().toLowerCase();
    const indexed = dt.table.rows.map((row, index) => [row, index]);
    return filter ? indexed.filter(([row]) => row.some((cell) => String(cell).toLowerCase().includes(filter))) : indexed;
  }

  function renderTableEditor() {
    const dt = state.dt;
    const modal = $("#rrDtModal");
    if (!dt) { modal?.classList.add("hidden"); return; }
    const table = dt.table;
    const columns = [...table.keys, ...(table.hvalues.length ? table.hvalues.map((h) => `${table.hkey || "col"}=${h}`) : ["Value"])];
    const rows = tableRows();
    const pages = Math.max(1, Math.ceil(rows.length / DT_PAGE));
    dt.page = Math.min(dt.page, pages - 1);
    const shown = rows.slice(dt.page * DT_PAGE, dt.page * DT_PAGE + DT_PAGE);
    const ro = dtRead() ? "disabled" : "";
    $("#rrDtBody").innerHTML = `
      ${dt.error ? `<div class="rr-banner" role="alert">${esc(dt.error)}</div>` : ""}
      <header class="rr-ed-head"><div><span class="mx-kicker">DECISION TABLE${dtRead() ? " · VIEW ONLY" : ""}</span><h3>${dt.mode === "new" ? "New decision table" : dt.mode === "version" ? `New version of ${esc(table.id)} (v${dt.nextVersion})` : `${esc(table.id)} · v${table.version}`}</h3></div><button type="button" class="mx-close" data-dt="close" aria-label="Close">×</button></header>
      <div class="rr-form">
        <label>Decision Table ID <b>*</b><input data-dtf="id" value="${esc(table.id)}" ${dt.mode === "new" ? "" : "readonly"} placeholder="e.g. Mot_BaseRate_DT" /></label>
        <label>Description<input data-dtf="description" value="${esc(table.description)}" ${ro} /></label>
        <label>Effective Date <b>*</b><input type="date" data-dtf="effectiveDate" value="${esc(table.effectiveDate)}" ${ro} /></label>
        <label>Reason For Versioning<input data-dtf="reason" value="${esc(table.reason)}" ${ro} /></label>
      </div>
      <div class="rr-dt-keys"><span class="field-caption">KEY COLUMNS (matched by variable name)</span>
        ${table.keys.map((key, index) => `<span class="rr-key"><input data-dtkey="${index}" value="${esc(key)}" ${ro} aria-label="Key ${index + 1}" />${dtRead() || table.keys.length < 2 ? "" : `<button type="button" data-dt="del-key" data-i="${index}" title="Remove key">×</button>`}</span>`).join("")}
        ${dtRead() ? "" : `<button type="button" class="button button-outline button-small" data-dt="add-key">＋ Key</button>`}
        <label class="rr-check"><input type="checkbox" data-dt="hmode" ${table.hvalues.length ? "checked" : ""} ${ro} /> Value columns by a horizontal key (HLOOKUP)</label>
        ${table.hvalues.length ? `<label class="rr-inline">Horizontal key<input data-dtf="hkey" value="${esc(table.hkey)}" ${ro} /></label><label class="rr-inline wide">Column values<input data-dtf="hvalues" value="${esc(table.hvalues.join(", "))}" ${ro} /></label>` : ""}
      </div>
      <div class="rr-dt-tools"><input type="search" data-dt="filter" value="${esc(dt.filter)}" placeholder="Filter rows" aria-label="Filter rows" />
        <span class="rr-muted">${rows.length.toLocaleString()} of ${table.rows.length.toLocaleString()} rows · page ${dt.page + 1}/${pages}</span>
        <button type="button" class="button button-outline button-small" data-dt="page" data-step="-1" ${dt.page ? "" : "disabled"}>‹</button><button type="button" class="button button-outline button-small" data-dt="page" data-step="1" ${dt.page < pages - 1 ? "" : "disabled"}>›</button>
        ${dtRead() ? "" : `<button type="button" class="button button-outline button-small" data-dt="add-row">＋ Add row</button><button type="button" class="button button-outline button-small" data-dt="paste">⎘ Paste from Excel</button>`}</div>
      ${dt.pasting ? `<div class="rr-paste"><textarea data-dt="paste-text" rows="6" placeholder="Copy cells in Excel (keys then value, one row per line) and paste here"></textarea><span><button type="button" class="button button-primary button-small" data-dt="paste-add">Add rows</button><button type="button" class="button button-outline button-small" data-dt="paste-replace">Replace all rows</button><button type="button" class="text-action" data-dt="paste">Cancel</button></span></div>` : ""}
      <div class="rr-dt-grid"><table class="rr-grid compact"><thead><tr><th>#</th>${columns.map((column, index) => `<th class="${index < table.keys.length ? "key" : ""}">${esc(column)}</th>`).join("")}<th></th></tr></thead><tbody>
        ${shown.map(([row, rowIndex]) => `<tr><td class="rr-num">${rowIndex + 1}</td>${columns.map((_, col) => `<td><input data-cell="${rowIndex}" data-col="${col}" value="${esc(row[col] ?? "")}" ${ro} /></td>`).join("")}<td>${dtRead() ? "" : `<button type="button" class="mx-icon danger" data-dt="del-row" data-i="${rowIndex}" title="Delete row">${ICON_TRASH}</button>`}</td></tr>`).join("")}
      </tbody></table></div>
      <footer class="rr-ed-foot"><span class="rr-foot-note">${dt.mode === "edit" ? `Saving overwrites v${table.version}; “Save as new version” keeps it.` : ""}</span>
        <button type="button" class="button button-outline button-small" data-dt="close">${dtRead() ? "Close" : "Cancel"}</button>
        ${dtRead() ? "" : dt.mode === "edit" ? `<button type="button" class="button button-outline button-small" data-dt="save" data-how="version">Save as version ${dt.nextVersion}</button><button type="button" class="button button-primary button-small" data-dt="save" data-how="update">Save</button>`
          : `<button type="button" class="button button-primary button-small" data-dt="save" data-how="${dt.mode === "version" ? "version" : "create"}">${dt.mode === "version" ? `Save as version ${dt.nextVersion}` : "Create table"}</button>`}
      </footer>`;
  }

  function bindTable(modal) {
    modal.addEventListener("input", (event) => {
      const dt = state.dt;
      if (!dt || dtRead()) return;
      const target = event.target;
      const table = dt.table;
      if (target.dataset.dtf) {
        const key = target.dataset.dtf;
        if (key === "hvalues") table.hvalues = target.value.split(",").map((part) => part.trim()).filter(Boolean);
        else table[key] = target.value;
      } else if (target.dataset.dtkey != null) table.keys[Number(target.dataset.dtkey)] = target.value.trim();
      else if (target.dataset.cell != null) { const row = table.rows[Number(target.dataset.cell)]; row[Number(target.dataset.col)] = target.value; }
      else if (target.dataset.dt === "filter") { dt.filter = target.value; dt.page = 0; const position = target.selectionStart; renderTableEditor(); const box = $("[data-dt=filter]", modal); box.focus(); box.setSelectionRange(position, position); }
    });
    modal.addEventListener("change", (event) => {
      const dt = state.dt;
      if (!dt || dtRead()) return;
      if (event.target.dataset.dt === "hmode") {
        const table = dt.table;
        if (event.target.checked) { table.hkey = table.hkey || "Band"; table.hvalues = ["A", "B"]; table.rows = table.rows.map((row) => [...row.slice(0, table.keys.length), row[table.keys.length] ?? "", ""]); }
        else { table.hvalues = []; table.hkey = ""; table.rows = table.rows.map((row) => row.slice(0, table.keys.length + 1)); }
        renderTableEditor();
      }
      if (event.target.dataset.dtf === "hvalues") { fitRows(dt.table); renderTableEditor(); }
    });
    modal.addEventListener("mousedown", (event) => { if (event.target === modal) closeTable(); });
    modal.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-dt]");
      if (!button || button.tagName === "INPUT") return;
      const dt = state.dt;
      const table = dt.table;
      const width = table.keys.length + Math.max(1, table.hvalues.length);
      switch (button.dataset.dt) {
        case "close": closeTable(); return;
        case "page": dt.page += Number(button.dataset.step); break;
        case "add-key": table.keys.push(`Key${table.keys.length + 1}`); table.rows = table.rows.map((row) => [...row.slice(0, table.keys.length - 1), "*", ...row.slice(table.keys.length - 1)]); break;
        case "del-key": { const index = Number(button.dataset.i); table.keys.splice(index, 1); table.rows = table.rows.map((row) => row.filter((_, col) => col !== index)); break; }
        case "add-row": table.rows.push(Array(width).fill("")); dt.filter = ""; dt.page = Math.floor((table.rows.length - 1) / DT_PAGE); break;
        case "del-row": table.rows.splice(Number(button.dataset.i), 1); break;
        case "paste": dt.pasting = !dt.pasting; break;
        case "paste-add": case "paste-replace": {
          const text = $("[data-dt=paste-text]", modal).value;
          const rows = text.split(/\r?\n/).map((line) => line.split("\t").map((cell) => cell.trim())).filter((row) => row.some(Boolean)).map((row) => [...row, ...Array(Math.max(0, width - row.length)).fill("")].slice(0, width));
          if (!rows.length) { notify("Nothing to paste."); return; }
          table.rows = button.dataset.dt === "paste-replace" ? rows : [...table.rows, ...rows];
          dt.pasting = false; notify(`${rows.length.toLocaleString()} rows ${button.dataset.dt === "paste-replace" ? "now in the table" : "added"}.`);
          break;
        }
        case "save": await saveTable(button.dataset.how); return;
        default: return;
      }
      renderTableEditor();
    });
  }

  /** Every row has one cell per key plus one per value column (1, or one per horizontal value). */
  function fitRows(table) {
    const width = table.keys.length + Math.max(1, table.hvalues.length);
    table.rows = table.rows.map((row) => (row.length === width ? row : [...row, ...Array(Math.max(0, width - row.length)).fill("")].slice(0, width)));
  }

  async function saveTable(how) {
    const dt = state.dt;
    try {
      fitRows(dt.table);
      const body = { ...dt.table, rows: dt.table.rows };
      const result = how === "create" ? await call("/api/rr/tables", json("POST", body)) : await call(tablePath(dt.original.id, dt.original.version), json("PUT", { ...body, newVersion: how === "version" }));
      state.dt = null; renderTableEditor();
      await loadAll();
      if (state.editor) refreshChrome(); else render();
      notify(`${result.id} v${result.version} saved.`);
    } catch (error) {
      dt.error = error.errors?.length ? error.errors.map((item) => item.message).join(" ") : error.message;
      renderTableEditor();
    }
  }

  async function closeTable() {
    if (!state.dt) return;
    if (!dtRead() && JSON.stringify(state.dt.table) !== state.dt.snapshot && !await askConfirm({ title: "Close the decision table?", message: "Unsaved changes are lost.", confirmLabel: "Close", danger: true })) return;
    state.dt = null; renderTableEditor();
  }

  /* ------------------------------------------------------------ product rating band (Rating Engine view) */

  async function productBand() {
    const band = $("#rrProductBand");
    if (!band) return;
    if (!state.loaded) { try { await loadAll(); } catch { band.innerHTML = '<p class="rr-muted">Rule &amp; Rating Engine not available: restart <code>python3 server.py</code>.</p>'; return; } }
    const chosen = product.rating.ruleSetId || "";
    const ids = [...new Map(state.sets.map((set) => [set.id, set])).values()];
    const current = state.sets.find((set) => set.id === chosen);
    const active = state.sets.filter((set) => set.id === chosen && set.effectiveDate <= today()).sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || b.version - a.version)[0];
    band.innerHTML = `<div class="rr-band"><div><span class="rating-label">RATING SET (RULE &amp; RATING ENGINE)</span>
      <p>${chosen ? `Premium comes from <b>${esc(chosen)}</b>${active ? ` v${active.version} (effective ${showDate(active.effectiveDate)})` : " — no version in force yet"}. Its <code>BasePremium</code> replaces sum insured × base rate; plan factors, fees and add-ons still apply. A <code>DECLINE</code> decision closes every plan.` : "Not used: the premium is sum insured × base rate × rule factors + fees (below)."}</p></div>
      <label class="rr-band-pick">Rating set<select id="rrProductSet"><option value="">None · use base rate</option>${ids.map((set) => `<option value="${esc(set.id)}" ${set.id === chosen ? "selected" : ""}>${esc(set.id)} · ${esc(set.name)}</option>`).join("")}${chosen && !current ? `<option value="${esc(chosen)}" selected>${esc(chosen)} (missing)</option>` : ""}</select></label>
      ${chosen && current ? `<button type="button" class="button button-outline button-small" id="rrOpenProductSet">Open set ↗</button>` : `<button type="button" class="button button-outline button-small" id="rrGoSets">Rule &amp; Rating Engine ↗</button>`}</div>`;
    $("#rrProductSet").addEventListener("change", (event) => {
      product.rating.ruleSetId = event.target.value || undefined;
      if (!product.rating.ruleSetId) delete product.rating.ruleSetId;
      persist(); renderRating(); productBand();
      notify(event.target.value ? `${event.target.value} now prices ${product.productName} on the storefront.` : "Back to the base-rate formula.");
    });
    $("#rrOpenProductSet")?.addEventListener("click", () => { navigate("rules"); show("sets").then(() => openEditor("view", chosen, (active || current).version)); });
    $("#rrGoSets")?.addEventListener("click", () => { navigate("rules"); show("sets"); });
  }

  /* ------------------------------------------------------------ auxiliary masters: bulk upload */

  const bulk = { file: null, mode: "merge", result: null, busy: false };

  function openBulk() {
    Object.assign(bulk, { file: null, mode: "merge", result: null, busy: false });
    let modal = $("#mxBulkModal");
    if (!modal) {
      modal = document.createElement("section");
      modal.id = "mxBulkModal"; modal.className = "mx-modal-overlay";
      modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true"); modal.setAttribute("aria-label", "Bulk upload masters");
      modal.innerHTML = '<div class="mx-modal mx-bulk-modal" id="mxBulkBody"></div>';
      document.body.append(modal);
      modal.addEventListener("mousedown", (event) => { if (event.target === modal) closeBulk(); });
      modal.addEventListener("click", onBulkClick);
      modal.addEventListener("change", (event) => {
        if (event.target.name === "mx-bulk-mode") { bulk.mode = event.target.value; if (bulk.file) previewBulk(); else renderBulk(); }
        if (event.target.matches("[data-bulk-file]") && event.target.files?.[0]) { bulk.file = event.target.files[0]; previewBulk(); }
      });
      modal.addEventListener("dragover", (event) => { if (event.target.closest(".mx-bulk-drop")) { event.preventDefault(); event.target.closest(".mx-bulk-drop").classList.add("over"); } });
      modal.addEventListener("dragleave", (event) => event.target.closest?.(".mx-bulk-drop")?.classList.remove("over"));
      modal.addEventListener("drop", (event) => { const drop = event.target.closest(".mx-bulk-drop"); if (!drop) return; event.preventDefault(); const file = event.dataTransfer.files?.[0]; if (file) { bulk.file = file; previewBulk(); } });
      document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("#mxBulkModal").classList.contains("hidden")) closeBulk(); });
    }
    modal.classList.remove("hidden");
    renderBulk();
  }

  function closeBulk() { $("#mxBulkModal")?.classList.add("hidden"); }

  function renderBulk() {
    const result = bulk.result;
    const failed = result && !result.ok;
    const plan = result?.plan || [];
    $("#mxBulkBody").innerHTML = `
      <header class="mx-detail-head"><button type="button" class="mx-close" data-bulk="close" aria-label="Close">×</button><div><span class="mx-kicker">AUXILIARY MASTERS</span><h3>Bulk upload</h3><p>One row per value. Rows with the same <b>Master Code</b> make one master. Nothing is saved until you press Import, and nothing at all if any row has an error.</p></div></header>
      <label class="mx-bulk-drop"><input type="file" accept=".xlsx,.csv,.xls" data-bulk-file hidden /><strong>${bulk.file ? esc(bulk.file.name) : "Drop an Excel or CSV file here, or click to choose"}</strong><span>${bulk.file ? `${Math.max(1, Math.round(bulk.file.size / 1024))} KB · choose another file to replace it` : ".xlsx or .csv · columns: Master Code, Master Name, Master Description, Status, Product Tags, Linked Master Code, Value Code, Value Description, Parent Value Code"}</span></label>
      <div class="mx-bulk-opts"><span class="field-caption">WHEN A MASTER EXISTS</span>
        <label><input type="radio" name="mx-bulk-mode" value="merge" ${bulk.mode === "merge" ? "checked" : ""} /> Merge: add new values, update descriptions, keep the rest</label>
        <label><input type="radio" name="mx-bulk-mode" value="replace" ${bulk.mode === "replace" ? "checked" : ""} /> Replace: the file's values only</label>
        <a class="text-action" href="/api/masters/export?template=1" download>⇩ Download template</a><a class="text-action" href="/api/masters/export" download>⇩ Download current masters</a></div>
      ${bulk.busy ? '<p class="rr-muted">Checking the file…</p>' : ""}
      ${result ? `<div class="mx-bulk-summary"><span>${result.summary.create} new</span><span>${result.summary.update} updated</span><span>${result.summary.unchanged} unchanged</span><span>${result.summary.values} values added or changed</span>${failed ? `<span class="bad">${plan.filter((entry) => entry.errors.length).length + result.problems.length} with errors</span>` : ""}</div>
        ${result.problems.length ? `<ul class="rr-problems">${result.problems.map((text) => `<li>${esc(text)}</li>`).join("")}</ul>` : ""}
        ${plan.length ? `<div class="mx-table-wrap"><table class="rr-table mx-bulk-table"><thead><tr><th>Rows</th><th>Master code</th><th>Name</th><th>Action</th><th>Values</th><th>Problems</th></tr></thead><tbody>
          ${plan.map((entry) => `<tr class="${entry.errors.length ? "bad" : ""}"><td>${esc(entry.rows)}</td><td><code>${esc(entry.code)}</code></td><td>${esc(entry.name || "")}</td><td>${entry.action === "create" ? '<span class="rr-chip">new</span>' : entry.action === "update" ? '<span class="rr-chip alt">update</span>' : '<span class="rr-muted">no change</span>'}</td>
            <td>${entry.added ? `+${entry.added}` : ""}${entry.updated ? ` ~${entry.updated}` : ""}${entry.removed ? ` −${entry.removed}` : ""}${!entry.added && !entry.updated && !entry.removed ? "—" : ""}</td><td class="err">${entry.errors.map(esc).join("<br>") || '<span class="rr-ok">✓</span>'}</td></tr>`).join("")}
        </tbody></table></div>` : ""}` : ""}
      <div class="mx-bulk-foot"><button type="button" class="button button-outline button-small" data-bulk="close">${result?.saved ? "Done" : "Cancel"}</button>
        ${result && !result.saved ? `<button type="button" class="button button-primary button-small" data-bulk="import" ${failed || bulk.busy || (!result.summary.create && !result.summary.update) ? "disabled" : ""}>Import ${result.summary.create + result.summary.update} master${result.summary.create + result.summary.update === 1 ? "" : "s"}</button>` : ""}</div>`;
  }

  async function sendBulk(dryRun) {
    bulk.busy = true; renderBulk();
    const response = await fetch(`/api/masters/import?name=${encodeURIComponent(bulk.file.name)}&mode=${bulk.mode}${dryRun ? "&dryRun=1" : ""}`, { method: "POST", body: bulk.file });
    const result = await response.json().catch(() => ({}));
    bulk.busy = false;
    if (!result.plan) { bulk.result = { ok: false, saved: false, plan: [], problems: [result.error || `Upload failed (${response.status}).`], summary: { create: 0, update: 0, unchanged: 0, values: 0 } }; renderBulk(); return null; }
    bulk.result = result; renderBulk();
    return result;
  }

  async function previewBulk() { try { await sendBulk(true); } catch (error) { bulk.busy = false; notify(error.message); renderBulk(); } }

  async function onBulkClick(event) {
    const button = event.target.closest("[data-bulk]");
    if (!button) return;
    if (button.dataset.bulk === "close") { closeBulk(); return; }
    if (button.dataset.bulk === "import" && bulk.file) {
      const result = await sendBulk(false);
      if (result?.saved) {
        await loadMasters(); renderReferenceLists();
        state.meta = null;
        notify(`Imported: ${result.summary.create} new, ${result.summary.update} updated master${result.summary.create + result.summary.update === 1 ? "" : "s"}.`);
      }
    }
  }

  /* ------------------------------------------------------------ init */

  function init() {
    $("#bulkMastersButton")?.addEventListener("click", openBulk);
    if (!$("#rrRoot")) return;
    bindPage();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();

  window.RR = { show, productBand, refresh, state };
})();
