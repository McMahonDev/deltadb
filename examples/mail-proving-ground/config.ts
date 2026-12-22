import type { HubConfig } from "../../src/server/core.ts";
import { migrations } from "./generated/mail.ts";
import { mailRules } from "./rules.ts";

/** Hub configuration of the mail scope (runtime-neutral: the Durable Object class in hub.ts only wraps it). */
export const mailConfig = (extra: Partial<HubConfig> = {}): HubConfig => ({ migrations, rules: mailRules, ...extra });
export const ownerOf = (userId: string) => ({ userId, role: "owner" });
