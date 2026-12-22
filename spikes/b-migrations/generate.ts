/** `deltadb generate` on the Drizzle output: capture SQL per migration + a TS module the Worker and web client import. */
import { emit, generate } from "../../src/core/generate.ts";
const drizzleDir = new URL("./drizzle", import.meta.url).pathname;
const migrations = generate({ drizzleDir });
emit(migrations, { drizzleDir, tsOut: new URL("../hub-worker/migrations.gen.ts", import.meta.url).pathname });
for (const m of migrations) console.log(`migration ${m.idx} ${m.tag}: ${m.statements.length} statements, ${m.capture.length} capture statements, compat=${m.compat}`);
