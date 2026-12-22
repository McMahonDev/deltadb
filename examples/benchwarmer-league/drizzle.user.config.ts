import { defineConfig } from "drizzle-kit";
export default defineConfig({ dialect: "sqlite", schema: "./user-schema.ts", out: "./drizzle/user" });
