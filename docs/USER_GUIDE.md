# Product Studio: User guide

This guide is for the people who configure products and run the POC demo.
It doesn't assume any coding knowledge.
To install and start the application, see the [README](../README.md).
To build a whole product from scratch, with every value to type, follow [BUILD_A_PRODUCT.md](BUILD_A_PRODUCT.md).
To understand how each part works before a demo, read [HOW_IT_WORKS.md](HOW_IT_WORKS.md).

---

## 1. The screen at a glance

**Sidebar**, from top to bottom:

| Section | What it is for |
|---|---|
| **Products**: All products, Overview | Pick or create a product; see its seven set-up steps with live counts. Every product starts **Active**; the switch on its card in **All products** turns it off (its setup is kept) or back on |
| **Set up · in this order** (1–6) | The modules, numbered in the order you normally work through them |
| **Share**: Client access, Client view | Decide what an invited client editor may change, and see their landing page |

**Top bar:**

| Control | Meaning |
|---|---|
| Badge (Saved / Unsaved) | Changes save automatically about half a second after you stop typing |
| **Product** | Switch between products. Each one is saved separately |
| **Customer preview** | Run a journey as a customer would, with live validation, rules, APIs and the quote or confirmation. If the product has several modules, you first choose which one |
| **Save product** | Save immediately (normally not needed) |
| **Account menu** (your name, top right) | **See the studio as Admin** (full access) or **Client editor** (only the modules switched on in *Client access*; a yellow banner reminds you, and **Back to admin** leaves). Also: *Client access settings*, *Download as JSON*, *Load from JSON* |

The line at the bottom of the sidebar shows where work is going: **Python server · /api** when the server is running, or **Local simulator** when the page is opened without it.

There are three kinds of people:

- the **admin** builds products;
- the **client editor** changes only the modules shared with them;
- the **customer** only fills in the screens and gets a quote.

---

## 2. Building a product, step by step

### Step 1: Auxiliary masters (reference lists)

Lists of values used by dropdowns and radio buttons, such as *Registration location: Metro, Urban, Rural*.

- **Add list**, then type the values in the box (one value per line) and **Save list**. **Edit values** opens the same box.
- The **bin** deletes a list. A list that fields use is not deleted: the card lists those fields with links, so you can change their *Options source* first.
- Removing a value that a rule, fee or show-when condition uses shows a warning with the list of places, and asks you to confirm.
- **Linked to** (in the editor) makes a dependent list: e.g. *Country* linked to *Destination* gets one box per destination, and the Country dropdown then only shows the countries of the destination the customer picked. A list that other lists are linked to can't be deleted until they are unlinked.
- Each card shows which fields use the list. When you change a list, every linked field updates.

### Step 2: Screen Wizard

**Modules first.** A product is split into modules, such as *Policy · New business*, *Claims · First notice of loss* or *Renewal*. Each module is its own journey with its own screens. The bar at the top of the Screen Wizard shows them:

- Click a module to edit its screens. **+ New module** creates one with a first screen and an end screen.
- **Module name** renames it. **Journey ends with** decides the last screen: *a quote* (uses the Rating Engine) or *a confirmation and reference* (for claims, service requests and so on).
- **Delete module** asks you to confirm in a dialog, then removes it with its screens (Undo brings it back).

The left column is the **screen flow** of the selected module: the order customers move through. **+** adds a screen after the selected one. Hover a screen and use **↑ ↓** to change the order.

In the middle, for the selected screen:

1. **Screen name**: shown to the customer as the page title.
2. **Fields per row (1–4)**: how many fields sit side by side.
3. **Screen type**:
   - *Form* collects answers.
   - *Summary* ends the journey and shows the answers and quote.
4. **Field type buttons** (the row under the layout bar): click a type to add a field (Text, Number, Dropdown, Pick list, Radio button, Checkbox, Date, Email, Text area).
5. **Form canvas**: your fields as cards. Click a card to edit it. Each card has four small buttons: **← →** move it, **⧉** duplicates it, and the red **bin** removes it. You can also drag cards to reorder them.

On the right, for the selected field. At the bottom are **Duplicate field** and **Remove field**. **Done** (top right) goes back to the screen settings:

| Tab | Settings |
|---|---|
| **Basic** | Label, type, width (how many columns it spans), **data key** (the name rules and APIs use), placeholder, options (typed here, or taken from an Auxiliary master), default value, help text, which screen it is on, read only |
| **Validation** | Required, min/max (numbers), min/max length and pattern (text), the error message to show |
| **Visibility** | *Show this field only when…*, e.g. show **Previous policy number** only when **Is this a renewal?** equals **Yes** |

Click **Screen settings** at the top right of the canvas, or click empty space, to configure the screen itself:

| Tab | Settings |
|---|---|
| **Screen** | Description, a fixed next step (optional). At the bottom: **Duplicate screen** and **Delete screen** |
| **On Next · API** | Call a service when the customer presses Next. See below |
| **Visibility** | Skip this whole screen unless a condition is met |

