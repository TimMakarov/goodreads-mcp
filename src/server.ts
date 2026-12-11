#!/usr/bin/env bun
import { app } from "./api";

const port = Number(process.env.PORT ?? 7310);
// Without a token, only listen on localhost: anyone who can reach this server acts as your Goodreads account.
const hostname = process.env.HOST ?? (process.env.GOODREADS_API_TOKEN ? "0.0.0.0" : "127.0.0.1");
Bun.serve({ port, hostname, fetch: app.fetch, idleTimeout: 255 });
console.log(`goodreads-api on http://${hostname}:${port}  (MCP: /mcp)`);
