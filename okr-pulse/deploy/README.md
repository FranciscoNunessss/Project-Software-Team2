# Hosting OKR Pulse on our own server (optional)

GitHub Actions still collects the data and builds the dashboard. The last step of
`.github/workflows/okr-pulse.yml` copies the built site to the server with `rsync` over SSH.
The server only serves static files: it holds no GitHub token and runs no cron job. GitHub
Pages keeps working in parallel until you turn it off.

## 1. On the server (once)

```bash
# A user that can only receive the files
sudo adduser --disabled-password --gecos "" okrdeploy
sudo mkdir -p /srv/okr-pulse && sudo chown okrdeploy:okrdeploy /srv/okr-pulse
sudo apt install -y rsync caddy

# A key used only by this workflow
ssh-keygen -t ed25519 -N "" -f okr_deploy -C okr-pulse-deploy
sudo -u okrdeploy mkdir -p ~okrdeploy/.ssh
cat okr_deploy.pub | sudo -u okrdeploy tee -a ~okrdeploy/.ssh/authorized_keys
```

Point a DNS name at the server (for example `okr.example.com`), then copy
`Caddyfile.example` into `/etc/caddy/Caddyfile` (or add its block to the existing one) and
run `sudo systemctl reload caddy`. Caddy gets and renews the HTTPS certificate by itself.

## 2. In GitHub (Settings → Secrets and variables → Actions)

| Secret | Value |
|---|---|
| `OKR_DEPLOY_HOST` | the server's DNS name or IP |
| `OKR_DEPLOY_USER` | `okrdeploy` |
| `OKR_DEPLOY_SSH_KEY` | the contents of the private key `okr_deploy` (then delete it from the server) |
| `OKR_DEPLOY_KNOWN_HOSTS` | the output of `ssh-keyscan <host>`, run from your own computer |

Optional variable: `OKR_DEPLOY_PATH` (default `/srv/okr-pulse`).

The next run of the OKR Pulse workflow (push to `develop`, or Actions → OKR Pulse → Run
workflow) publishes the site. Once it works, you can switch GitHub Pages off.
