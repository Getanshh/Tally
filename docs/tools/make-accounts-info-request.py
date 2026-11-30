# Regenerates docs/Accounts-Team-Information-Request.pdf (needs Python 3 + reportlab, DejaVu fonts).
# Usage: python3 docs/tools/make-accounts-info-request.py docs/Accounts-Team-Information-Request.pdf
import sys
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (BaseDocTemplate, PageTemplate, Frame, Paragraph, Spacer, Table,
                                TableStyle, KeepTogether, PageBreak, CondPageBreak)

D = "/usr/share/fonts/truetype/dejavu/"
pdfmetrics.registerFont(TTFont("Sans", D + "DejaVuSans.ttf"))
pdfmetrics.registerFont(TTFont("Sans-Bold", D + "DejaVuSans-Bold.ttf"))
pdfmetrics.registerFontFamily("Sans", normal="Sans", bold="Sans-Bold", italic="Sans", boldItalic="Sans-Bold")

INK = colors.HexColor("#1F2933"); MUTED = colors.HexColor("#5F6B7A"); ACCENT = colors.HexColor("#1D4E89")
RULE = colors.HexColor("#CBD2D9"); SOFT = colors.HexColor("#EEF2F7"); WARN_BG = colors.HexColor("#FDF3E1")
WARN = colors.HexColor("#9A5B00")

def st(name, **kw):
    kw.setdefault("fontName", "Sans"); kw.setdefault("textColor", INK)
    return ParagraphStyle(name, **kw)
S = {
    "title": st("title", fontSize=21, leading=26, spaceAfter=4, fontName="Sans-Bold"),
    "sub": st("sub", fontSize=10.5, leading=14, textColor=MUTED),
    "h1": st("h1", fontSize=13.5, leading=18, fontName="Sans-Bold", textColor=ACCENT, spaceBefore=14, spaceAfter=6),
    "body": st("body", fontSize=9.5, leading=13.5, spaceAfter=5),
    "small": st("small", fontSize=8.3, leading=11),
    "smallb": st("smallb", fontSize=8.3, leading=11, fontName="Sans-Bold"),
    "th": st("th", fontSize=8.3, leading=11, fontName="Sans-Bold", textColor=colors.white),
    "warn": st("warn", fontSize=9.3, leading=13, textColor=WARN),
}
P = lambda t, s="body": Paragraph(t, S[s])
W = A4[0] - 36 * mm

def box_table(rows, widths, header=True, zebra=True, fill_cols=()):
    data = [[c if not isinstance(c, str) else P(c, "th" if header and i == 0 else "small") for c in r] for i, r in enumerate(rows)]
    t = Table(data, colWidths=widths, repeatRows=1 if header else 0)
    st = [("GRID", (0, 0), (-1, -1), 0.5, RULE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
          ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
          ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5)]
    if header: st.append(("BACKGROUND", (0, 0), (-1, 0), ACCENT))
    if zebra:
        for i in range(1 if header else 0, len(rows)):
            if i % 2 == 0: st.append(("BACKGROUND", (0, i), (-1, i), SOFT))
    for c in fill_cols:
        st.append(("BACKGROUND", (c, 1), (c, -1), colors.white))
    t.setStyle(TableStyle(st)); return t

def checklist(items):
    rows = [["", P(t, "small")] for t in items]
    t = Table(rows, colWidths=[7 * mm, W - 7 * mm])
    st = [("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
          ("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE), ("LEFTPADDING", (1, 0), (1, -1), 6)]
    t.setStyle(TableStyle(st))
    # draw empty checkbox squares
    class Box(Table): pass
    for i in range(len(rows)):
        b = Table([[""]], colWidths=[3.6 * mm], rowHeights=[3.6 * mm])
        b.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.8, INK)]))
        rows[i][0] = b
    t = Table(rows, colWidths=[7 * mm, W - 7 * mm]); t.setStyle(TableStyle(st + [("TOPPADDING", (0, 0), (0, -1), 5)]))
    return t

