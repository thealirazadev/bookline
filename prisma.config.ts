import { defineConfig } from "prisma/config";

// Prisma 7 no longer reads .env on its own. loadEnvFile never overrides a
// variable already set, so CI and production values win over the file.
try {
  process.loadEnvFile(".env");
} catch {
  // No .env; rely on the ambient environment.
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: { url: process.env.DATABASE_URL },
  migrations: { seed: "tsx prisma/seed.ts" },
});
