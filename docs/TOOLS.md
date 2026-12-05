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

| Tool                                           | Purpose                                                                            | Status                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `tally_health`                                 | Connection status, Tally version, loaded companies, active company                 | planned (client side done: `TallyReadClient.health()`) |
| `list_companies`                               | Companies available in Tally                                                       | planned                                                |
| `search_ledgers`                               | Find ledgers by partial name/group → exact name, GUID, group, GSTIN                | planned                                                |
| `search_stock_items`                           | Find items by partial name → exact name, GUID, unit, HSN, GST rate, standard rates | planned                                                |
| `get_trial_balance`                            | Trial balance for a date range                                                     | planned                                                |
| `get_profit_and_loss`                          | P&L for a date range                                                               | planned                                                |
| `get_balance_sheet`                            | Balance sheet as on a date                                                         | planned                                                |
| `get_stock_summary`                            | Closing stock by item / group / godown                                             | planned                                                |
| `get_bills_outstanding`                        | Receivables or payables with ageing (0–30, 31–60, 61–90, 90+)                      | planned                                                |
| `get_ledger_statement`                         | Vouchers for a ledger in a date range                                              | planned                                                |
| `get_sales_register` / `get_purchase_register` | Filter by party, item, date range                                                  | planned                                                |
| `get_voucher`                                  | One voucher by number / GUID / reference                                           | planned                                                |
| `get_day_book`                                 | Vouchers in a date range, optionally by type                                       | planned                                                |

## Entry tools (Phase 2) — the agent checks, posts and reads back

Every entry is two calls. Nothing reaches Tally until the user has seen the preview and said yes.

| Tool                                   | Purpose                                                                                                                          | Status       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `list_voucher_types`                   | Exact voucher type names and the predefined type each is based on                                                                | done         |
| `prepare_voucher`                      | Receipt, payment, contra or journal → `invalid` (with exact-name candidates), `blocked` (agent policy) or `ready` with a preview | done         |
| `prepare_party`                        | New customer/supplier ledger → refused if the same or a similar name, or the same GSTIN, exists                                  | done         |
| `post_entry`                           | Post a confirmed preview (`preview_id` + `preview_hash`): re-check, post with no retry, read back, compare every line            | done         |
| `entry_status`                         | previewed / posted / failed / failed_verify / unknown                                                                            | done         |
| sales/purchase invoices, orders, notes | With items, price levels and GST                                                                                                 | Phase 2 next |

Results: `post_entry` returns `posted` with the voucher number when Tally's read-back matches;
`FAILED_VERIFY` (a person must check it in Tally, never auto-fixed) when it doesn't; and
`OUTCOME_UNKNOWN` when Tally didn't answer. Calling `post_entry` again then checks Tally for our
`TB-…` reference first, so it never posts twice.

## Approval tools (Phase 3)

| Tool                       | Purpose                                               | Status            |
| -------------------------- | ----------------------------------------------------- | ----------------- |
| `propose_purchase_order`   | Validate + store a PENDING purchase order proposal    | planned (Phase 2) |
| `propose_sales_invoice`    | Same for sales; rate from price level / standard rate | planned (Phase 3) |
| `propose_purchase_invoice` | Same for purchases; optionally linked to a PO         | planned (Phase 3) |
| `get_proposal_status`      | Status + verification result                          | planned (Phase 2) |
| `list_proposals`           | Recent proposals, filterable by status                | planned (Phase 2) |

Every proposal response ends with a sentence for Claude to relay, e.g.
_"Proposal PO-2026-00042 is waiting for approval in the Tally Bridge app. Nothing has been posted to Tally yet."_
