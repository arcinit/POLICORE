# Build a product step by step: Health Shield

This guide builds one complete product from **New product** onwards, in the order the side menu shows. Every box you fill is listed with the exact value to type, so you can follow it line by line.

The example is **Health Shield**, an online health insurance quote like the ones on insurance comparison websites. The customer:

1. says who to insure, and enters their age, mobile and pincode;
2. answers health questions (the city is filled in from the pincode);
3. chooses the sum insured and an optional add-on;
4. sees the yearly premium in ₹.

Behind the screens, rules add loadings for age, smoking, city and family cover. They also send heart patients for review, block cases that need an advisor, and check cover limits.

**Time needed:** about 45 minutes the first time.

**Short cut:** the finished product is in [examples/health-shield.json](examples/health-shield.json). Create an empty product, then open your name (top right) → **Load from JSON**, and pick that file. Use it to compare with your own build or to demo straight away.

---

## Contents

0. [Before you start](#0-before-you-start)
1. [Create the product](#1-create-the-product)
2. [Auxiliary masters: the dropdown lists](#2-auxiliary-masters-the-dropdown-lists)
3. [Screen Wizard: module, screens and fields](#3-screen-wizard-module-screens-and-fields)
4. [Rule Engine: the business rules](#4-rule-engine-the-business-rules)
5. [Rating Engine: how the premium is calculated](#5-rating-engine-how-the-premium-is-calculated)
6. [Screen ID mapping: channels](#6-screen-id-mapping-channels)
7. [Document Creator](#7-document-creator)
8. [Client access](#8-client-access)
9. [Test it: six customers to try](#9-test-it-six-customers-to-try)
10. [Use it day to day](#10-use-it-day-to-day)
11. [Plan your own product (worksheet)](#11-plan-your-own-product-worksheet)

---

## 0. Before you start

1. Start the server in the project folder: `python3 server.py`
2. Open **http://127.0.0.1:8000**. The studio opens on **All products**.
3. **Data keys matter.** Every field has a *label* (what the customer reads) and a *data key* (the name rules, APIs and pricing use). In this guide the data key is always shown like `age`. Type it exactly, including capital letters: `sumInsured` is not the same as `suminsured`.

Changes save on their own a moment after you type. The pill at the top left shows **Saved**.

---

## 1. Create the product

**Where:** side menu → **All products** → **New product**.

| Box | Type or choose |
|---|---|
| Product name | `Health Shield` |
| What should it start with? | **Empty product** |

Click **Create product →**. The new product opens in the Screen Wizard. On **All products** its card shows **Active** (every product starts active).

**What you get:** one module called *New business* with two screens: SCR-01 *First screen* and SCR-02 *Summary*. There are no rules yet and the base rate is 1%.

---

## 2. Auxiliary masters: the dropdown lists

Lists you type once and reuse in any dropdown or radio field. If a list changes later, every field that uses it updates automatically.

**Where:** side menu → **1 Auxiliary masters**.

For each list: click **+ Add list**, type the **List name** in the dialog, and click **Create list** (a name that is already used is flagged straight away). The new card opens an editor: type the values in the box (**one per line**), and click **Save list**. Later, **Edit values** opens the same editor.

> A list that fields use **can't be deleted**: the card shows which fields use it, each with a link to open it. Change those fields' *Options source* first. If you remove a value that a rule, fee or show-when condition still uses, the studio warns you and lists them before saving.

| List name | Values (one per line) | List ID the app creates |
|---|---|---|
| `Gender` | Male · Female · Other | `gender` |
| `Plan type` | Individual · Family floater | `plan-type` |
| `Existing illness` | None · Diabetes · Hypertension · Heart disease · Other | `existing-illness` |
| `Yes / No` | Yes · No | `yes-no` |

Each value gets a code such as `PLAN-TYPE-01`, which you can map to your back-office codes.

---

## 3. Screen Wizard: module, screens and fields

**Where:** side menu → **2 Screen Wizard**.

### 3.1 The module

A module is one customer journey (for example *Buy policy*, *Claims*, *Renewal*). Health Shield needs one. In the **MODULES OF THIS PRODUCT** bar at the top:

| Box | Value |
|---|---|
| Module name | `Buy health insurance` |
| Journey ends with | **A quote (Rating Engine)** |

### 3.2 The four screens

The left column, **SCREENS IN THIS MODULE**, is the order the customer sees.

| Do this | Result |
|---|---|
| Click **SCR-01**. In the middle, change **Screen name** to `About you`. | SCR-01 About you |
| Click **SCR-02**. Set **Screen type** to **Form · collects answers**, and the name to `Your health`. | SCR-02 Your health |
| With SCR-02 selected, click **+** at the top of the screen list. Name it `Choose your cover`. | SCR-03 Choose your cover |
| With SCR-03 selected, click **+**. Name it `Your quote`, and set **Screen type** to **End screen · quote or confirmation**. | SCR-04 Your quote |

For each screen, keep **FIELDS PER ROW** at **2**. In the right panel (**Screen** tab), type the **Screen description**, which is shown to the customer under the title:

| Screen | Screen description |
|---|---|
| SCR-01 About you | `Tell us who you want to insure.` |
| SCR-02 Your health | `A few questions about your health.` |
| SCR-03 Choose your cover | `Pick how much cover you need.` |
| SCR-04 Your quote | `Here is your yearly premium.` |

> Tip: use **↑ ↓** (hover a screen in the list) to change the order, and the red **Delete screen** button at the bottom of the right panel to remove one. Every delete can be undone.

### 3.3 How to add a field

1. Select the screen in the left list.
2. Under **ADD A FIELD**, click the field type (Text, Number, Dropdown, Radio button, …). The new field appears on the canvas and its settings open on the right.
3. On the **Basic** tab, fill in **Field label**, **Data key**, **Width**, **Placeholder**, **Options source** and **Help text**, as the tables below show.
4. On the **Validation** tab: tick **Required**, and fill in the limits.
5. On the **Visibility** tab (only where the table says so): **+ Add condition**, then choose *field*, *operator* and *value*.
6. Click **Done** (top right of the panel) to go back to the screen.

Blank cells mean "leave it empty". *Options source* only appears for Dropdown and Radio button: choose **Aux master · *list name***.

### 3.4 Fields on SCR-01 "About you"

| # | Type | Field label | Data key | Width | Options source | Placeholder | Validation tab | Visibility tab |
|---|---|---|---|---|---|---|---|---|
| 1 | Radio button | `Who do you want to insure?` | `planType` | 2 columns | Aux master · Plan type | | Required | |
| 2 | Text | `Full name` | `fullName` | 1 column | | `e.g. Priya Sharma` | Required · Min length `3` | |
| 3 | Dropdown | `Gender` | `gender` | 1 column | Aux master · Gender | `Select` | Required | |
| 4 | Number | `Your age` | `age` | 1 column | | `e.g. 30` | Required · Minimum `18` · Maximum `99` | |
| 5 | Text | `Mobile number` | `mobile` | 1 column | | `e.g. 9876543210` | Required · Pattern `^[6-9]\d{9}$` · Pattern error message `Enter a 10-digit mobile number.` | |
| 6 | Number | `Family members to cover (besides you)` | `familyMembers` | 1 column | | `e.g. 3` | Required · Minimum `1` · Maximum `5` | **Who do you want to insure?** · equals · `Family floater` |
| 7 | Text | `Pincode` | `pincode` | 1 column | | `e.g. 400001` | Required · Pattern `^\d{6}$` · Pattern error message `Enter a 6-digit pincode.` | |

For field 7, also set **Help text**: `We use it to find your city.`

**What the pattern means:** `^[6-9]\d{9}$` means "10 digits, starting with 6, 7, 8 or 9", which is an Indian mobile number. `^\d{6}$` means "exactly 6 digits".

**Why field 6 has a condition:** *Family members* is only shown when the customer picks *Family floater*. While a field is hidden it is not checked and its value is not sent, so *Required* only applies when the customer can see it.

### 3.5 Fields on SCR-02 "Your health"

| # | Type | Field label | Data key | Width | Options source | Placeholder | Validation tab | Visibility tab |
|---|---|---|---|---|---|---|---|---|
| 1 | Text | `City` | `city` | 1 column | | | (none) | |
| 2 | Text | `City tier` | `cityTier` | 1 column | | | (none) | |
| 3 | Radio button | `Do you smoke or chew tobacco?` | `smoker` | 1 column | Aux master · Yes / No | | Required | |
| 4 | Dropdown | `Any existing illness?` | `existingIllness` | 1 column | Aux master · Existing illness | `Select` | Required | |
| 5 | Number | `Years since diagnosis` | `yearsDiagnosed` | 1 column | | `e.g. 2` | Required · Minimum `0` · Maximum `60` | **Any existing illness?** · does not equal · `None` |

On fields 1 and 2, tick **Read only** at the bottom of the Basic tab. The pincode lookup in 3.7 fills them in; the customer can't type in them.

### 3.6 Fields on SCR-03 "Choose your cover"

| # | Type | Field label | Data key | Width | Options source | Placeholder | Validation tab |
|---|---|---|---|---|---|---|---|
| 1 | Number | `Sum insured (₹)` | `sumInsured` | 1 column | | `e.g. 500000` | Required · Minimum `300000` · Maximum `5000000` |
| 2 | Radio button | `Add critical illness cover? (+₹1,500)` | `criticalIllness` | 1 column | Aux master · Yes / No | | Required |

For field 1, set **Help text**: `Between ₹3 lakh and ₹50 lakh.`

**SCR-04 "Your quote" has no fields.** It is the end screen, and shows the premium automatically.

### 3.7 Call an API when Next is pressed (pincode → city)

When the customer presses **Next** on *About you*, the app calls a pincode service. The service's answer fills **City** and **City tier** on the next screen.

1. Click **SCR-01** in the screen list. If a field is selected, click **Done** so the right panel shows **SCREEN SETTINGS**.
2. Open the **On Next · API** tab.
3. Click the example button **India pincode lookup**. It fills everything in:

| Box | Value |
|---|---|
| Call API on Next | ✔ Enabled |
| Method | GET |
| URL | `/api/mock/pincode?pincode={{pincode}}` |
| Response mapping | `city = city` and `cityTier = cityTier` (one per line) |

4. Click **Test API with sample answers** to see the reply.

`{{pincode}}` is replaced with what the customer typed. Each mapping line reads *what the service sends back* = *the data key to fill*.

The demo service knows these pincodes:

| Pincode | City | Tier |
|---|---|---|
| 400001 | Mumbai | Tier 1 |
| 110001 | New Delhi | Tier 1 |
| 560001 | Bengaluru | Tier 1 |
| 600001 | Chennai | Tier 1 |
| 411001 | Pune | Tier 2 |
| 302001 | Jaipur | Tier 2 |
| any other 6 digits | Other city | Tier 3 |

For a real product, replace the URL with your own pincode service. The mapping works the same way.

---

## 4. Rule Engine: the business rules

**Where:** side menu → **4 Rule Engine**.

Rules are checked from top to bottom each time the customer presses **Next**. Add them in the order below: R-01 first.

**For each rule:** click **+ New rule**. The editor has four steps:

1. **Name it and choose when it is checked**: *Rule name*, and *Check it when Next is pressed on* (*Any screen*, or one screen).
2. **IF the customer's answers match**: pick the field, how to compare, and the value. For two conditions, click **+ Add condition** and keep **Match ALL (AND)**.
3. **THEN do this**: the *Action*, then its value (and the field, for *Show validation error*).
4. **Options**: *Only run after another rule matched* (leave as *No, check it every time* unless the table says otherwise). *Rule is on* stays switched on.

Check the **READS AS** line at the bottom, then click **Save rule**.

| Rule | Rule name | Checked on | IF | THEN: Action | Value | Only run after |
|---|---|---|---|---|---|---|
| R-01 | `Above 65 needs an advisor` | About you (SCR-01) | Your age · greater than · `65` | Stop journey with message | `For ages above 65 our health advisor will call you to finish your quote.` | |
| R-02 | `Age 36 to 45 loading` | Any screen | Your age · at least · `36` **AND** Your age · at most · `45` | Multiply premium by | `1.3` | |
| R-03 | `Age 46 and above loading` | Any screen | Your age · at least · `46` | Multiply premium by | `1.8` | |
| R-04 | `Smoker loading` | Any screen | Do you smoke or chew tobacco? · equals · `Yes` | Multiply premium by | `1.25` | |
| R-05 | `Tier 1 city loading` | Any screen | City tier · equals · `Tier 1` | Multiply premium by | `1.15` | |
| R-06 | `Family floater loading` | Any screen | Who do you want to insure? · equals · `Family floater` | Multiply premium by | `1.6` | |
| R-07 | `Heart condition goes to review` | Any screen | Any existing illness? · equals · `Heart disease` | Set risk status to | `manual_review` | |
| R-08 | `High cover with heart condition` | Choose your cover (SCR-03) | Sum insured (₹) · at least · `1000000` | Stop journey with message | `Cover of ₹10 lakh or more with a heart condition needs a medical check-up. Our advisor will call you.` | **R-07** |
| R-09 | `₹25 lakh cover only up to age 55` | Choose your cover (SCR-03) | Sum insured (₹) · at least · `2500000` **AND** Your age · at least · `56` | Show validation error · *Show the error on:* Sum insured (₹) | `Cover of ₹25 lakh or more is available up to age 55.` | |

**What each kind of rule does**

| Action | What happens | Example here |
|---|---|---|
| Multiply premium by | Loads or discounts the price. 1.30 = +30%, 0.90 = −10%. Several loadings multiply together. | R-02 to R-06 |
| Set risk status to | Marks the case; shown with the quote. | R-07 → *Manual review* |
| Stop journey with message | The customer can't continue and sees your message. | R-01, R-08 |
| Show validation error | Shows a red message under a field; the customer must change the answer. Use it for checks across two fields. | R-09 |
| Route to screen | Jumps to another screen. | (not used here) |
| Set base rate (%) to | Replaces the base rate. | (not used here) |

**Rule chaining (R-08):** R-08 only runs if R-07 matched first, so *heart disease* **and** *₹10 lakh or more* stops the journey, while heart disease with a smaller cover only goes to review. The parent rule (R-07) must sit **above** its child (R-08).

**Check the rules without the journey:** in the **TRY THE RULES** panel on the right, paste:

```json
{ "age": 40, "smoker": "Yes", "cityTier": "Tier 2", "planType": "Family floater", "existingIllness": "None", "sumInsured": 1000000, "criticalIllness": "Yes" }
```

Choose *Final quote (all rules)* and click **Run rules**. R-02, R-04 and R-06 should match, with a factor of **2.60×**.

**Every rule card has:** an **On/Off** switch, **↑ ↓** to change the order, **Edit**, and a red bin to delete (with **Undo**).

---

## 5. Rating Engine: how the premium is calculated

**Where:** side menu → **5 Rating Engine**.

| Box | Value | Meaning |
|---|---|---|
| Sum insured field | **Sum insured (₹)** | The amount the rate is applied to (only Number fields are listed) |
| Base rate % | `1` | 1% of the sum insured |
| Minimum premium | `3500` | Nobody pays less than ₹3,500 |
| Currency | **Indian rupee (₹)** | Every price shows as ₹, with Indian digit grouping (₹5,00,000) |

**Fees and loadings:** click **+ Add fee** and fill in the row:

| Label | when (field) | operator | value | add |
|---|---|---|---|---|
| `Critical illness cover` | Add critical illness cover? (+₹1,500) | equals | `Yes` | `1500` |

**The formula** (shown at the bottom of the page):

```
premium = max( sum insured × base rate % × all rule factors + fees , minimum premium )
```

**Worked example:** family floater, age 40, smoker, Pune, ₹10 lakh, critical illness Yes.

| Step | Calculation | Amount |
|---|---|---|
| Base premium | 10,00,000 × 1% | ₹10,000 |
| Rule factors | R-02 1.3 × R-04 1.25 × R-06 1.6 = **2.60** | ₹26,000 |
| Fees | Critical illness | + ₹1,500 |
| Minimum check | ₹27,500 is above ₹3,500 | **₹27,500** |

Pune is Tier 2, so R-05 (Tier 1 loading) does not apply.

---

## 6. Screen ID mapping: channels

Says which screens each sales channel uses, in order. Your website, agent portal or app reads this to know which screens to show.

**Where:** side menu → **3 Screen ID mapping**.

1. Delete the starter row *Web quote* (red bin) because it still lists only two screens.
2. Click **+ Map to a journey** and fill in:

| Product name | Journey name | Channel | Tick these Screen IDs, in order |
|---|---|---|---|
| `Health Shield` (filled in) | `Online health quote` | Web quote | SCR-01, SCR-02, SCR-03, SCR-04 |

3. Click **Save mapping**. Repeat for the advisor channel:

| Product name | Journey name | Channel | Screen IDs |
|---|---|---|---|
| `Health Shield` | `Advisor-assisted quote` | Agent portal | SCR-01, SCR-02, SCR-03, SCR-04 |

---

## 7. Document Creator

**Where:** side menu → **6 Document Creator** → **+ New template**, then type the name:

- `Health quote summary`
- `Policy schedule`

Templates are listed as **Active**. Producing the actual PDF or Word files is the next phase of the project. For now this records which documents the product needs.

---

## 8. Client access

Decides what a client editor (for example the insurer's business team) may change.

**Where:** side menu → **Client access**.

| Switch | Set to | Why |
|---|---|---|
| Screen Wizard | On | They may change wording, fields and validations |
| Rule Engine | On | They may tune rules |
| Rating Engine | **Off** | Pricing stays with the admin |

**Check it:** click your name (top right) → **Client editor**. The side menu now hides the Rating Engine. Go back with your name → **Admin**.

The **CUSTOMER JOURNEY LINK** on this page opens the journey directly. Use **Copy link** to share it with testers.

---

## 9. Test it: six customers to try

Press **Customer preview** (top bar), and enter each customer below. Answers not shown in the table: Gender any, Mobile `9876543210`, and *Years since diagnosis* `3` when it appears.

| # | Who | Age | Pincode | Smoker | Existing illness | Sum insured | Critical illness | Expected result |
|---|---|---|---|---|---|---|---|---|
| A | Individual, `Priya Sharma` | 30 | 400001 | No | None | 500000 | No | City *Mumbai / Tier 1* filled on screen 2. Premium **₹5,750** (5,000 × 1.15) |
| B | Family floater, `Rahul Verma`, 3 members | 40 | 411001 | Yes | None | 1000000 | Yes | Premium **₹27,500** (factor 2.60× + ₹1,500 fee) |
| C | Individual, `Kamla Devi` | 70 | 110001 | | | | | **Stopped** on screen 1: "For ages above 65 our health advisor will call you…" |
| D | Individual, `Suresh Rao` | 58 | 560001 | No | None | 2500000 | No | **Red error** under Sum insured: "Cover of ₹25 lakh or more is available up to age 55." |
| E | Individual, `Anil Kumar` | 50 | 123456 | No | Heart disease | 500000 | No | Premium **₹9,000** (5,000 × 1.8), risk status **Manual review** |
| E2 | Same as E | 50 | 123456 | No | Heart disease | **1000000** | No | **Stopped**: "Cover of ₹10 lakh or more with a heart condition needs a medical check-up…" |
| F | Individual, `Neha Gupta` | 25 | 302001 | No | None | 300000 | No | Premium **₹3,500**: the base is ₹3,000, so the minimum premium applies |

**Also check the validations on screen 1:** a name `Ab`, mobile `12345` and pincode `4000` should show *Enter at least 3 characters*, *Enter a 10-digit mobile number* and *Enter a 6-digit pincode*. Choosing *Family floater* should make *Family members* appear.

The quote screen lists every rule that matched (the **decision trace**), so you can see why a price came out as it did.

---

## 10. Use it day to day

| I want to… | Do this |
|---|---|
| Change a price | Rating Engine (base rate, minimum, fees) or Rule Engine (loadings) |
| Add a question | Screen Wizard → pick the screen → **ADD A FIELD** |
| Remove or copy a field | The bin and copy icons on the field card, or the buttons at the bottom of the right panel |
| Undo a mistake | **Undo** in the message at the bottom right, or Cmd+Z / Ctrl+Z |
| Change a dropdown list | Auxiliary masters → **Edit values** |
| Switch a rule off for a while | The **On/Off** switch on the rule card |
| Stop selling a product | All products → switch its card to **Inactive** (the setup is kept) |
| Make a similar product | All products → **New product** → **Copy of *this product*** |
| Back up or move a product | Your name (top right) → **Download as JSON**; load it with **Load from JSON** |
| Add a claims journey | Screen Wizard → **+ New module** → *Journey ends with* **A confirmation and reference** |

---

## 11. Plan your own product (worksheet)

Fill this in on paper before you build. Then follow sections 1 to 9 with your own values.

**Product**

| Item | Your answer |
|---|---|
| Product name | |
| Currency | |
| Modules (journeys), and how each one ends (quote or confirmation) | |

**Lists (Auxiliary masters)**

| List name | Values |
|---|---|
| | |

**Screens and fields**, one table per screen:

| Field label | Data key | Type | Required? | Limits or pattern | List used | Show only when… |
|---|---|---|---|---|---|---|
| | | | | | | |

**API calls**

| On which screen's Next | URL | Response → data key |
|---|---|---|
| | | |

**Rules**

| Name | Checked on | IF | THEN | Value | Only after rule |
|---|---|---|---|---|---|
| | | | | | |

**Pricing**

| Sum insured field | Base rate % | Minimum premium | Fees (label · when · amount) |
|---|---|---|---|
| | | | |

**Test customers**: write at least one per rule, with the result you expect, before you test.

| Customer | Answers | Expected result |
|---|---|---|
| | | |
