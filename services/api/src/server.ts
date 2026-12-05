import { serve } from "@hono/node-server";
import { loadConfig } from "./app";
import { openApp } from "./boot";

const port = Number(process.env.API_PORT ?? 8787);
// By default the API only answers this machine. Set API_HOST=0.0.0.0 to reach it from other
// devices (a phone on the same Wi-Fi) or from inside a container. Every route except the few
// public ones needs a sign-in, an API key or the worker's token (see "Who is asking" in app.ts).
const hostname = process.env.API_HOST ?? "127.0.0.1";

const { app, storage, close } = await openApp(loadConfig()).catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
const server = serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`MetaAvatar API listening on http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${port} (data in ${storage})`);
});
// Let queued database writes finish before the process goes away.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    void close().finally(() => process.exit(0));
  });
}