def callout(text, bg=WARN_BG, style="warn"):
    t = Table([[P(text, style)]], colWidths=[W])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), bg), ("LEFTPADDING", (0, 0), (-1, -1), 9),
                           ("RIGHTPADDING", (0, 0), (-1, -1), 9), ("TOPPADDING", (0, 0), (-1, -1), 7),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 8), ("LINEBEFORE", (0, 0), (0, -1), 3, WARN if bg == WARN_BG else ACCENT)]))
    return t

def on_page(c, doc):
    c.saveState(); c.setFont("Sans", 7.5); c.setFillColor(MUTED)
    c.drawString(18 * mm, 10 * mm, "Tally Bridge · Information needed from the accounts team · Baijay International Private Limited")
    c.drawRightString(A4[0] - 18 * mm, 10 * mm, f"Page {doc.page}")
    c.setStrokeColor(RULE); c.line(18 * mm, 14 * mm, A4[0] - 18 * mm, 14 * mm); c.restoreState()

out = sys.argv[1]
doc = BaseDocTemplate(out, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm, bottomMargin=20 * mm,
                      title="Information needed from the accounts team", author="Baijay International Private Limited",
                      subject="Tally Bridge: everything needed to let Claude prepare all Tally work")
doc.addPageTemplates([PageTemplate("p", [Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="f")], onPage=on_page)])

s = []
part_no = [0]


def part(title, intro=None, new_page=False):
    part_no[0] += 1
    s.append(PageBreak() if new_page else CondPageBreak(70 * mm))
    s.append(P(f"Part {part_no[0]} · {title}", "h1"))
    if intro:
        s.append(P(intro))