#### Calling an API when Next is pressed

1. Tick **Call API on Next**.
2. Enter the URL. Put answers into it with double braces:
   `/api/mock/vehicle?registration={{registration}}`
3. **Response mapping**: one line per value to copy into a field, written as `responseKey = fieldKey`.
   For example, `make = vehicleMake` puts the API's `make` into the *Vehicle make* field.
4. Press **Test API with sample answers** to see the real response and what would be mapped.

The mapped fields are usually on the next screen and marked **Read only**.
That way the customer sees the looked-up details but can't change them.
If the API fails, the customer stays on the screen and sees a message.

### Step 3: Screen ID mapping

Record which Screen IDs each channel uses, and in what order.
For example, *Web quote* uses SCR-01 → SCR-02 → SCR-03, and *WhatsApp* uses SCR-01 → SCR-02.
One screen definition is shared by every channel that uses it.

### Step 4: Rule Engine

Each rule card reads like a sentence: **IF** *Vehicle age greater than 30* **THEN** *stop the journey and show …*.

- The **On/Off switch** on each card turns a rule on or off straight away. New rules start **On**.
- **Edit** opens a four-step editor: 1. name and when it is checked, 2. IF conditions, 3. THEN action, 4. options. A **Reads as** line at the bottom shows the rule in plain words before you save.
- **Cancel** on a brand-new rule discards it.

- **Conditions**:
  - **Add condition** for each check.
  - Choose **ALL (AND)** or **ANY (OR)**.
  - Values ignore upper and lower case.
- **Check it when Next is pressed on**: *Any screen*, or one particular screen. Use a specific screen for validations and routing.
- **Actions**:

  | Action | Use it to |
  |---|---|
  | Multiply premium by | Load or discount the price (1.25 = +25%) |
  | Set base rate (%) to | Replace the base rate, e.g. 0.2 |
  | Set field value | Fill in an answer automatically |
  | Show validation error | Stop the customer with a message on a field (cross-field checks) |
  | Set risk status to | Flag a case, e.g. `manual_review` |
  | Route to screen | Send the customer to a different screen |
  | Stop journey with message | Decline or refer |

- **Only run after another rule matched** (rule chaining): the rule only runs if that other rule matched first.
  Keep the parent rule **above** it; use ↑ ↓ to reorder.
- **Try the rules** (right panel): type sample answers, choose *Final quote* or a specific screen, and press **Run rules**.
  Every rule is listed with ✓ matched, – no match, ⧗ waiting for parent, or · other screen.
  The resulting factor, rate, risk status and premium are shown below.

### Step 5: Rating Engine

- **Sum insured field**: the Number field the premium is based on.
- **Base rate %** and **Minimum premium**.
- **Rule factors**: read-only list of the *Multiply* and *Set base rate* rules from step 4.
- **Fees and loadings**: e.g. *Comprehensive cover — when Cover type equals Comprehensive — add 110*.
- The formula is shown at the bottom:
  `premium = max(sum insured × rate% × rule factors + fees, minimum premium)`.

### Step 6: Plans & add-ons (what the storefront compares)

- **On the storefront**: the product's category and one-line tagline for the customer home page. A product shows there only while it is *Active* on **All products**.
- **Add-ons**: optional extras such as *Windscreen cover*, each with a price per year. Customers switch them on at the quote step and every price updates.
- **Plans to compare**: one card per insurer plan. Each plan is priced from the same answers and rules as the Rating Engine, then:
  - **Price factor**: 1 = same price, 0.9 = 10% cheaper, 1.1 = 10% dearer;
  - **Base rate** and **Minimum premium**: leave empty to use the product's;
  - **Add-ons included free**, **Highlights** (chips on the quote card), **Badge** and **Customer rating**;
  - **Only offer this plan when**: conditions, e.g. *Vehicle age less than 15*. When they don't match, the customer sees the plan as unavailable with your message.
- Missing names, a factor of 0 or a missing "not offered" message are flagged in red on the plan.
- **Price check** prices every plan with sample answers. **Recent applications** lists policies bought on the storefront.
- No plans? The storefront shows one standard price from the Rating Engine.

### Step 7: Document Creator

Wireframe only in this POC: template names and the data they would use.

### After the quote: Dashboard and My policies

Everything customers do on the storefront is saved: every **quote** (one per journey, updated as they switch add-ons), every **policy** bought, and every **claim or request**.

- **Studio → Dashboard** (left menu, under Products): quotes, policies sold, conversion, premium written and open claims; a 14-day activity chart (hover a day, or *Show as table*); sales by insurer and plan; the **claims & requests queue** where you change the status (Received → In review → Approved/Rejected → Closed); recent activity; and figures per product. Switch between *All products* and the open product at the top.
- **Storefront → My policies** (top right): the customer types their mobile number or email, gets a one-time code (in this demo the code is shown on screen; nothing is sent) and sees their policies, saved quotes (with **Continue** to pick up where they left off) and their claims with a progress tracker. A claim that quotes a policy number is linked to that policy holder automatically.

