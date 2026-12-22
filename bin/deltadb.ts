#!/usr/bin/env -S node --experimental-transform-types --no-warnings
import { main } from "../src/cli.ts";
process.exit(await main(process.argv.slice(2)));
