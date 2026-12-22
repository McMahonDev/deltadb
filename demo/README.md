# deltadb demo

A shared board of cards on two simulated devices, running the real library: Drizzle schema, Durable Object hub, SQLite WASM on OPFS in the browser, live sync, offline queue, conflict log. Local only: nothing here is deployed.

Each pane is one device with its own database, socket and client id. Device A is alice, device B is bob, the host view is an admin who reads every device's conflict log.

```
cd demo
./gen.sh                                                            # only after changing schema.ts
node --experimental-transform-types --no-warnings build.ts          # bundles into dist/
npx wrangler dev --config wrangler.jsonc --port 8792 --ip 127.0.0.1 --persist-to .wrangler/state
```

Open `http://127.0.0.1:8792/` (OPFS needs a secure context: localhost or https). Things to try:

- add a card on A, watch it appear on B
- Go offline on A, edit a card on both devices, Go online on A: A's edit is rejected as `stale_base` and rolled back
- add the same title on both while A is offline: the later arrival is rejected as `unique`
- delete a card the other user created: refused by the board's policy
- open the Host view: it lists the rejections of every device
- open a second tab with the same device: it shares the one database

`check.ts` drives all of this in Chromium or WebKit (`BASE=http://127.0.0.1:8792 BROWSER=webkit node --experimental-transform-types --no-warnings check.ts`).

Files: `schema.ts` (the data model), `rules.ts` (server rules), `hub.ts` (the Worker and Durable Object), `owner.ts` (the browser's database worker, plus the offline switch used by the page), `page.ts` (one device's page).

`?net=hang` (for example `/?net=hang`) makes the offline switch leave the stand-in socket hanging instead of failing at once, which is how a bad mobile network behaves. The client recovers by itself from its connect timeout (10 s) or from the browser's `online` event (DESIGN 25).
