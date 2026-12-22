import { defineConfig } from "drizzle-kit";
export default defineConfig({ dialect: "sqlite", schema: "./sport-schema.ts", out: "./drizzle/sport" });
