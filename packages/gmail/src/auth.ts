import { readSecret, saveSecret } from "@jarvis/core";
import { OAuth2Client } from "google-auth-library";

const KEYCHAIN_SERVICE = "jarvis-google-refresh-token";

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/pubsub",
];

export interface GoogleClientConfig {
  clientId: string;
  clientSecret: string;
}

export function readRefreshToken(): string {
  const token = readSecret(KEYCHAIN_SERVICE);
  if (!token) throw new Error("No Google refresh token in Keychain. Run `pnpm google:auth` first.");
  return token;
}

export function saveRefreshToken(token: string): void {
  saveSecret(KEYCHAIN_SERVICE, token);
}

export function createGoogleClient(config: GoogleClientConfig, refreshToken: string): OAuth2Client {
  const client = new OAuth2Client({ clientId: config.clientId, clientSecret: config.clientSecret });
  client.setCredentials({ refresh_token: refreshToken });
  return client;
}
