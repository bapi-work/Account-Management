# Running Account Management in production

For the person who installs and looks after the server. It covers a Linux server with Docker, with [Nginx Proxy Manager](https://nginxproxymanager.com/) (NPM) providing HTTPS.

```
Browser ──HTTPS──> Nginx Proxy Manager ──"proxy" network──> app ──"backend" network──> database
                   ports 80 and 443                         no open port              no internet access
```

## 1. Before you start

- A server with Docker Engine and Docker Compose 2.24.4 or later (`docker compose version`). Allow 4 GB of memory: the app can use up to 1.5 GB and the database up to 1 GB.
- A domain name, such as `accounts.example.com`, whose DNS record points to the server.
- Ports 80 and 443 open to the people who will use it. Let's Encrypt needs port 80 open to the internet, unless you use its DNS option.
- SMTP details from your email provider.

## 2. Nginx Proxy Manager

NPM and the app talk over a shared Docker network. Create it once:

```sh
docker network create proxy
```

**If NPM already runs on this server**, add the `proxy` network to its own compose file, as in [deploy/nginx-proxy-manager.yml](../deploy/nginx-proxy-manager.yml), and restart it. If it already uses a shared network, skip the command above and put that network's name in `PROXY_NETWORK` in step 3.

**If it doesn't**, start it from the project folder:

```sh
docker compose -f deploy/nginx-proxy-manager.yml up -d
```

Its admin page listens on the server only. From your own computer, open a tunnel, then go to <http://localhost:8181> and create the NPM administrator straight away:

```sh
ssh -L 8181:127.0.0.1:81 you@your-server
```

Never open port 81 to the internet.

## 3. The app

Copy the project folder to the server, for example to `/opt/account-management`, and create its settings:

```sh
cd /opt/account-management
cp .env.example .env
chmod 600 .env
```

Edit `.env`:

| Setting | Value |
|---|---|
| `POSTGRES_PASSWORD` | Output of `openssl rand -hex 32` |
| `APP_SECRET` | Output of a second `openssl rand -hex 32` |
| `ADMIN_EMAIL` | The first administrator's real address. Password resets go here |
| `ADMIN_PASSWORD` | A temporary password of at least 10 characters |
| `PUBLIC_URL` | `https://accounts.example.com`, exactly as people will open it |
| `COMPOSE_PATH_SEPARATOR`, `COMPOSE_FILE` | Remove the `#` in front of both |
| `PROXY_NETWORK` | Only if the shared network is not called `proxy` |

Start it:

```sh
docker compose up -d --build --wait
docker compose ps
```

Both containers should show `healthy`, and neither should show a port open on the host.

## 4. Proxy host

In NPM, go to **Hosts > Proxy Hosts > Add Proxy Host**.

| Tab | Setting | Value |
|---|---|---|
| Details | Domain Names | `accounts.example.com` |
| | Scheme | `http` |
| | Forward Hostname | `account-management` |
| | Forward Port | `3000` |
| | Cache Assets | **Off**. Otherwise people can get old pages after an update |
| | Block Common Exploits | **Off**. See the note below |
| | Websockets Support | Off. The app does not use them |
| SSL | SSL Certificate | Request a new certificate |
| | Force SSL | **On** |
| | HTTP/2 Support | On |
| | HSTS Enabled | Off. The app sends this header itself |

In the advanced (custom Nginx configuration) box, enter:

```nginx
client_max_body_size 20m;
proxy_read_timeout 300s;
proxy_send_timeout 300s;
```

Large scanned invoices can take minutes to read, and NPM's default limit is 90 seconds.

**Why Block Common Exploits is off:** it searches web addresses for suspicious words, and the app puts the invoice's file name in the address when importing. A file called `union select (Dec).xlsx` was refused in testing. The app does not rely on this filter for its protection.

**To limit who can reach the app**, create an Access List with your office or VPN addresses and select it on the Details tab. This is worth doing, because the app has no two-step sign-in.

### Check it

```sh
curl -I http://accounts.example.com            # 301, to https
curl https://accounts.example.com/api/health   # {"ok":true}
```

## 5. First sign-in

1. Open the site, sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`, and choose a new password.
2. Clear `ADMIN_PASSWORD` in `.env` and run `docker compose up -d`. It is no longer needed.
3. **Settings > Email**: enter the SMTP details and send a test email. Use STARTTLS or TLS.
4. **Settings**: set the name, logo, currency, date order and alert recipients.
5. **Users**: add people with the lowest role that fits. Keep two administrators, so that one can let the other back in.
6. **Activity log**: check that your sign-in shows your own address. If everyone has the same address, see Troubleshooting.

## 6. Moving existing data to the server

Take a backup on the old computer, copy it across, then follow **Restore** below on the server. Use the **same `APP_SECRET`** as the old installation, or enter the SMTP password again afterwards. User accounts and passwords move with the data.

## 7. Backup

All data, including invoice files, is in the database. This saves it to `backups/`, checks that the file can be read, and deletes backups older than 30 days:

```sh
sh deploy/backup.sh
```

Run it every night with `crontab -e`:

```
0 2 * * * cd /opt/account-management && sh deploy/backup.sh >> backups/backup.log 2>&1
```

- Copy backups to another machine. They contain invoices and user details, so encrypt them.
- Keep a copy of `.env` somewhere safe, apart from the backups.
- Back up NPM's data too; it holds the proxy hosts and certificates.
- Practise a restore every few months.

### Restore

This **replaces everything** in the current database. Take a backup first.

```sh
docker compose stop app
docker compose exec -T db pg_restore -U accounts -d accounts --clean --if-exists --single-transaction < backups/FILE.dump
docker compose up -d --wait
```

If the restore fails, nothing is changed.

## 8. Updates

Monthly, and when a security fix is announced. Back up first.

```sh
sh deploy/backup.sh
docker compose build --pull app      # app, with current system packages
docker compose pull db               # PostgreSQL 17 fixes
docker compose up -d --wait
docker compose exec app node --test test/*.test.js
```

For NPM: `docker compose -f deploy/nginx-proxy-manager.yml pull`, then `up -d` with the same file.

Rebuilding does not update the app's own libraries, which are fixed in `package-lock.json`. Check those with `npm audit --omit=dev` on a computer with Node.js. `xlsx` (SheetJS) is installed from its publisher and npm may not report problems with it, so also check <https://docs.sheetjs.com/>.

- **Node.js 22** stops receiving security fixes in April 2027. Move the `Dockerfile` to a newer long-term version before then, and run the tests.
- **PostgreSQL**: changing from 17 to a later major version needs a backup and restore. Do not just change the version number.

To go back after a failed update, restore the previous project files, run `docker compose up -d --build`, and restore the backup if the database was changed.

## 9. Monitoring

| What | How |
|---|---|
| Is it up? | Check `https://accounts.example.com/api/health` with an uptime monitor. It also tests the database |
| Errors | `docker compose logs --since 1h app` |
| Container state | `docker compose ps` |
| Disk space | `docker system df -v`, and the size of `backups/` |
| Sign-in failures, emails not sent | **Activity log** in the app |

Container logs are limited to 50 MB each. NPM's access logs include invoice file names and search words, so limit who can read them. The activity log is kept indefinitely and records the network address of each sign-in; take this into account in your privacy notice.

## 10. Troubleshooting

| Problem | Likely cause |
|---|---|
| 502 Bad Gateway | The app is not running, NPM is not on the shared network, or the forward hostname is wrong |
| Sign-in seems to work, then asks again | The site was opened over `http://`, or `PUBLIC_URL` does not start with `https://` |
| Links in emails go to the wrong place | `PUBLIC_URL` is wrong. Correct it and run `docker compose up -d` |
| 403 Forbidden when importing | Block Common Exploits is on in NPM |
| 413 when importing | The file is over 15 MB, or the `client_max_body_size` line is missing |
| 504 when importing | The timeout lines are missing from the proxy host |
| "Too many attempts" for everybody | The app sees one address for everyone, usually because there is another proxy, such as Cloudflare, in front of NPM. Set `TRUST_PROXY` to the number of proxies, and let only that service reach NPM |
| `network proxy declared as external, but could not be found` | Run `docker network create proxy` |
| Email fails | See **Activity log**. Many server hosts block port 25; use 587 or 465 |
| "The saved SMTP password can no longer be read" | `APP_SECRET` changed. Enter the SMTP password again |
| The only administrator is locked out | Use "Forgot password" if email works. Otherwise see below |

If email is not set up and no administrator can sign in, set a temporary password from the server. The user is asked to change it at the next sign-in:

```sh
docker compose exec -e EMAIL=admin@example.com -e NEW_PASSWORD='temporary-password' app node -e "
Promise.all([import('/app/server/db.js'), import('/app/server/auth.js')]).then(async ([d, a]) => {
  const r = await d.q('UPDATE users SET password_hash = \$1, must_change_password = true, active = true WHERE lower(email) = lower(\$2) RETURNING email', [await a.hashPassword(process.env.NEW_PASSWORD), process.env.EMAIL]);
  console.log(r.length ? 'Password changed' : 'No such user'); await d.pool.end(); })"
```

## 11. NPM on a different server

Leave `COMPOSE_FILE` commented out, so the app opens a port. Then set `BIND_ADDRESS` to this server's **private** address and `TRUST_PROXY=1`, and forward NPM to that address on port 3100.

Allow only the NPM server to reach port 3100, using your provider's or network's firewall. Docker's open ports bypass `ufw` rules. Traffic between the two servers is not encrypted, so use a private network or VPN. This layout has not been tested.

## Go-live checklist

- [ ] `http://` redirects to `https://`, and the certificate is valid
- [ ] `docker compose ps` shows no host ports for the app or database
- [ ] NPM's port 81 cannot be reached from outside
- [ ] `.env` is readable only by its owner, and `ADMIN_PASSWORD` is cleared
- [ ] A test email arrives and its link opens the right address
- [ ] The nightly backup runs, is copied elsewhere, and has been restored once as a test
- [ ] There are two administrators, and other people have the lowest role that fits
- [ ] The first invoices from each supplier have been compared with the originals

See also [security.md](security.md).
