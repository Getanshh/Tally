# Regenerates docs/Accountant-Checklist.pdf (needs Python 3 + reportlab, DejaVu fonts).
# Usage: python3 docs/tools/make-accountant-checklist.py docs/Accountant-Checklist.pdf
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
    c.drawString(18 * mm, 10 * mm, "Tally Bridge · What we need from the accountant · Baijay International Private Limited")
    c.drawRightString(A4[0] - 18 * mm, 10 * mm, f"Page {doc.page}")
    c.setStrokeColor(RULE); c.line(18 * mm, 14 * mm, A4[0] - 18 * mm, 14 * mm); c.restoreState()

out = sys.argv[1]
doc = BaseDocTemplate(out, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm, bottomMargin=20 * mm,
                      title="What we need from the accountant", author="Baijay International Private Limited",
                      subject="Tally Bridge: TEST company setup, information and sample vouchers")
doc.addPageTemplates([PageTemplate("p", [Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="f")], onPage=on_page)])

s = []
s += [P("What we need from the accountant", "title"),
      P("Tally Bridge project · Baijay International Private Limited (Charliee) · TallyPrime 6 · 30 November 2026", "sub"),
      Spacer(1, 10)]
s.append(P("We are building a tool that lets Claude read our Tally data and <b>prepare</b> purchase orders and invoices. "
           "Nothing is posted until a person approves it in a separate app. Before we can build the next stages, we need your help with four things:"))
s.append(box_table([
    ["Part", "What", "Time"],
    ["1", "Make a <b>TEST copy</b> of the company", "15 min"],
    ["2", "Answer the <b>questions</b> about how our books are set up", "20 min"],
    ["3", "Set up some <b>masters</b> in the TEST copy (batches, price levels, parties, items, godowns)", "20 min"],
    ["4", "Enter <b>12 sample vouchers</b> in the TEST copy and note their numbers and totals", "45 min"],
], [14 * mm, W - 38 * mm, 24 * mm]))
s.append(Spacer(1, 8))
s.append(callout("<b>Important:</b> do parts 3 and 4 <b>only in the TEST copy</b>. Never enter sample vouchers or change settings in the "
                 "live company <b>Baijay International Private Limited</b>. Before you save anything, check that the company name shown in Tally ends in <b>TEST</b>."))

# Part 1
s.append(P("Part 1 · Make a TEST copy of the company", "h1"))
s.append(checklist([
    "Take a backup of the live company: <b>Data → Backup</b>.",
    "Restore it into a <b>separate data folder</b>, for example <b>D:\\TallyData-TEST</b> (<b>Data → Restore</b>). Do not restore it over the live data folder.",
    "Open the restored copy and rename it: <b>Alt+K (Company) → Alter</b>. Suggested name: <b>Baijay International Private Limited TEST</b>.",
    "Write the exact TEST company name here (spelling, spaces and capitals must match Tally): ______________________________________________",
]))
s.append(Spacer(1, 3))
s.append(P("Menu paths can differ slightly between TallyPrime releases. What matters is a restored copy in its own folder, with <b>TEST</b> in the name.", "small"))