def questions(group, items):
    rows = [[group, "Your answer"]] + [[q, ""] for q in items]
    t = box_table(rows, [W * 0.52, W * 0.48], zebra=False)
    t.setStyle(TableStyle([("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white]), ("BACKGROUND", (0, 1), (0, -1), SOFT),
                           ("BOTTOMPADDING", (0, 1), (-1, -1), 12), ("TOPPADDING", (0, 1), (-1, -1), 6)]))
    s.extend([t, Spacer(1, 7)])


def yes_no(group, items):
    rows = [[group, "Yes / No", "Notes"]] + [[q, "", ""] for q in items]
    t = box_table(rows, [W * 0.52, 18 * mm, W * 0.48 - 18 * mm], zebra=False)
    t.setStyle(TableStyle([("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white]), ("BACKGROUND", (0, 1), (0, -1), SOFT),
                           ("BOTTOMPADDING", (0, 1), (-1, -1), 7)]))
    s.extend([t, Spacer(1, 7)])


# ------------------------------------------------------------------ cover
s += [P("Information needed from the accounts team", "title"),
      P("Tally Bridge project · Baijay International Private Limited (Charliee) · TallyPrime 6 · 30 November 2026", "sub"),
      Spacer(1, 10)]
s.append(P("We are building a system where the owner gives instructions to <b>Claude</b> (an AI assistant), and Claude prepares the "
           "work in Tally: orders, invoices, receipts, payments, manufacturing entries, journals and reports. "
           "<b>Nothing reaches the books until a person approves it</b>, and every entry is checked again after it is posted."))
s.append(P("To make that work, the system has to know exactly how <b>our</b> books are kept. Please answer every question as it "
           "is done today, using the <b>exact names</b> as they appear in Tally. If something doesn't apply, write <b>N/A</b>. "
           "If you're unsure, write what you think and add a question mark; we'll check it together."))
s.append(Spacer(1, 4))
overview = [["Part", "Topic", "Who", "Time"],
            ["1", "Make a TEST copy of the company", "Accountant", "15 min"],
            ["2", "Company and Tally settings", "Accountant", "15 min"],
            ["3", "Chart of accounts and ledgers", "Accountant", "30 min"],
            ["4", "Inventory: items, units, godowns, batches, prices", "Accountant / stores", "30 min"],
            ["5", "Buying: purchase orders to supplier payment", "Purchase + accounts", "20 min"],
            ["6", "Selling: orders, dispatch, invoices, returns", "Sales + accounts", "20 min"],
            ["7", "Bank, cash, receipts and payments", "Accounts", "15 min"],
            ["8", "Manufacturing and stock movements", "Production + stores", "25 min"],
            ["9", "Expenses, TDS/TCS, salaries and month-end", "Accounts", "20 min"],
            ["10", "GST compliance: returns, e-invoice, e-way bill", "Accounts / CA", "15 min"],
            ["11", "Rules for creating new masters", "Accountant + owner", "10 min"],
            ["12", "People, approvals and limits", "Owner", "10 min"],
            ["13", "Documents to attach", "Accounts", "20 min"],
            ["14", "Set up masters in the TEST copy", "Accountant", "30 min"],
            ["15", "Enter sample vouchers in the TEST copy", "Accountant", "2–3 hours"]]
s.append(box_table(overview, [12 * mm, W - 74 * mm, 38 * mm, 24 * mm]))
s.append(Spacer(1, 8))
s.append(callout("<b>Important:</b> Parts 14 and 15 are done <b>only in the TEST copy</b>. Never enter sample vouchers or change "
                 "settings in the live company <b>Baijay International Private Limited</b>. Before saving anything, check that the "
                 "company name shown in Tally ends in <b>TEST</b>. Parts 2–13 are questions only; nothing in Tally changes."))

# ------------------------------------------------------------------ 1
part("Make a TEST copy of the company", new_page=True)
s.append(checklist([
    "Take a backup of the live company: <b>Data → Backup</b>.",
    "Restore it into a <b>separate data folder</b>, for example <b>D:\\TallyData-TEST</b> (<b>Data → Restore</b>). Never restore over the live data folder.",
    "Open the restored copy and rename it: <b>Alt+K (Company) → Alter</b>. Suggested name: <b>Baijay International Private Limited TEST</b>.",
    "Exact TEST company name (spelling, spaces and capitals must match Tally): ______________________________________________",
    "Data folder path of the TEST copy: ______________________________________________",
]))
s.append(Spacer(1, 3))
s.append(P("Menu paths can differ slightly between TallyPrime releases. What matters is a restored copy in its own folder, with <b>TEST</b> in the name.", "small"))

# ------------------------------------------------------------------ 2
part("Company and Tally settings")
questions("Company", [
    "Financial year start and 'books beginning from' date",
    "Books lock date, if one is set (date before which no entry is allowed)",
    "Company GSTIN, state and registered address as entered in Tally",
    "PAN and TAN of the company",
    "Exact TallyPrime release (Help → About), and Silver (1 user) or Gold (multi-user)?",
    "Which computer is Tally installed on, and where is the data folder? Who has Remote Desktop access?",
    "How often is the data backed up, where to, and by whom?",
])
yes_no("Which features are turned on in the live company? (F11 / company features)", [
    "Maintain inventory (stock items)",
    "Multiple godowns",
    "Batch-wise details / expiry dates / manufacturing dates",
    "Price levels",
    "Purchase and Sales order processing (POs and Sales Orders)",
    "Receipt Notes and Delivery Notes (tracking numbers)",
    "Bill of Materials (BOM) / manufacturing journal",
    "Cost centres / cost categories",
    "Bill-wise details (maintain balances bill by bill)",
    "Interest calculation on overdue bills",
    "Cheque printing",
    "Multiple currencies (imports or exports)",
    "GST, e-invoicing, e-way bill",
    "TDS and TCS",
    "Payroll",
    "Security control / user passwords",
    "Edit log (record of alterations)",
])

# ------------------------------------------------------------------ 3
part("Chart of accounts and ledgers", "Exact ledger names, as they appear in Tally.")
questions("Parties", [
    "Sub-groups used under Sundry Debtors (e.g. Distributors, Modern Trade, Exports)",
    "Sub-groups used under Sundry Creditors (e.g. Raw Material, Packing Material, Services)",
    "Are any parties both customer and supplier? How are they kept?",
    "Do parties have a credit period and credit limit in Tally? Is it enforced?",
])
questions("Sales and purchase ledgers", [
    "Sales ledger names (e.g. 'Sales GST 5%', 'Sales GST 18%', 'Sales Exempt', 'Sales Inter-state')",
    "Purchase ledger names (raw material, packing material, trading goods, capital goods)",
    "Sales return / purchase return: same ledgers, or separate return ledgers?",
])
questions("Taxes and adjustments", [
    "GST ledger names: CGST, SGST, IGST (one per rate, or one each?)",
    "Reverse charge (RCM) ledgers, if used",
    "Round-off ledger name, and how round-off is done on invoices (nearest rupee? automatic?)",
    "Discount ledgers (allowed / received), and are discounts given at item level or as a separate line?",
    "Ledgers for freight, packing, loading, insurance added to invoices",
    "TDS ledgers (by section) and TCS ledgers",
])
questions("Bank, cash and others", [
    "Bank account ledgers (bank name and last 4 digits of the account for each)",
    "Cash ledgers (main cash, petty cash, branch cash)",
    "Loan / overdraft / credit card ledgers",
    "Most-used expense ledgers (rent, electricity, transport, salaries, repairs, marketing…)",
    "Cost centres or categories in use (e.g. by department, brand, plant)",
    "Suspense or 'to be identified' ledgers used for unclear entries",
])

# ------------------------------------------------------------------ 4
part("Inventory: items, units, godowns, batches and prices")
questions("Stock items", [
    "How are stock groups organised (e.g. Raw Material / Packing Material / Finished Goods / Trading)?",
    "Stock categories, if used (e.g. by brand or product line)",
    "Naming rule for items (e.g. 'Charliee Masala 100g'): is pack size part of the name?",
    "Are HSN codes and GST rates set on each item, on the stock group, or on the ledger?",
    "Do finished goods have MRP entered in Tally?",
    "Approximately how many stock items, and how many are active?",
])
questions("Units", [
    "Units used (Kg, Gm, Ltr, Nos, Box, Carton, Bag…)",
    "Compound units and conversions (e.g. 1 Carton = 24 Nos, 1 Bag = 25 Kg)",
    "Which units are used for buying vs selling the same item?",
])
questions("Godowns", [
    "List of godowns, and what each holds (raw material, finished goods, rejected, in transit, job worker)",
    "Which godown is the main / default one?",
    "Are goods held at third parties (job workers, C&F agents, warehouses)?",
])
questions("Batches and expiry (to be started)", [
    "Which items should be tracked in batches? (all finished goods? raw materials too?)",
    "Batch numbering format used on the factory floor and on the packs",
    "Shelf life by product (e.g. 9 months from manufacture)",
    "Rule for choosing a batch on sales (first-expiry-first-out? oldest first? customer request?)",
    "What happens to near-expiry and expired stock (discount, destroy, return to factory)?",
])
questions("Prices", [
    "Names of all price levels (e.g. Super Stockist, Distributor, Retailer, Modern Trade)",
    "How is a party linked to a price level (on the ledger, or chosen on each invoice)?",
    "Are price lists entered with an 'applicable from' date? How often do they change, and who approves changes?",
    "Do all saleable items have a standard selling rate (used when a party has no price level)?",
    "Are there quantity slabs, schemes (e.g. 10+1 free), or trade discounts? How are they entered?",
    "How are purchase rates decided (PO rate, supplier quotation, standard cost)?",
])

# ------------------------------------------------------------------ 5
part("Buying: purchase orders to supplier payment")
questions("Process", [
    "Who raises purchase orders, and who approves them before they go to the supplier?",
    "Voucher numbering for Purchase Order and Purchase: automatic or manual? Any prefix (e.g. PO/26-27/001)?",
    "When goods arrive, is a Receipt Note (GRN) made first, or the Purchase invoice straight against the PO?",
    "Can one PO be received in parts? Can one invoice cover several POs?",
    "What happens to PO quantities that will never be received (short-closed)?",
    "How is the supplier's invoice number and date recorded (Supplier Invoice No. / Reference field)?",
    "Quality check: are rejected goods returned (Debit Note / Rejection Out) or kept in a rejection godown?",
    "Purchase returns: how is the Debit Note made (against the original invoice? with GST reversal?)",
    "Are there imports? How are customs duty, IGST on import and freight recorded?",
    "Are freight / transport bills booked as separate purchases or added to material cost?",
    "Typical supplier payment terms, and how is the payment due date tracked?",
])

# ------------------------------------------------------------------ 6
part("Selling: orders, dispatch, invoices and returns")
questions("Process", [
    "Do we use Sales Orders in Tally? Who enters them and from what (phone, WhatsApp, email, portal)?",
    "Do we use Delivery Notes before the Sales invoice, or invoice at dispatch?",
    "Voucher numbering for Sales: automatic or manual? Prefix and series (e.g. separate series per branch)?",
    "What details go on every invoice (transporter, vehicle no., LR no., PO no. of customer, place of supply)?",
    "Sales returns / expiry returns: how is the Credit Note made? Do returned goods go to a separate godown?",
    "Rate differences and schemes after the invoice: credit notes without stock? How are they entered?",
    "Are there sales to other states, SEZ, exports, or e-commerce marketplaces?",
    "Who are the main customer types (distributors, modern trade, institutional, retail)?",
    "Are credit limits checked before an invoice is made? What happens if a party is over the limit?",
    "Do you use Optional vouchers today? Who converts them into regular vouchers, and how often?",
])

# ------------------------------------------------------------------ 7
part("Bank, cash, receipts and payments")
questions("Receipts", [
    "How do customer payments arrive (NEFT/RTGS, UPI, cheque, cash)? Roughly how many per day?",
    "How is each receipt matched to invoices (bill-wise Agst Ref, On Account, Advance)?",
    "How are bank charges, TDS deducted by customers and short payments recorded?",
    "How are advances from customers recorded and later adjusted?",
])
questions("Payments", [
    "Payment modes used (NEFT/RTGS, cheque, UPI, cash) and the bank used for each",
    "Who decides which supplier bills to pay, and who authorises the bank transfer?",
    "Are cheques printed from Tally?",
    "Petty cash: who keeps it, limit, and how often is it topped up?",
])
questions("Bank reconciliation", [
    "Is bank reconciliation done in Tally? How often, and by whom?",
    "Can bank statements be downloaded as Excel/CSV? From which banks?",
    "Contra entries: cash deposits, withdrawals, transfers between our own accounts",
])

# ------------------------------------------------------------------ 8
part("Manufacturing and stock movements")
questions("Factory", [
    "List of finished products made in-house, and which are bought ready-made (trading)",
    "How is production entered in Tally today: Stock Journal, Manufacturing Journal, a month-end adjustment, or not at all?",
    "Is the Bill of Materials (BOM) entered in Tally for every finished product? If not, where is it kept (Excel, paper, software) and who maintains it?",
    "Is there one BOM per product, or different BOMs per pack size / batch size / plant?",
    "How often does a BOM change (recipe or packaging change)? Who approves the change?",
    "How is raw and packing material consumption entered: from the BOM, from actual issue slips, or adjusted at month-end?",
    "Standard batch size for each product (e.g. 500 kg mix → how many packs of each size)",
    "How often is production entered (per batch, daily, weekly)?",
    "Standard wastage / process loss per product (%), and how it is recorded",
    "By-products or scrap: are they recorded and sold? Which ledgers / items?",
    "Is any work done by job workers (material sent out and returned)? How is it entered?",
    "Are labour, power and overheads added to the cost of finished goods in Tally?",
])
questions("Stock movements and checks", [
    "Transfers between godowns: Stock Journal or Delivery/Receipt Note?",
    "Samples, free goods and damages: how are they written off?",
    "How often is physical stock counted, and how are differences adjusted?",
    "How is closing stock valued (Tally's method, or a figure given by the CA)?",
])

# ------------------------------------------------------------------ 9
part("Expenses, TDS/TCS, salaries and month-end")
questions("Expenses and TDS", [
    "Common monthly expenses and how each is entered (Purchase, Journal or Payment voucher)",
    "TDS sections deducted (194C, 194J, 194I, 194Q…) and how TDS is calculated in Tally",
    "Is TCS collected on any sales (e.g. 206C(1H))?",
    "Who pays TDS/TCS to the government, and how is the challan entered?",
])
questions("Salaries", [
    "Are salaries processed in Tally Payroll, or outside and posted as a Journal?",
    "PF, ESI, professional tax: how are they recorded?",
])
questions("Month-end and year-end", [
    "Monthly closing steps (provisions, accruals, depreciation, GST set-off, interest)",
    "Who does month-end, and by which date?",
    "Depreciation: entered monthly, yearly, or by the CA at year-end?",
    "What does the CA / auditor need from Tally at year-end?",
])

# ------------------------------------------------------------------ 10
part("GST compliance: returns, e-invoice, e-way bill")
questions("Returns and compliance", [
    "Who files GSTR-1 and GSTR-3B (in-house or CA)? Monthly or quarterly?",
    "Are returns prepared from Tally reports, or from another tool?",
    "Is GSTR-2B matched against purchases in Tally? By whom and how often?",
    "Is e-invoicing (IRN) applicable to us? Is it generated from Tally or the portal?",
    "Are e-way bills generated from Tally or the portal? Who does it?",
    "Any reverse-charge (RCM) expenses (e.g. GTA freight, legal fees)? How are they entered?",
    "Have there been any common GST mistakes or notices we should guard against?",
])

# ------------------------------------------------------------------ 11
part("Rules for creating new masters", "The owner has decided that Claude may <b>propose</b> a new party, stock item or ledger. "
     "It is created in Tally only after a person approves it, and never automatically. We need the rules that every new master must follow.")
questions("New party (customer or supplier)", [
    "Mandatory fields (GSTIN, PAN, address, state, pincode, phone, email, credit period, price level, bank details?)",
    "Which group / sub-group should new customers and suppliers go into?",
    "Is GSTIN verified on the portal before the party is created? By whom?",
])
questions("New stock item and ledger", [
    "Mandatory fields for a new item (group, unit, HSN, GST rate, batch tracking, MRP, standard rate)",
    "Who is allowed to create new items and ledgers today?",
    "Naming rules to avoid duplicates (e.g. never 'Ram Traders' and 'Ram Traders.')",
])

# ------------------------------------------------------------------ 12
part("People, approvals and limits")
s.append(P("List everyone who should use the approval app. Roles: <b>viewer</b> (can only look), <b>approver</b> (can approve/reject), "
           "<b>admin</b> (can also change settings)."))
ppl = [["Name", "Department", "Role", "Can approve which voucher types?", "Mobile"]] + [["", "", "", "", ""] for _ in range(6)]
t = box_table(ppl, [36 * mm, 28 * mm, 20 * mm, W - 116 * mm, 32 * mm], zebra=False)
t.setStyle(TableStyle([("BOTTOMPADDING", (0, 1), (-1, -1), 12)]))
s.extend([t, Spacer(1, 8)])
lim = [["Voucher type", "Second approver needed above (Rs.)", "Who is the second approver?"]] + [[v, "", ""] for v in [
    "Purchase Order", "Purchase", "Sales", "Credit / Debit Note", "Receipt", "Payment", "Journal", "Manufacturing / Stock Journal"]]
t = box_table(lim, [W * 0.36, W * 0.30, W * 0.34], zebra=False)
t.setStyle(TableStyle([("BOTTOMPADDING", (0, 1), (-1, -1), 8)]))
s.extend([t, Spacer(1, 4)])
s.append(P("Already agreed: entries above <b>Rs. 1,00,000</b> need two different approvers. Change the table above if some types need a different limit.", "small"))

# ------------------------------------------------------------------ 13
part("Documents to attach", "Copies or photos are fine. Mark each one when attached.")
s.append(checklist([
    "Printed format of our <b>sales invoice</b>, <b>purchase order</b>, <b>credit note</b> and <b>debit note</b> (one sample each)",
    "Current <b>price list</b> for each price level (Excel or PDF)",
    "The <b>Bill of Materials</b> for every finished product, if it is not already entered in Tally: batch size, each raw and packing material with quantity and unit, wastage %, and pack sizes produced",
    "A sample <b>production batch sheet</b> or material issue slip, as used in the factory",
    "List of <b>active customers and suppliers</b> with their type, state and price level (Excel is fine)",
    "Any written <b>SOPs or checklists</b> the accounts team follows (month-end, GST filing, purchase approval)",
    "Last month's <b>GSTR-1 and GSTR-3B</b> summary (to check our GST calculations match)",
    "One <b>bank statement</b> download (Excel/CSV), any month, for each bank",
    "List of <b>recurring entries</b> made every month (rent, loan EMI, salaries, provisions) with amounts",
    "Any <b>known problems</b> in the current books (duplicate parties, wrong groups, old open POs)",
]))

# ------------------------------------------------------------------ 14
part("Set up masters in the TEST copy", "The sample vouchers in Part 15 need these. Tick each item when done, and write the names used.")
s.append(checklist([
    "<b>Batches:</b> F11 (Features) → Inventory → turn on batch-wise details, expiry dates and manufacturing dates.",
    "Choose <b>2 finished goods</b> and set <i>Maintain in batches = Yes</i> and <i>Use expiry dates = Yes</i>: ________________________ and ________________________",
    "<b>Order processing, Receipt/Delivery Notes and BOM</b> turned on (F11), if they aren't already.",
    "<b>BOM</b> present in the TEST copy for at least one finished good (enter it if it isn't in Tally yet): ________________________",
    "<b>Price levels:</b> at least 2 exist, each with a price list for a few items.",
    "<b>Party A</b> (Gujarat) on price level 1: ________________________",
    "<b>Party B</b> on price level 2: ________________________",
    "<b>Party C</b> with <b>no</b> price level; its items have a standard selling rate: ________________________",
    "One party <b>outside Gujarat</b>, with a GSTIN from another state: ________________________",
    "One party whose name contains <b>&amp;</b> or an <b>apostrophe</b>: ________________________",
    "One <b>raw-material supplier</b>: ________________________",
    "One <b>service supplier</b> where TDS applies (e.g. transporter, consultant): ________________________",
    "Items at <b>5% GST</b> and at <b>12% or 18% GST</b>: ________________________",
    "At least <b>2 godowns</b> in use: ________________________",
    "One <b>bank</b> ledger and one <b>cash</b> ledger in use: ________________________",
]))

# ------------------------------------------------------------------ 15
part("Enter sample vouchers in the TEST copy", new_page=True)
s.append(P("Enter all of them <b>within one month</b> (for example 1–31 October 2026). Type the code in the first column "
           "(SAMPLE-01, SAMPLE-02…) into each voucher's <b>Reference</b> field (or Narration if the type has no Reference). "
           "After saving, fill in the voucher number, date and total. Skip any that we don't do in real life and write <b>N/A</b>."))
groups = [
    ("Buying", [
        ("Purchase Order", "Raw-material supplier; 2 items, quantity 100 each; with a due date"),
        ("Receipt Note", "Against SAMPLE-01, receiving only <b>60</b> of item 1 (skip if we don't use Receipt Notes)"),
        ("Purchase", "Against SAMPLE-01/02 for the 60 received; one batch item with batch no. and expiry, into godown 2"),
        ("Purchase", "Against SAMPLE-01 for the <b>remaining 40</b> of item 1, plus item 2"),
        ("Debit Note", "Return part of SAMPLE-03 to the supplier"),
        ("Purchase", "Service bill (e.g. transport) with <b>TDS</b> and, if applicable, <b>reverse charge</b>"),
    ]),
    ("Selling", [
        ("Sales Order", "From party A for 2 items"),
        ("Delivery Note", "Against SAMPLE-07 (skip if we don't use Delivery Notes)"),
        ("Sales", "Against SAMPLE-07/08 to party A (Gujarat, price level 1), from godown 2: CGST + SGST"),
        ("Sales", "To the out-of-state party: IGST, with transporter / vehicle details"),
        ("Sales", "To party C (no price level, so standard rate applies)"),
        ("Sales", "One 5% item and one 18% item together, with quantities that give a total with paise (round-off)"),
        ("Sales", "Sell a batch item, picking a specific batch"),
        ("Sales", "With a <b>discount or scheme</b> (e.g. 10+1 free) the way we really do it"),
        ("Credit Note", "Sales return of part of SAMPLE-09, goods back into stock"),
        ("Credit Note", "Rate difference / scheme credit with <b>no</b> stock movement"),
        ("Sales", "To the '&amp;' / apostrophe party, saved as an <b>Optional</b> voucher"),
        ("Purchase", "Any purchase, saved as an <b>Optional</b> voucher"),
        ("Sales", "Any sale, then <b>cancel</b> it"),
    ]),
    ("Money", [
        ("Receipt", "From party A, part-paying SAMPLE-09 by bank (bill-wise, Agst Ref), with bank charges or TDS deducted"),
        ("Receipt", "Advance from a customer"),
        ("Payment", "To the raw-material supplier against SAMPLE-03 by NEFT"),
        ("Payment", "To the service supplier for SAMPLE-06, net of TDS"),
        ("Payment", "Petty cash expense"),
        ("Contra", "Cash deposited into bank"),
    ]),
    ("Factory", [
        ("Manufacturing Journal", "Produce the BOM item from Part 14 using its BOM: raw and packing material consumed, finished goods into a batch, with wastage"),
        ("Stock Journal", "Transfer finished goods from one godown to another"),
        ("Stock Journal", "Write off damaged / expired stock"),
    ]),
    ("Journals", [
        ("Journal", "Monthly salary or expense provision"),
        ("Journal", "Depreciation, or a TDS / GST adjustment, as we normally do it"),
    ]),
]
n = 0
widths = [21 * mm, 25 * mm, W - 106 * mm, 20 * mm, 18 * mm, 22 * mm]
for gname, items in groups:
    rows = [[f"{gname}", "Voucher type", "What to enter", "Voucher no.", "Date", "Total (Rs.)"]]
    for vt, what in items:
        n += 1
        rows.append([f"SAMPLE-{n:02d}", vt, what, "", "", ""])
    t = box_table(rows, widths, fill_cols=(3, 4, 5))
    t.setStyle(TableStyle([("BOTTOMPADDING", (0, 1), (-1, -1), 9)]))
    s.extend([CondPageBreak(40 * mm), t, Spacer(1, 7)])
note = P(f"Anything else we do regularly that isn't in the list above? Add it here as SAMPLE-{n + 1:02d} onwards.", "small")
extra = [["Ref.", "Voucher type", "What it shows", "Voucher no.", "Date", "Total (Rs.)"]] + [[f"SAMPLE-{k:02d}", "", "", "", "", ""] for k in range(n + 1, n + 5)]
t = box_table(extra, widths, zebra=False)
t.setStyle(TableStyle([("BOTTOMPADDING", (0, 1), (-1, -1), 9)]))
s.append(KeepTogether([note, Spacer(1, 3), t]))

# ------------------------------------------------------------------ handover
s.append(CondPageBreak(75 * mm))
s.append(P("When you've finished", "h1"))
s.append(checklist([
    "Return this document with every part filled in, plus the attachments from Part 13.",
    "Leave TallyPrime <b>running</b> on the server with the <b>TEST company open</b>, so the owner or IT can run the data-capture step.",
    "Do <b>not</b> delete or change the sample vouchers until the capture has been done.",
    "Note any question you weren't sure about, so we can go through it together.",
]))
s.append(Spacer(1, 8))
s.append(callout("The capture step only <b>reads</b> from the TEST company; it changes nothing in Tally. The live company is never used for testing.",
                 bg=SOFT, style="body"))
s.append(Spacer(1, 10))
sig = Table([[P("Completed by:", "smallb"), "", P("Date:", "smallb"), ""], [P("Signature:", "smallb"), "", "", ""]],
            colWidths=[30 * mm, 76 * mm, 16 * mm, W - 122 * mm], rowHeights=[11 * mm, 11 * mm])
sig.setStyle(TableStyle([("LINEBELOW", (1, 0), (1, 0), 0.6, INK), ("LINEBELOW", (3, 0), (3, 0), 0.6, INK),
                         ("LINEBELOW", (1, 1), (1, 1), 0.6, INK), ("VALIGN", (0, 0), (-1, -1), "BOTTOM")]))
s.append(sig)
doc.build(s)
