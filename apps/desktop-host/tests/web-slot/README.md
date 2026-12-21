# The hostile website against Cipherline Next

Contract 9.7 asks for a website that tries everything, on every host. Electron's run is `apps/desktop/electron/miniapps/web/hostile-web.electron.test.ts`; this one drives the same website and the same lists against the slot in `src/miniapps/web_win.rs`, in a real WebView2.

It needs a Windows **with a desktop**: WebView2 cannot open a window in a service session. `examples/web_slot_rig.rs` opens a window that stands in for Cipherline with the slot above it, and moves the real mouse, so do not run it on a computer somebody is using.

```
cargo build --no-default-features --example web_slot_rig
npx esbuild tests/web-slot/site-entry.ts --bundle --platform=node --format=esm --outfile=site.mjs
node tests/web-slot/run.mjs <web_slot_rig.exe> site.mjs ../desktop/electron/miniapps/__fixtures__/web-site <output folder> [attack,nav,states,fields,input,present,rest]
```

`WEB_DEBUG=1` prints every event. `WEB_CERTS=<folder with k.pem and c.pem>` when there is no `openssl`. `WEB_TURNS=60` turns a playlist for an hour instead and prints the memory every five minutes. `WEB_SLOW=3` waits three times as long, for a slow machine. The workflow `next-web-slot-test` (started by hand) builds the program and runs it when the machine has a desktop; otherwise it keeps the program as an artifact.
