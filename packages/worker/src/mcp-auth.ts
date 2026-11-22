import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { keychainAuthProvider, MCP_REDIRECT_URL, mcpCaller } from "@jarvis/mcp";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { REGISTRY } from "./connectors";

const id = process.argv[2];
const row = REGISTRY.find((r) => r.id === id);
if (row?.kind !== "mcp") {
  const ids = REGISTRY.filter((r) => r.kind === "mcp").map((r) => r.id);
  throw new Error(`Usage: pnpm mcp:auth <${ids.join("|")}>`);
}

const redirect = new URL(MCP_REDIRECT_URL);
const server = createServer();
const code = new Promise<string>((resolve) => {
  server.on("request", (req, res) => {
    const url = new URL(req.url ?? "/", redirect);
    const value = url.searchParams.get("code");
    if (url.pathname !== redirect.pathname || !value) {
      res.writeHead(400).end("Missing code.");
      return;
    }
    res.end(`Jarvis is connected to ${row.id}. You can close this tab.`);
    resolve(value);
  });
});
await new Promise<void>((resolve) =>
  server.listen(Number(redirect.port), redirect.hostname, resolve),
);

const auth = keychainAuthProvider(row.id, (url) => {
  execFile("open", [url.toString()]);
  console.log(`Opening sign-in for ${row.id}. If the browser did not open, visit:\n${url}`);
});
const transport = new StreamableHTTPClientTransport(new URL(row.url), { authProvider: auth });
const client = new Client({ name: "jarvis", version: "0.0.0" });
try {
  await client.connect(transport);
  await client.close();
  console.log(`${row.id} is already authorized.`);
} catch (err) {
  if (!(err instanceof UnauthorizedError)) throw err;
  await transport.finishAuth(await code);
  console.log(`Saved ${row.id} credentials to Keychain.`);
}
server.close();

const result = (await mcpCaller(row.url, auth)(row.poll.tool, {
  ...row.poll.args,
  limit: 1,
})) as Record<string, unknown[]>;
console.log(`Check: ${row.poll.tool} returned ${result[row.poll.items]?.length ?? 0} item(s).`);
