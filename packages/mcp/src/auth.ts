import { readSecret, saveSecret } from "@jarvis/core";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";

export const MCP_REDIRECT_URL = "http://127.0.0.1:53682/callback";

interface Stored {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
}

export function keychainAuthProvider(
  connectorId: string,
  onAuthorize: (url: URL) => void | Promise<void>,
): OAuthClientProvider {
  const service = `jarvis-mcp-${connectorId}`;
  const load = (): Stored => JSON.parse(readSecret(service) ?? "{}");
  const save = (patch: Stored) => saveSecret(service, JSON.stringify({ ...load(), ...patch }));

  return {
    get redirectUrl() {
      return MCP_REDIRECT_URL;
    },
    get clientMetadata() {
      return {
        client_name: "Jarvis",
        redirect_uris: [MCP_REDIRECT_URL],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    },
    clientInformation: () => load().client,
    saveClientInformation: (client) => save({ client }),
    tokens: () => load().tokens,
    saveTokens: (tokens) => save({ tokens }),
    saveCodeVerifier: (verifier) => save({ verifier }),
    codeVerifier: () => {
      const { verifier } = load();
      if (!verifier) throw new Error(`No PKCE verifier stored for ${connectorId}`);
      return verifier;
    },
    redirectToAuthorization: onAuthorize,
  };
}
