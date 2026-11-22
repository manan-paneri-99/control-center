import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export type CallTool = (name: string, args: Record<string, unknown>) => Promise<unknown>;

export function mcpCaller(url: string, authProvider: OAuthClientProvider): CallTool {
  return async (name, args) => {
    const client = new Client({ name: "jarvis", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { authProvider }));
    try {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError)
        throw new Error(`MCP tool ${name} failed: ${JSON.stringify(result.content)}`);
      if (result.structuredContent) return result.structuredContent;
      const text = (result.content as { type: string; text?: string }[]).find(
        (c) => c.type === "text",
      );
      return JSON.parse(text?.text ?? "null");
    } finally {
      await client.close();
    }
  };
}