# Part 2
s.append(PageBreak())
s.append(P("Part 2 · Questions about our books", "h1"))
s.append(P("Please write the answers in the right-hand column, using the <b>exact names</b> as they appear in Tally."))
qs = [
    ("Company", [
        ("Financial year start and 'books beginning from' date", ""),
        ("Books lock date, if one is set (date before which no entry is allowed)", ""),
        ("Company GSTIN and state as entered in Tally", ""),
    ]),
    ("Ledgers", [
        ("Names of the GST ledgers: CGST, SGST, IGST (one per rate, or one each?)", ""),
        ("Name of the round-off ledger, and how round-off is done on invoices (nearest rupee? automatic?)", ""),
        ("Sales ledger name(s) used on sales invoices (e.g. 'Sales GST 5%', 'Sales GST 18%')", ""),
        ("Purchase ledger name(s) used on purchase invoices", ""),
        ("Are customers and suppliers kept in sub-groups under Sundry Debtors / Sundry Creditors? Which ones?", ""),
        ("Ledgers for freight, packing or other charges added to invoices (if any)", ""),
    ]),
    ("Pricing and stock", [
        ("Names of all price levels (e.g. Distributor, Super Stockist, Retailer)", ""),
        ("Are price lists entered with an 'applicable from' date? How often do they change?", ""),
        ("Do all items have a standard selling rate? (used when a party has no price level)", ""),
        ("Godown names, and which one is the main godown", ""),
        ("Units used (Kg, Nos, Box, Carton…) and any compound units (e.g. Box of 12 Nos)", ""),
        ("Batch tracking: which items should be batch-wise, and do they need expiry and manufacturing dates?", ""),
    ]),
    ("Vouchers and process", [
        ("Voucher numbering for Purchase Order, Sales and Purchase: automatic or manual?", ""),
        ("When goods arrive, do we make a Receipt Note first, or a Purchase invoice straight against the PO?", ""),
        ("Do we give or receive discounts on invoices? How are they entered (item-level discount column or a separate ledger)?", ""),
        ("Is TCS or TDS applied on any sales or purchases? Which ones?", ""),
        ("Do we use e-invoicing (IRN) or e-way bills from Tally?", ""),
        ("Do you use Optional vouchers today? Who converts them into regular vouchers, and how often?", ""),
    ]),
    ("People", [
        ("Who should approve entries in the new app? Names and role for each: viewer (can only look), approver, or admin", ""),
        ("Entries above Rs. 1,00,000 need two different approvers. Who are the two people?", ""),
    ]),
]
for group, items in qs:
    rows = [[group, "Your answer"]] + [[q, ""] for q, _ in items]
    t = box_table(rows, [W * 0.52, W * 0.48], zebra=False)
    t.setStyle(TableStyle([("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white]), ("BACKGROUND", (0, 1), (0, -1), SOFT),
                           ("BOTTOMPADDING", (0, 1), (-1, -1), 12), ("TOPPADDING", (0, 1), (-1, -1), 6)]))
    s += [KeepTogether([t]), Spacer(1, 7)]

# Part 3
s.append(CondPageBreak(120 * mm))
s.append(P("Part 3 · Set up masters in the TEST copy", "h1"))
s.append(P("The sample vouchers in Part 4 need these masters. Tick each item when it's done."))
s.append(checklist([
    "<b>Batches:</b> F11 (Features) → Inventory → turn on batch-wise details, expiry dates and manufacturing dates.",
    "Choose <b>2 items</b> and set <i>Maintain in batches = Yes</i> and <i>Track date of manufacture / Use expiry dates = Yes</i>. "
    "Items: ________________________ and ________________________",
    "<b>Price levels:</b> make sure at least <b>2 price levels</b> exist, each with a price list for a few items.",
    "<b>Party A</b> (in Gujarat) is assigned price level 1: ________________________",
    "<b>Party B</b> is assigned price level 2: ________________________",
    "<b>Party C</b> has <b>no</b> price level, and the items it buys have a <b>standard selling rate</b>: ________________________",
    "One party <b>outside Gujarat</b>, with a GSTIN from another state: ________________________",
    "One party whose name contains <b>&amp;</b> or an <b>apostrophe</b> (e.g. 'Ram &amp; Sons', 'Shree Ram's'): ________________________",
    "One <b>supplier</b> for the purchase order: ________________________",
    "One item at <b>5% GST</b> and one at <b>12% or 18% GST</b>: ________________________",
    "At least <b>2 godowns</b> in use: ________________________",
]))

# Part 4
s.append(PageBreak())
s.append(P("Part 4 · Enter 12 sample vouchers in the TEST copy", "h1"))
s.append(P("Enter all of them <b>within one month</b> (for example 1–31 October 2026). Type the code in the first column "
           "(SAMPLE-01, SAMPLE-02…) into each voucher's <b>Reference</b> field. After saving, fill in the voucher number, date and total."))
v = [
    ("SAMPLE-01", "Purchase Order", "Supplier from Part 3; 2 items, quantity 100 each; with a due date"),
    ("SAMPLE-02", "Purchase", "Against SAMPLE-01, receiving only <b>60</b> of item 1. Include one batch item with batch no. and expiry, into godown 2"),
    ("SAMPLE-03", "Purchase", "Against SAMPLE-01 for the <b>remaining 40</b> of item 1, plus item 2"),
    ("SAMPLE-04", "Sales", "To party A (Gujarat, price level 1), from godown 2 (CGST + SGST)"),
    ("SAMPLE-05", "Sales", "To the out-of-state party (IGST)"),
    ("SAMPLE-06", "Sales", "To party C (no price level, so standard rate applies)"),
    ("SAMPLE-07", "Sales", "One 5% item and one 18% item together, with quantities that give a total with paise (to see round-off)"),
    ("SAMPLE-08", "Sales", "Sell a batch item, picking a specific batch"),
    ("SAMPLE-09", "Sales", "To the '&amp;' / apostrophe party, saved as an <b>Optional</b> voucher"),
    ("SAMPLE-10", "Purchase", "Any purchase, saved as an <b>Optional</b> voucher"),
    ("SAMPLE-11", "Receipt", "From party A, part-paying SAMPLE-04 (bill-wise, Agst Ref)"),
    ("SAMPLE-12", "Sales", "Any sale, then <b>cancel</b> it"),
]
rows = [["Ref.", "Voucher type", "What to enter", "Voucher no.", "Date", "Total (Rs.)"]]
rows += [[a, b, c, "", "", ""] for a, b, c in v]
t = box_table(rows, [21 * mm, 20 * mm, W - 101 * mm, 20 * mm, 18 * mm, 22 * mm], fill_cols=(3, 4, 5))
t.setStyle(TableStyle([("BOTTOMPADDING", (0, 1), (-1, -1), 9)]))
s.append(t)
s.append(Spacer(1, 6))
s.append(P("If your process uses <b>discounts</b>, <b>TCS/TDS</b>, <b>freight</b> or <b>Receipt Notes</b> (see Part 2), please add one extra sample voucher "
           "for each, with references SAMPLE-13, SAMPLE-14 and so on, and list them below.", "small"))
extra = [["Ref.", "Voucher type", "What it shows", "Voucher no.", "Date", "Total (Rs.)"]] + [[f"SAMPLE-{n}", "", "", "", "", ""] for n in (13, 14, 15)]
s.append(Spacer(1, 4))
s.append(box_table(extra, [21 * mm, 20 * mm, W - 101 * mm, 20 * mm, 18 * mm, 22 * mm], zebra=False))

# Handover
s.append(CondPageBreak(62 * mm))
s.append(P("When you've finished", "h1"))
s.append(checklist([
    "Return this sheet with Parts 1–4 filled in.",
    "Leave TallyPrime <b>running</b> on the server with the <b>TEST company open</b>, so the owner or IT can run the data-capture step.",
    "Do <b>not</b> delete or change the sample vouchers until the capture has been done.",
]))
s.append(Spacer(1, 8))
s.append(callout("The capture step only <b>reads</b> from the TEST company; it does not change anything in Tally. "
                 "The live company is never used for testing.", bg=SOFT, style="body"))
s.append(Spacer(1, 10))
sig = Table([[P("Completed by:", "smallb"), "", P("Date:", "smallb"), ""], [P("Signature:", "smallb"), "", "", ""]],
            colWidths=[30 * mm, 76 * mm, 16 * mm, W - 122 * mm], rowHeights=[11 * mm, 11 * mm])
sig.setStyle(TableStyle([("LINEBELOW", (1, 0), (1, 0), 0.6, INK), ("LINEBELOW", (3, 0), (3, 0), 0.6, INK),
                         ("LINEBELOW", (1, 1), (1, 1), 0.6, INK), ("VALIGN", (0, 0), (-1, -1), "BOTTOM")]))
s.append(sig)
doc.build(s)
