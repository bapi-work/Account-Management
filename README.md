# Account Management

Tracks what services such as AWS, Azure and Microsoft 365 cost, and checks their invoices against recorded usage.

## Start

```sh
cp .env.example .env     # first time only; fill in the blanks
docker compose up -d --build
```

Open http://localhost:3100 and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`. You choose a new password at first sign-in; after that the values in `.env` are no longer used.

## How it works

1. **Services**: list what you pay for, with a country, currency, budget, renewal date and the words that identify its invoices. AWS, Azure and Microsoft 365 are already there.
2. **Usage**: enter usage by hand, or import an Excel or CSV export. This is the evidence invoices are checked against.
3. **Invoices**: import PDF (including scans), Word, Excel or CSV files. The app reads the details and line items and runs the checks.
4. **Assign services**: on the Invoices page, tick the invoices, choose a service and press **Assign service**. Approved and rejected invoices must be reopened first.
5. **Verify**: once you have checked an invoice yourself, tick it and press **Verify**. This works before or after approval, for invoices shown as **Not verified** or **Discrepancy**; a discrepancy needs a note. The invoice then shows who verified it and when. Editing it, or a later check that finds a new problem, removes this.
6. **Review**: correct anything misread, tick any line items that don't belong and delete them, then approve or reject. To approve several at once, tick them on the Invoices page and press **Approve**. Approving an invoice with discrepancies needs a note. **Delete** removes the ticked invoices for good; only an Admin can delete approved ones.

Try it with the made-up files in `samples/`: import `sample-usage.csv` on the Usage page, then the three invoices. The Azure one has a deliberate mismatch.

### Checks

| Check | Fails when |
|---|---|
| Required details | Service, number, date, currency or total is missing |
| Duplicate invoice | The service already has an invoice with this number |
| Line arithmetic | Quantity × unit price is not the line amount |
| Lines add up / Total | Lines, subtotal, tax and total do not agree |
| Usage match | Quantity or cost differs from recorded usage by more than the allowed difference (1% by default), or an item has no recorded usage |

Recorded but unbilled usage, going over budget, and a change of more than 25% are warnings. With no recorded usage the result is "Not verified", never "Verified".

### Usage file columns

A heading row with **Item**, plus **Quantity**, **Cost**, or both. Optional: **Service**, **Month** (or a date), **Unit**, **Currency**. Common alternatives such as `MeterCategory` and `CostInBillingCurrency` also work, as do tables with dates down the side and one cost column per item. Importing again replaces matching records.

## Roles

| | Admin | Finance | Contributor | Viewer |
|---|:-:|:-:|:-:|:-:|
| View and export | ✓ | ✓ | ✓ | ✓ |
| Record usage, import and edit invoices | ✓ | ✓ | ✓ | |
| Manage services; verify, approve, reject, delete, mark paid | ✓ | ✓ | | |
| Users, branding, email, alerts, activity log | ✓ | | | |

## Before other people use it

By default only this computer can reach the app. To share it, follow [docs/production.md](docs/production.md), which covers HTTPS with Nginx Proxy Manager, email, backups, updates and troubleshooting. Security findings and remaining risks are in [docs/security.md](docs/security.md).

## Backup and restore

Everything, including invoice files, is in the database. `sh deploy/backup.sh` saves it to `backups/`; on Windows, run it from Git Bash. Restoring is described in [docs/production.md](docs/production.md#restore). `docker compose down -v` deletes all data.

## Tests

```sh
docker compose exec app node --test test/*.test.js
```
