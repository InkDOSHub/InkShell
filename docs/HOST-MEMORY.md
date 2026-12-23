# Host memory bridge (item XEOS-MEM1)

An app that shows the InkShell page in a web view (for example XeOS on iPad) can tell the terminal how much memory
the device really has left. Safari does not give a web page these numbers, so today the terminal guesses
(a fixed Linux RAM of 256-384 MB) and only finds the real limit when iOS closes the tab.

The bridge is one-way and read-only: the app pushes numbers into the page. The page never calls the app,
asks for no permission and gets no new capability. Only public Apple APIs are needed.

## Contract

About once a second (and right away when the pressure level changes), the app runs in the web view:

```js
window.inkHostMemory && window.inkHostMemory({
  host: "XeOS",            // a short name, shown in the Memory card
  available: 3900000000,   // bytes this app may still allocate before iOS stops it (os_proc_available_memory)
  limit: 4000000000,       // optional: that limit in bytes (available + the app's own footprint)
  app: 65800000,           // optional: the app process footprint in bytes (task_info TASK_VM_INFO phys_footprint)
  web: 381000000,          // optional: the web content processes, in bytes, if the app already measures them
  pressure: "normal"       // "normal" | "warning" | "critical" (DispatchSource memory pressure)
})
```

Every field but `host` may be left out. Anything that is not a number of bytes, or not one of the three
pressure words, is ignored. The page drops the numbers when they are more than 10 s old.

## Swift sketch (public APIs only)

```swift
import os, WebKit

func pushMemory(_ web: WKWebView, pressure: String) {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    let app = kr == KERN_SUCCESS ? Int(info.phys_footprint) : 0
    let avail = Int(os_proc_available_memory())          // iOS 13+
    web.evaluateJavaScript("window.inkHostMemory && window.inkHostMemory({host:'XeOS',available:\(avail),limit:\(avail + app),app:\(app),pressure:'\(pressure)'})")
}

// pressure: a DispatchSource.makeMemoryPressureSource(eventMask: [.normal, .warning, .critical], queue: .main)
// whose handler sets the word and calls pushMemory at once; a 1 s Timer calls pushMemory too.
```

## What the terminal does with it

- XEOS-MEM1 (done): the Memory card in the top bar shows "room left", "in use" and "pressure" from the app.
  `window.INKHOST_MEM` holds the last values.
- XEOS-MEM2 (done, 2026-12-12): XeOS chose standard Web APIs instead of this push bridge (it stays, unused). See below.

## XeOS 2.8.27: deviceMemory + PressureObserver('memory')

XeOS 2.8.27 shares, opt-in per site (the app window's "…" menu ▸ "Share approximate memory info with this app"):

- `navigator.deviceMemory`: the device RAM in GB. Safari never gives it, so in WebKit a value means the app shares it.
- `PressureObserver` with the `"memory"` source (`PressureObserver.knownSources` includes `"memory"`; Chromium has `"cpu"` only),
  which reports `nominal` / `fair` / `serious` / `critical` when the pressure changes. iOS closes tabs on the overall device memory.

What the page does (`app/memory-plan.js`, `app/start-safety.js`, `uk-measure.js` `hostMemory`, `inkwasi.js` `trim`):

- Memory card: "This device (shared by the app): 8 GB of RAM, memory pressure fair."
- The guest gets `/run/inksoc-hostmem` (`device=8 GB pressure=fair`); `inkcheck` prints it under its first line.
- On `serious` / `critical` (at most once per 30 s): inkwasi closes its spare Workers (up to 2, running programs are not
  touched). Two other ideas were tried and dropped, as each left the next WebAssembly programs stuck in the test: clearing the
  compiled modules inkwasi keeps for the next run (8 at most), and `drop_caches` in Linux (which also gives nothing back to the
  device: WebAssembly memory never shrinks).
- On `critical`: one dim terminal line asks to save the work (at most once per minute).
- PRESSURE-OFF / PRESSURE-ON (2026-12-13): the observer was made opt-in after the owner's iPad crashed about 2 s after load in XeOS 2.8.27. The real cause was the SDK's WebAssembly JIT tail calls on the iPad (it sends a Mac user agent; fixed by IPAD-JIT, #556), so the observer is on again. `?pressure=0` turns it off.
- The Linux RAM at start is not changed yet (320 MB in WebKit): that waits for the device numbers the owner sees in XeOS.
- XeOS's "Keep in memory" option (same menu) needs no code: it asks XeOS not to drop the page under pressure; iOS still decides.

Test: `tests/xeos-mem2.mjs` (an init script plays XeOS; `XM_STUB=0` checks that nothing changes without it).
- PRESSURE-OFF2 (2026-12-13, build 339): off by default again, with evidence. On the owner's iPad in XeOS, with "share memory info" on, a window whose page runs the observer runs the Linux kernel about 5x slower (BusyBox loop 20000: 4.73 s; the same with `?pressure=0`: 0.79 s; option off: 1.06 s) and realbench is about 20000 ms instead of 8000, until the window is closed. `?pressure=1` turns it on for tests. `navigator.deviceMemory` is still shown in the Memory card and sent to the guest.
