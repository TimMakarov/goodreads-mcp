#!/usr/bin/env node
/** stdio MCP server by default; `--http` serves the REST API and HTTP MCP at /mcp instead. */
// node:sqlite (used to see when the login browser has signed in) prints an experimental warning.
const emit = process.emitWarning;
process.emitWarning = ((w: any, ...rest: any[]) => {
  if (!String(w?.message ?? w).includes("SQLite")) (emit as any).call(process, w, ...rest);
}) as typeof process.emitWarning;

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./mcp";

if (process.argv.includes("--http")) {
  const { serve } = await import("@hono/node-server");
  const { app } = await import("./api");
  const port = Number(process.env.PORT ?? 7310);
  // Without a token, only listen on localhost: anyone who can reach this server acts as your Goodreads account.
  const hostname = process.env.HOST ?? (process.env.GOODREADS_API_TOKEN ? "0.0.0.0" : "127.0.0.1");
  serve({ fetch: app.fetch, port, hostname });
  console.log(`goodreads-mcp on http://${hostname}:${port}  (MCP: /mcp)`);
} else {
  await createMcpServer().connect(new StdioServerTransport());
}
