# Security review, 28 December 2026

For whoever runs or approves this system. It covers version 1.0.0 of Account Management: the code, its libraries, the container images, and live attack tests on a separate copy with made-up data. The review was done by Claude, the AI that also wrote the app. It is not an independent penetration test; consider commissioning one if the system will be open to the internet.

## Result

Seven problems were found and fixed. After the fixes, every attack test passed, and the scan found no known vulnerabilities in the app's image. The remaining risks are listed below; the main one is that there is no two-step sign-in.

## Fixed

| Severity | Problem | Fix |
|---|---|---|
| High | A Contributor could crash the app with a 1.8 MB Word file that unpacks to 1.8 GB | Files that unpack to more than 200 MB are refused |
| High | A Contributor could freeze the app for everyone for over a minute by importing a very large usage file and invoice | The comparison was rewritten and limited. The same test now takes 0.3 seconds |
| Medium | An invoice could be edited after an approver opened it but before they clicked Approve, so they approved figures they had not seen | Approving or rejecting now fails if the invoice has changed since it was opened |
| Medium | The image included the `npm` tool, whose libraries had 54 known vulnerabilities (1 critical), and outdated system packages with 12 more. The running app does not use `npm` | `npm` removed and system packages updated |
| Low | After a user's email address was changed, a password link already sent to the old address still worked | Changing the address cancels outstanding links |
| Low | Text containing a null character caused a server error | It is refused with a clear message |
| Low | Any number of uploads could wait in memory at once | At most 20 at a time |

Two improvements were also made: sign-ins and failed sign-ins now record the network address, and a small timing difference on the "Forgot password" page that might have revealed who has an account was removed.

## Tested

| Area | Tests |
|---|---|
| Permissions | 112 requests covering every protected action: without signing in, with each role that lacks the permission, and forged from another site. All refused |
| Code injection | Script and SQL text in searches, sign-in, service names, usage and file names. No script ran in a browser on the six pages checked |
| Uploads | Unpacking bombs, a flood of 60 files of 14 MB, oversized files, wrong file types, damaged PDFs, SVG logos |
| Sign-in | Limit after 10 failures in 15 minutes per address, including with forged addresses through Nginx Proxy Manager; single-use links; cookie protection |
| Server | Access to files outside the public folder; security headers |
| Production setup | HTTPS redirect, secure cookie, 14.5 MB and scanned uploads through Nginx Proxy Manager 2.17.1; database not reachable from the proxy and with no internet access; backup and restore |
| Libraries and images | `npm audit` and Trivy |

## Protections in place

- Passwords are hashed with bcrypt. Sessions last 12 hours, and changing a password ends the user's other sessions.
- Permissions are checked on the server for every request.
- The SMTP password is encrypted and never shown again, and is not reused for a different mail server.
- Invoice files are read in a separate thread with time and memory limits, and are not sent to any outside service.
- The app container runs without administrator rights on a read-only file system.

## Remaining risks

| Risk | What to do |
|---|---|
| **No two-step sign-in**, and passwords only need 10 characters | Limit access to office or VPN addresses in Nginx Proxy Manager, and use a password manager |
| Sign-in attempts are limited per address, not per account, so many addresses could be used to guess one password. A per-account limit would let anyone lock out an administrator | Same as above. Watch for failures in the activity log |
| One person can work alone: Finance users can verify and approve invoices they imported, even with a discrepancy if they add a note, and Contributors can enter both an invoice and the usage it is checked against | Have a second person approve. The activity log shows who did what, but not the old values of edited records |
| Administrators can point the email settings at any server, including internal ones | Give the Admin role only to trusted people |
| Files and data are not encrypted on disk | Use an encrypted server disk, and encrypt backups |
| The official PostgreSQL image has scan findings: 13 in system packages, and 66 (1 critical) in `gosu`, a small tool used only as the container starts | The database cannot be reached from the network. Update the image monthly |
| `npm audit` may miss problems in SheetJS, which is not installed from the npm registry. Version 0.20.3 is in use | Check the publisher's site when updating |

Not reviewed: the server, firewall, email provider and the security of Nginx Proxy Manager itself. Real certificates from Let's Encrypt were not tested; a self-signed certificate was used.

## Reporting and response

If you suspect a break-in: take a backup as evidence, turn off the affected users (this signs them out immediately), save the activity log and the Nginx Proxy Manager logs, then change `APP_SECRET`, the SMTP password and all administrator passwords. To sign everyone out:

```sh
docker compose exec db psql -U accounts -d accounts -c "DELETE FROM sessions"
```
