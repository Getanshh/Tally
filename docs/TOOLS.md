# MCP tools

> Architecture: these tools are served by the **cloud MCP server** (`apps/cloud`) to Claude on
> claude.ai (web, mobile) as a custom connector. Read tools are answered by the **agent** on the
> Tally computer through its allow-listed `export`/`health` operations; proposal tools never reach
> Tally. See [`ARCHITECTURE.md`](ARCHITECTURE.md).
>
> The tool descriptions Claude sees are in `apps/cloud/src/mcp.ts`; this page is the overview.

All tools return compact JSON with totals (never raw XML), paginate large results, and say
plainly when Tally is unreachable.

## Read tools (Phase 1) — read from Tally only

| Tool                 | Purpose                                                                                                                                                                                                                                                                                                                                                                                    | Status                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `tally_health`       | Connection status, Tally version, loaded companies, active company                                                                                                                                                                                                                                                                                                                         | planned (client side done: `TallyReadClient.health()`) |
| `list_companies`     | Companies available in Tally                                                                                                                                                                                                                                                                                                                                                               | planned                                                |
| `search_ledgers`     | Find ledgers by partial name/group → exact name, GUID, group, GSTIN                                                                                                                                                                                                                                                                                                                        | planned                                                |
| `search_stock_items` | Find items by partial name → exact name, GUID, unit, HSN, GST rate, standard rates                                                                                                                                                                                                                                                                                                         | planned                                                |
| `get_report`         | Phase 4. `trialBalance`, `profitAndLoss`, `balanceSheet`, `stockSummary` (as of a date); `outstanding` (receivable/payable, aged 0–30/31–60/61–90/91–180/over 180, optionally one party); `ledgerStatement` (running balance); `register` (sales or purchase, returns deducted); `gstSummary` (output vs input tax per head, not a return). Statements, registers and GST: at most 92 days | done (mock; VERIFY R20–R24)                            |
| `get_voucher`        | One voucher by date, type and number                                                                                                                                                                                                                                                                                                                                                       | done                                                   |
| `list_vouchers`      | Vouchers in a date range, optionally by type and party                                                                                                                                                                                                                                                                                                                                     | done                                                   |

## Entry tools (Phase 2) — the agent checks, posts and reads back

Every entry is two calls. Nothing reaches Tally until the user has seen the preview and said yes.

| Tool                   | Purpose                                                                                                                          | Status |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `list_voucher_types`   | Exact voucher type names and the predefined type each is based on                                                                | done   |
| `prepare_voucher`      | Receipt, payment, contra or journal → `invalid` (with exact-name candidates), `blocked` (agent policy) or `ready` with a preview | done   |
| `prepare_party`        | New customer/supplier ledger → refused if the same or a similar name, or the same GSTIN, exists                                  | done   |
| `post_entry`           | Post a confirmed preview (`preview_id` + `preview_hash`): re-check, post with no retry, read back, compare every line            | done   |
| `entry_status`         | previewed / posted / failed / failed_verify / unknown                                                                            | done   |
| `list_godowns`         | Exact godown names (every item line needs one)                                                                                   | done   |
| `prepare_invoice`      | Sales invoice, credit note or sales order with items: rates from the price level or standard rate, GST from the item and states  | done   |
| `list_purchase_orders` | Purchase orders in a date range, optionally for one supplier                                                                     | done   |
| `get_purchase_order`   | One PO: ordered, invoiced and pending quantity per item, and its rate                                                            | done   |
| `prepare_purchase`     | Purchase order (standard cost), purchase invoice against a PO (rate from the PO, at most the pending quantity), debit note       | done   |

Results: `post_entry` returns `posted` with the voucher number when Tally's read-back matches;
`FAILED_VERIFY` (a person must check it in Tally, never auto-fixed) when it doesn't; and
`OUTCOME_UNKNOWN` when Tally didn't answer. Calling `post_entry` again then checks Tally for our
`TB-…` reference first, so it never posts twice.

## Changes and approvals (Phase 3)

Changes to what is already in Tally always need approval in the TallyBridge app (deleting: the Super
Admin only). Claude can only ask; approving needs an authenticator code, entered in the app, never in
Claude.

| Tool                                                                       | Purpose                                                                                                                                 | Status |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `prepare_voucher` / `prepare_invoice` / `prepare_purchase` with `replaces` | Correct a voucher already in Tally: the call is the corrected voucher (same type), checked like a new one; the voucher keeps its number | done   |
| `prepare_voucher_change`                                                   | Cancel or delete a voucher (exact type, number and date) with a reason; the preview shows it as it is now                               | done   |
| `prepare_party_gst_change`                                                 | Change a party's GSTIN, registration type or state from a date                                                                          | done   |
| `post_entry`                                                               | For Confirm/Approval-level previews: sends them to the Approval Centre (`pending_approval`); nothing is posted yet                      | done   |
| `entry_status`                                                             | pending (in the Approval Centre), posted, rejected (or withdrawn / expired), failed, failed_verify, unknown                             | done   |

Every proposal response ends with a sentence for Claude to relay, e.g.
_"Proposal PO-2026-00042 is waiting for approval in the Tally Bridge app. Nothing has been posted to Tally yet."_