### Sharing

- **Client access**: switch modules on or off for client editors.
  Then use **account menu → Client editor** to check exactly what they see.
- **Client view**: the landing page a client editor sees first.

---

## 3. Demo script (about 10 minutes)

Use the sample product **Core Motor Protection**.

| # | Do | Point out |
|---|---|---|
| 1 | **Overview** | The 6 modules, numbered in build order, each with a live count |
| 2 | **Screen Wizard**: click the two modules at the top, then SCR-01, and switch **Fields per row** 1 → 2 → 3 | One product, several journeys (Policy, Claims). The layout changes instantly. Nothing is coded |
| 3 | Click the **Dropdown** button above the canvas; rename it; set *Options source* to an Auxiliary master | New fields in seconds; shared reference data |
| 4 | Open **Previous policy number** → **Visibility** | Shown only when *Is this a renewal? = Yes* |
| 5 | **Screen settings → On Next · API** → **Test API** | The vehicle lookup and how its response fills SCR-02 |
| 6 | **Rule Engine**, rule R-05 | Your example: *Vehicle age ≥ 20 AND Postcode = 2148 → rate 0.2%* |
| 7 | **Customer preview** → **Policy · New business**: Registration `ABC123`, Age `22`, Postcode `21`, Location `Metro`, Value `60000` → **Next** | Field validation: "Enter a 4-digit postcode" |
| 8 | Change the postcode to `2148` → **Next** | The API call; make and model are filled in on SCR-02 |
| 9 | Choose Renewal **Yes** | The extra field appears |
| 10 | Choose **Third party** + Vehicle use **Commercial** → **Next** | Rule R-06 blocks: "Commercial vehicles need Comprehensive cover" |
| 11 | Enter a policy number such as `POL-104233`, switch to **Comprehensive** → **Next** | Quote **$278.00**: rate 0.2% set by rule, factor 1.40×, fee $110, status *manual_review*, with the decision trace |
| 12 | **Start again** with Age `31` | Rule R-01 stops the journey (decline / refer) |
| 13 | **All products → New product → Empty product** | A second product built from scratch, saved separately |
| 14 | **Customer preview → Claims · First notice of loss**: Claim type *Theft*, loss 15000 | The police report field appears only for theft; a large claim is routed to *Assessor review* by rule R-07, with a claim reference |
| 15 | **Account menu → Client editor** | Rating Engine is hidden because it isn't shared |

### Expected results (sample product)

| Inputs | Result |
|---|---|
| Postcode `21` | Field error: *Enter a 4-digit postcode.* |
| Renewal = Yes, no policy number | *Previous policy number is required.* |
| Commercial + Third party | Rule error on Cover type |
| Age 22, 2148, Metro, 60 000, Comprehensive | **$278.00** (60 000 × 0.2% × 1.12 × 1.25 + 110) |
| Age 5, 3000, Rural, 20 000, Third party | **$425.00** (20 000 × 1.8% + 65) |
| Age 31 | Journey stopped: *Vehicles older than 30 years need a specialist underwriter.* |

---

## 4. Building a new product from scratch: checklist

1. **All products → New product → Empty product**, and give it a name.
2. **Auxiliary masters**: create the lists your dropdowns need.
3. **Screen Wizard**:
   - name the first module (for example *Policy · New business*) and add more with **+ New module**;
   - rename *First screen*;
   - set fields per row;
   - add fields, giving each a clear **data key** such as `sumInsured` or `dateOfBirth`;
   - set validation and visibility.
4. Add more screens with **+**. Keep the **Summary** screen last.
5. If a screen needs a lookup, set **On Next · API** and the response mapping, then press **Test API**.
6. **Rule Engine**: add validations first, then pricing rules, then referrals and declines. Check them with **Try the rules**.
7. **Rating Engine**: choose the sum insured field and base rate, and add fees.
8. **Customer preview**: run each path (happy path, every validation, every decline).
9. **Client access**: choose what the client may edit, then check with **account menu → Client editor**.

---

## 5. Tips

- **Data keys matter.** Rules, APIs and the rating formula all refer to fields by their data key.
  Renaming a key in the Screen Wizard updates every rule and mapping that uses it.
- **Every delete can be undone.** After removing a field, screen, rule or mapping, click **Undo** in the message at the bottom right, or press **Cmd+Z** (Mac) or **Ctrl+Z** (Windows).
- With a field selected (and not typing in a box), the **Delete** key removes it.
- **Names and confirmations open in a dialog inside the app** (New module, New reference list, New document template, Delete module, Delete product). Press **Enter** to confirm or **Esc** to cancel. A missing or already-used name is shown in red under the box. Deleting a product is the only delete that cannot be undone, so its button is red.
- **Deleting a field** also removes rule conditions that use it. A rule whose only condition used that field is deleted, and the message says so. Undo brings all of it back.
- **Back** in the customer preview keeps the answers already given.
- Use **⇩** to keep a copy of a product before large changes. Load it back with **⇧**.
