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
- XEOS-MEM2 (next, once an app sends them): pick the Linux RAM at start from `available`, and on `warning` /
  `critical` drop caches and push memory to the swap disk before iOS closes the page.
