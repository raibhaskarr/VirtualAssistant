# Deploy — dev Azure box (`tsadmin@20.40.40.244`)

Personal dev environment for virtualAssistant. Postgres is already on the box. On every push
to `develop`, the `.github/workflows/deploy.yml` workflow runs:

1. **Verify** — clones a sibling AIPlatformNode, installs, builds, typechecks, tests.
2. **Deploy** — SSHes in as `tsadmin`, invokes `remote-deploy.sh`, which git-pulls both repos,
   builds, runs `prisma migrate deploy`, restarts the user-systemd `virtualassistant.service`.

Pull-requests trigger the verify job only. Only merging to `develop` triggers the deploy.

## One-time server setup (`tsadmin@20.40.40.244`)

Run these once on the box, by hand.

### 1. Packages

```bash
# Node 22 via NodeSource
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git

# Verify
node -v   # expect v22.x
npm -v
git --version
```

### 2. Enable user-level systemd to survive logout

```bash
sudo loginctl enable-linger tsadmin
```

### 3. SSH deploy key

On your laptop, generate a dedicated keypair (don't reuse your personal key):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/virtualassistant-deploy -C "virtualassistant-deploy" -N ""
```

Copy the **public** key to the server:

```bash
ssh-copy-id -i ~/.ssh/virtualassistant-deploy.pub tsadmin@20.40.40.244
```

The **private** key goes into the GitHub repo's secrets — see "GitHub repo secrets" below.

### 4. Install the systemd unit

Copy this file to the box (or paste it in via your editor):

```bash
scp deploy/virtualassistant.service tsadmin@20.40.40.244:~/.config/systemd/user/
```

If `~/.config/systemd/user/` doesn't exist on the box, `mkdir -p` it first.

Then on the box:

```bash
systemctl --user daemon-reload
systemctl --user enable virtualassistant
# Don't start yet — we need .env + a code checkout first (next steps).
```

### 5. Clone both repos

On the box:

```bash
cd ~
git clone https://github.com/raibhaskarr/AIPlatformNode.git
mkdir -p ~/tradesocio
git clone https://github.com/raibhaskarr/VirtualAssistant.git ~/tradesocio/virtualAssistant
```

(The deploy script will keep both in sync going forward; this is just the initial clone.)

### 6. `.env` on the box

On the box, create `~/tradesocio/virtualAssistant/.env` with real values:

```bash
cat > ~/tradesocio/virtualAssistant/.env <<'EOF'
NODE_ENV=production
PORT=3030
LOG_LEVEL=info
DATABASE_URL=postgresql://USER:PASS@localhost:5432/virtualassistant?schema=public
VA_VECTOR_TABLE=va_chunks
# Optional — unset = fake embeddings; set one = real provider
# ANTHROPIC_API_KEY=
# OPENAI_API_KEY=
# VOYAGE_API_KEY=
EOF
chmod 600 ~/tradesocio/virtualAssistant/.env
```

Fill in the `DATABASE_URL` for the already-deployed Postgres. The vector table + HNSW index are
created on first server start (idempotent).

### 7. Bootstrap build (first time only)

The deploy script does this on every run, but for the first start before the workflow has ever
succeeded:

```bash
cd ~/AIPlatformNode && npm ci && npm run build
cd ~/tradesocio/virtualAssistant && npm ci
cd ~/tradesocio/virtualAssistant/backend && npx prisma generate && npx prisma migrate deploy && npm run build

systemctl --user start virtualassistant
systemctl --user status virtualassistant --no-pager
curl -sf http://localhost:3030/api/health | jq .
```

## GitHub repo secrets

In https://github.com/raibhaskarr/VirtualAssistant → Settings → Secrets and variables → Actions,
add:

| Secret | Value |
| --- | --- |
| `DEPLOY_SSH_KEY` | **Private** key from `~/.ssh/virtualassistant-deploy` on your laptop (whole file, incl. begin/end lines) |
| `DEPLOY_HOST` | `20.40.40.244` |
| `DEPLOY_USER` | `tsadmin` |

## Updating the systemd unit

If `deploy/virtualassistant.service` ever changes, the deploy script runs `systemctl --user
daemon-reload` but it does NOT re-copy the unit from the repo into
`~/.config/systemd/user/`. Do that step by hand when you change the unit:

```bash
scp deploy/virtualassistant.service tsadmin@20.40.40.244:~/.config/systemd/user/
ssh tsadmin@20.40.40.244 'systemctl --user daemon-reload && systemctl --user restart virtualassistant'
```

(We don't automate the unit-file copy because it's a rare change and a bad unit can brick the
service loop, which is hard to recover from mid-deploy.)

## Verifying a deploy

After a successful workflow run:

```bash
# From anywhere
curl -sf http://20.40.40.244:3030/api/health | jq .

# On the box
systemctl --user status virtualassistant --no-pager
journalctl --user -u virtualassistant -f
```

## Rollback

If a deploy breaks the service:

```bash
# On the box, reset to a known-good SHA (e.g. the previous deploy)
cd ~/virtualAssistant
git fetch origin
git reset --hard <good-sha>
(cd backend && npx prisma generate && npm run build)
systemctl --user restart virtualassistant
```

Then fix forward on a new PR — don't leave the deploy pipeline in a state that would
re-deploy the broken SHA.
