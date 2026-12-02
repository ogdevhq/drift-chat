import { createDriftServer } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);
const server = createDriftServer({ staticDir: process.env.STATIC_DIR ?? "dist" });
await server.listen(port);
console.log(`drift live server on :${port}`);
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => void server.close().then(() => process.exit(0)));
