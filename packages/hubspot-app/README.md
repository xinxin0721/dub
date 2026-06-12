# Dub HubSpot App

HubSpot app integration for Dub, with environment-specific configurations for production (`app.dub.co`) and preview (`preview.dub.co`).

## Project Structure

```
packages/hubspot-app/
├── config/
│   ├── production/app/          # Production configs (app.dub.co)
│   │   ├── app-hsmeta.json      #   marketplace + oauth
│   │   └── webhooks/
│   │       └── webhooks-hsmeta.json
│   └── preview/app/             # Preview configs (preview.dub.co)
│       ├── app-hsmeta.json      #   private + static
│       └── webhooks/
│           └── webhooks-hsmeta.json
├── scripts/
│   └── manifest.js              # Config generator + cross-env validator
├── src/app/                     # Runtime source — hsmeta files are GENERATED here
└── hsproject.json
```

> **Important:** The `*-hsmeta.json` files in `src/app/` are **generated** by
> `scripts/manifest.js` from the source configs in `config/`. Do not edit them
> directly — edit the files in `config/{production,preview}/` instead.

## Upload Workflow

### Production

```bash
pnpm upload:production --account=<production-account-id>
```

- Uses manifest: `config/production/`
- OAuth callback: `https://app.dub.co/api/hubspot/callback`
- Webhook target: `https://app.dub.co/api/hubspot/webhook`
- Distribution: `marketplace`, Auth: `oauth`

### Preview

```bash
pnpm upload:preview --account=<preview-account-id>
```

- Uses manifest: `config/preview/`
- OAuth callback: `https://preview.dub.co/api/hubspot/callback`
- Webhook target: `https://preview.dub.co/api/hubspot/webhook`
- Distribution: `private`, Auth: `static`

### Validate Only (no upload)

```bash
pnpm validate
```

Validates **both** production and preview configs, checking that:

1. OAuth callback domains match the target environment
2. Webhook targetUrl domains match the target environment
3. No cross-environment domain mixing (e.g., preview callback + production webhook)
4. All URLs are well-formed

### Prepare (validate + copy, no upload)

```bash
pnpm prepare:production   # validate + copy production config to src/
pnpm prepare:preview      # validate + copy preview config to src/
```

### Clean Generated Files

```bash
pnpm clean
```

Removes generated `*-hsmeta.json` files from `src/`. Run this when switching
between environments or to return to a clean state.

## Development

```bash
# Install dependencies
pnpm install

# Set up local dev environment
pnpm hs project dev

# Add a new component
pnpm hs project add

# List connected accounts
pnpm hs account list
```
