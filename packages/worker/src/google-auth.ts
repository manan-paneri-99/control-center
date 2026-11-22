import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { loadConfig } from "@jarvis/core";
import { GOOGLE_SCOPES, saveRefreshToken } from "@jarvis/gmail";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";

const config = loadConfig(process.env);
const server = createServer();
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address() as { port: number };
const redirectUri = `http://127.0.0.1:${port}`;

const client = new OAuth2Client({
  clientId: config.google.clientId,
  clientSecret: config.google.clientSecret,
  redirectUri,
});
const state = randomBytes(16).toString("hex");
const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
const url = client.generateAuthUrl({
  access_type: "offline",
  prompt: "consent",
  scope: GOOGLE_SCOPES,
  state,
  code_challenge: codeChallenge,
  code_challenge_method: CodeChallengeMethod.S256,
});

server.on("request", async (req, res) => {
  const params = new URL(req.url ?? "/", redirectUri).searchParams;
  const code = params.get("code");
  if (!code || params.get("state") !== state) {
    res.writeHead(400).end("Missing code or state mismatch.");
    return;
  }
  const { tokens } = await client.getToken({ code, codeVerifier });
  if (!tokens.refresh_token) {
    res.writeHead(500).end("Google returned no refresh token.");
    throw new Error("Google returned no refresh token");
  }
  saveRefreshToken(tokens.refresh_token);
  res.end("Jarvis is connected to Google. You can close this tab.");
  console.log("Saved Google refresh token to Keychain.");
  server.close();
});

execFile("open", [url]);
console.log(`Opening Google sign-in. If the browser did not open, visit:\n${url}`);
