import Cocoa
import WebKit

class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var serverProcess: Process?
    let serverURL = URL(string: "http://127.0.0.1:8765")!
    var weStartedServer = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenuBar()
        setupWindow()
        startBackendIfNeededAndLoad()
    }

    func applicationWillTerminate(_ notification: Notification) {
        if weStartedServer, let proc = serverProcess, proc.isRunning {
            proc.terminate()
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    private func setupMenuBar() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Reload Studio", action: #selector(reloadPage), keyEquivalent: "r")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Quit ReelForge Studio", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    @objc private func reloadPage() {
        webView?.reload()
    }

    private func setupWindow() {
        let screenRect = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let w = min(1480, screenRect.width * 0.92)
        let h = min(940, screenRect.height * 0.92)
        let frame = NSRect(x: screenRect.midX - w / 2, y: screenRect.midY - h / 2, width: w, height: h)

        window = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "ReelForge Studio"
        window.appearance = NSAppearance(named: .darkAqua)
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(calibratedRed: 0.03, green: 0.035, blue: 0.055, alpha: 1.0)
        window.delegate = self

        let visualView = NSVisualEffectView(frame: window.contentView!.bounds)
        visualView.autoresizingMask = [.width, .height]
        visualView.blendingMode = .behindWindow
        visualView.material = .underWindowBackground
        visualView.state = .active

        let config = WKWebViewConfiguration()
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        webView = WKWebView(frame: visualView.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")
        webView.uiDelegate = self
        webView.navigationDelegate = self

        visualView.addSubview(webView)
        window.contentView = visualView
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func resolveProjectRoot() -> String? {
        if let root = Bundle.main.infoDictionary?["ProjectRoot"] as? String,
           FileManager.default.fileExists(atPath: root + "/server/app.py") {
            return root
        }
        let sibling = (Bundle.main.bundlePath as NSString).deletingLastPathComponent
        if FileManager.default.fileExists(atPath: sibling + "/server/app.py") {
            return sibling
        }
        return nil
    }

    private func isServerHealthy() -> Bool {
        guard let url = URL(string: "http://127.0.0.1:8765/api/health") else { return false }
        var req = URLRequest(url: url)
        req.timeoutInterval = 0.6
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 { ok = true }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 0.8)
        return ok
    }

    private func startBackendIfNeededAndLoad() {
        webView.loadHTMLString(
            """
            <html><body style="background:#08090e;color:#e5e7eb;font-family:-apple-system;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
            <div style="text-align:center"><h2>Starting ReelForge Studio...</h2><p style="color:#9ca3af">Warming up local video effects engine</p></div>
            </body></html>
            """,
            baseURL: nil
        )

        DispatchQueue.global(qos: .userInitiated).async {
            if !self.isServerHealthy() {
                guard let root = self.resolveProjectRoot() else {
                    DispatchQueue.main.async {
                        self.webView.loadHTMLString("<h2 style='color:#f87171;font-family:-apple-system;padding:30px'>Could not locate ReelForge Studio project root.</h2>", baseURL: nil)
                    }
                    return
                }
                let py = root + "/.venv/bin/python"
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: py)
                proc.arguments = ["-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", "8765"]
                proc.currentDirectoryURL = URL(fileURLWithPath: root)
                var env = ProcessInfo.processInfo.environment
                let currentPath = env["PATH"] ?? "/usr/bin:/bin"
                env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + currentPath
                proc.environment = env
                try? proc.run()
                self.serverProcess = proc
                self.weStartedServer = true

                for _ in 0..<40 {
                    if self.isServerHealthy() { break }
                    Thread.sleep(forTimeInterval: 0.25)
                }
            }

            DispatchQueue.main.async {
                self.webView.load(URLRequest(url: self.serverURL))
            }
        }
    }

    // Support <input type="file"> inside WKWebView
    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    // Support downloading exported MP4s directly to ~/Downloads
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let downloadsDir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first!
        var dest = downloadsDir.appendingPathComponent(suggestedFilename)
        if FileManager.default.fileExists(atPath: dest.path) {
            let ext = dest.pathExtension
            let base = dest.deletingPathExtension().lastPathComponent
            var idx = 1
            repeat {
                let candidate = ext.isEmpty ? "\(base) (\(idx))" : "\(base) (\(idx)).\(ext)"
                dest = downloadsDir.appendingPathComponent(candidate)
                idx += 1
            } while FileManager.default.fileExists(atPath: dest.path)
        }
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        let alert = NSAlert()
        alert.messageText = "Export Downloaded"
        alert.informativeText = "Saved to your Downloads folder."
        alert.runModal()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
