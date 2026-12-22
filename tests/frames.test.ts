/** Frame-level conformance: the committed JSON transcripts replay against this implementation, and are not stale. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { openNodeDb } from "../src/core/node.ts";
import { buildAll, hubConfig } from "../conformance/frames/build.ts";
import { windowHubConfig } from "../conformance/frames/windows.ts";
import { runClientVector, runHubVector, type ClientFile, type HubFile } from "../conformance/frames/runner.ts";

const dir = new URL("../conformance/frames/", import.meta.url).pathname;
const read = <T>(f: string) => JSON.parse(readFileSync(dir + f, "utf8")) as T;
const client = read<ClientFile>("client.json"), hub = read<HubFile>("hub.json"), mig = read<{ migrations: any[] }>("todo.migrations.json");
const wClient = read<ClientFile>("window-client.json"), wHub = read<HubFile>("window-hub.json"), mailMig = read<{ migrations: any[] }>("mail.migrations.json");

for (const v of client.vectors) {
  test(`client vector: ${v.name}`, () => {
    // the vector is self-contained: the migrations come from the JSON file, not from this repository's TypeScript
    const r = runClientVector(v, mig.migrations, () => openNodeDb(), () => "id");
    assert.ok(r.ok, r.detail);
  });
}
for (const v of hub.vectors) {
  test(`hub vector: ${v.name}`, () => {
    const r = runHubVector(v, hub, (limits) => hubConfig(limits));
    assert.ok(r.ok, r.detail);
  });
}
for (const v of wClient.vectors) {
  test(`window client vector: ${v.name}`, () => {
    const r = runClientVector(v, mailMig.migrations, () => openNodeDb(), () => "id");
    assert.ok(r.ok, r.detail);
  });
}
for (const v of wHub.vectors) {
  test(`window hub vector: ${v.name}`, () => {
    const r = runHubVector(v, wHub, (limits) => windowHubConfig(limits));
    assert.ok(r.ok, r.detail);
  });
}
test("the committed vectors are what the implementation records today (run conformance/frames/build.ts after a protocol change)", () => {
  const now = buildAll();
  assert.deepEqual(JSON.parse(JSON.stringify(now.client)), client);
  assert.deepEqual(JSON.parse(JSON.stringify(now.hub)), hub);
  assert.deepEqual(JSON.parse(JSON.stringify(now.migrations)), mig);
  assert.deepEqual(JSON.parse(JSON.stringify(now.windowClient)), wClient);
  assert.deepEqual(JSON.parse(JSON.stringify(now.windowHub)), wHub);
  assert.deepEqual(JSON.parse(JSON.stringify(now.mailMigrations)), mailMig);
});
