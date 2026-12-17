// Drives the web app in a WKWebView (the macOS system WebKit, the engine Safari uses) through one photo: pick, screen, encode,
// send to two circles. Started by system-webkit.mjs, which serves the app and a mocked backend on localhost.
// Exit code: 0 the photo was sent, 1 it was not (the reason is printed).
import AppKit
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let origin = CommandLine.arguments[1]
let initScript = try! String(contentsOfFile: CommandLine.arguments[2], encoding: .utf8)

let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.addUserScript(WKUserScript(source: initScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 393, height: 852), configuration: config)
let window = NSWindow(contentRect: web.frame, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = web
window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
window.orderFrontRegardless()

@MainActor func js(_ body: String) async -> String {
  do {
    let value = try await web.callAsyncJavaScript(body, arguments: [:], in: nil, contentWorld: .page)
    return value.map { "\($0)" } ?? ""
  } catch { return "" }
}
@MainActor func text() async -> String {
  await js("return document.body ? document.body.innerText.replace(/\\s+/g, ' ') : ''")
}
@MainActor func finish(_ ok: Bool, _ message: String) async -> Never {
  print((ok ? "PASS  " : "FAIL  ") + message)
  if !ok { print("      screen: " + String(await text().prefix(600))) }
  exit(ok ? 0 : 1)
}
@MainActor func waitFor(_ needle: String, seconds: Double) async -> Bool {
  let end = Date().addingTimeInterval(seconds)
  while Date() < end {
    if await text().contains(needle) { return true }
    try? await Task.sleep(nanoseconds: 300_000_000)
  }
  return false
}
@MainActor func tap(_ label: String) async {
  let quoted = String(data: try! JSONEncoder().encode(label), encoding: .utf8)!
  let end = Date().addingTimeInterval(20)
  while Date() < end {
    let hit = await js("""
      const label = \(quoted);
      const all = [...document.querySelectorAll('[role=checkbox], [role=button], button, div')];
      const match = all.filter((e) => e.getAttribute('role') === 'checkbox'
        ? (e.getAttribute('aria-label') || e.innerText || '').includes(label) : e.children.length === 0 && e.textContent === label);
      const el = match[match.length - 1];
      if (!el) return 'no';
      const target = el.closest('[role=checkbox], [role=button], button') || el;
      if (target.getAttribute('aria-disabled') === 'true' || target.disabled) return 'disabled';
      target.click();
      return 'yes';
      """)
    if hit == "yes" { try? await Task.sleep(nanoseconds: 900_000_000); return }
    try? await Task.sleep(nanoseconds: 300_000_000)
  }
  await finish(false, "could not tap \"\(label)\"")
}

Task { @MainActor in
  web.load(URLRequest(url: URL(string: origin + "/")!))
  if !(await waitFor("Add a photo", seconds: 40)) { await finish(false, "the app did not reach Home") }
  await tap("Add a photo")
  await tap("Choose from library")
  let start = Date()
  let end = Date().addingTimeInterval(150)
  while true {
    let screen = await text()
    if screen.contains("couldn't check this photo") { await finish(false, "screening unavailable: \"We couldn't check this photo, so it was not sent.\"") }
    if screen.contains("Choose circles") && !screen.contains("Getting your photo ready") { break }
    if Date() > end { await finish(false, "the photo never became ready") }
    try? await Task.sleep(nanoseconds: 300_000_000)
  }
  print(String(format: "      photo prepared and screened in %.1f s", Date().timeIntervalSince(start)))
  await tap("Choose circles")
  await tap("Weekend crew")
  await tap("Family")
  await tap("Send to 2 circles")
  if !(await waitFor("Done", seconds: 40)) { await finish(false, "the upload did not finish") }
  let uploads = await js("return String((await (await fetch('/__stats')).json()).uploads)")
  await finish(uploads == "4", "photo screened on device and sent to 2 circles (\(uploads) of 4 files uploaded)")
}
DispatchQueue.main.asyncAfter(deadline: .now() + 280) { print("FAIL  timed out"); exit(1) }
app.run()
