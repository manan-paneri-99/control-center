import { execFileSync } from "node:child_process";
import { OAuth2Client } from "google-auth-library";

const KEYCHAIN_ACCOUNT = "jarvis";
const KEYCHAIN_SERVICE = "jarvis-google-refresh-token";

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/pubsub",
];

export interface GoogleClientConfig {
  clientId: string;
  clientSecret: string;
}

export function readRefreshToken(): string {
  try {
    return execFileSync(
      "security",
      ["find-generic-password", "-a", KEYCHAIN_ACCOUNT, "-s", KEYCHAIN_SERVICE, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    throw new Error("No Google refresh token in Keychain. Run `pnpm google:auth` first.");
  }
}

export function saveRefreshToken(token: string): void {
  execFileSync("security", [
    "add-generic-password",
    "-U",
    "-a",
    KEYCHAIN_ACCOUNT,
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
    token,
  ]);
}

export function createGoogleClient(config: GoogleClientConfig, refreshToken: string): OAuth2Client {
  const client = new OAuth2Client({ clientId: config.clientId, clientSecret: config.clientSecret });
  client.setCredentials({ refresh_token: refreshToken });
  return client;
}
