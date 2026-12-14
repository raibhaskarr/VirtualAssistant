#!/usr/bin/env tsx
/**
 * One-time Microsoft Graph OAuth setup using device code flow.
 *
 * Usage (from backend/ directory):
 *   node --env-file=../.env --import tsx scripts/teams-auth.ts
 *
 * What it does:
 *   1. Requests a device code from Azure AD
 *   2. Prints a URL + code — open it in your browser and sign in
 *   3. Polls until auth completes
 *   4. Prints the refresh token to add to your .env as MS_REFRESH_TOKEN
 *
 * Required env vars before running:
 *   MS_TENANT_ID     Azure AD tenant ID (from app registration)
 *   MS_CLIENT_ID     App client ID
 *   MS_CLIENT_SECRET App client secret
 */

const tenantId = process.env["MS_TENANT_ID"];
const clientId = process.env["MS_CLIENT_ID"];
const clientSecret = process.env["MS_CLIENT_SECRET"];

if (!tenantId || !clientId || !clientSecret) {
  console.error(
    "Required env vars missing: MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET\n\n" +
    "Set them in virtualAssistant/.env then re-run:\n" +
    "  node --env-file=../.env --import tsx scripts/teams-auth.ts"
  );
  process.exit(1);
}

const SCOPES = [
  "https://graph.microsoft.com/Chat.ReadWrite",
  "https://graph.microsoft.com/Chat.Create",
  "https://graph.microsoft.com/ChannelMessage.Read.All",
  "https://graph.microsoft.com/Team.ReadBasic.All",
  "https://graph.microsoft.com/User.Read",
  "https://graph.microsoft.com/Mail.Read",
  "https://graph.microsoft.com/MailboxSettings.Read",
  "https://graph.microsoft.com/OnlineMeetings.Read",
  "https://graph.microsoft.com/OnlineMeetingTranscript.Read.All",
  "https://graph.microsoft.com/Calendars.Read",
  "offline_access",
].join(" ");

interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
  message: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

async function requestDeviceCode(): Promise<DeviceCodeResponse> {
  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/devicecode`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId!, scope: SCOPES }).toString(),
  });
  if (!res.ok) throw new Error(`Device code request failed: ${await res.text()}`);
  return res.json() as Promise<DeviceCodeResponse>;
}

async function pollForToken(deviceCode: string, intervalSec: number): Promise<TokenResponse> {
  while (true) {
    await new Promise((r) => setTimeout(r, intervalSec * 1000));
    const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        client_id: clientId!,
        device_code: deviceCode,
      }).toString(),
    });
    const data = (await res.json()) as TokenResponse;
    if (data.access_token) return data;
    if (data.error === "authorization_pending") continue;
    if (data.error === "slow_down") { intervalSec += 5; continue; }
    throw new Error(`Auth error: ${data.error} — ${data.error_description}`);
  }
}

async function main() {
  console.log("Requesting device code from Azure AD…\n");
  const deviceCode = await requestDeviceCode();

  console.log("═".repeat(60));
  console.log(deviceCode.message);
  console.log("═".repeat(60));
  console.log("\nWaiting for you to complete sign-in…\n");

  const token = await pollForToken(deviceCode.device_code, deviceCode.interval);

  console.log("\n✓ Authentication successful!\n");
  console.log("Add this line to your virtualAssistant/.env on the server:\n");
  console.log(`MS_REFRESH_TOKEN=${token.refresh_token}\n`);
  console.log("Then re-run the deploy pipeline or add it manually:\n");
  console.log(`  ssh tsadmin@va.tradesocio.com`);
  console.log(`  echo 'MS_REFRESH_TOKEN=${token.refresh_token}' >> ~/tradesocio/virtualAssistant/.env\n`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
