import { defineSchema } from "../../../src/schema/index.ts";
import { team, member } from "./versions/v3.ts";
export { team, member };
export const schema = defineSchema({ team, member });
