import Cocoa
import WebKit

final class PopoverWebViewController: NSViewController, WKNavigationDelegate {
    private let targetURL: URL
    private var webView: WKWebView?
    private var pendingRetry: DispatchWorkItem?
    private var retryCount = 0
    private let maxAutoRetries = 10

    init(url: URL) {
        self.targetURL = url
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) not supported")
    }

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 420, height: 620), configuration: config)
        wv.navigationDelegate = self
        wv.setValue(false, forKey: "drawsBackground")
        self.webView = wv
        self.view = wv
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        reload()
    }

    func reload() {
        pendingRetry?.cancel()
        pendingRetry = nil
        retryCount = 0
        guard isViewLoaded, let webView else { return }
        webView.load(URLRequest(url: targetURL, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let isLocalTarget =
            url.scheme == "http" &&
            url.host == targetURL.host &&
            (url.port ?? 80) == (targetURL.port ?? 80)
        if isLocalTarget || url.absoluteString == "about:blank" {
            decisionHandler(.allow)
            return
        }
        if url.scheme == "http" || url.scheme == "https" {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView.url?.host == targetURL.host {
            pendingRetry?.cancel()
            pendingRetry = nil
            retryCount = 0
        }
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        let nsErr = error as NSError
        if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
            return
        }

        let exhausting = retryCount >= maxAutoRetries
        let msg = exhausting
            ? "Could not reach 127.0.0.1:3480. Check data/logs/menubar-stderr.log or click Retry."
            : "Waiting for the local server at 127.0.0.1:3480…"

        let html = """
        <!doctype html>
        <html>
        <head><meta charset="utf-8"><style>
          body { font-family: -apple-system, sans-serif; margin: 0; padding: 32px 24px; color: #171715; background: #f6f6f3; }
          @media (prefers-color-scheme: dark) { body { color: #f2f3f5; background: #111214; } }
          h2 { margin: 0 0 8px; font-size: 16px; }
          p { margin: 0 0 16px; font-size: 13px; opacity: 0.78; line-height: 1.5; }
          button { padding: 8px 14px; border-radius: 8px; border: 0; background: #1d5be0; color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; }
        </style></head>
        <body>
          <h2>\(exhausting ? "Server not running" : "Starting Wi-Fi Control…")</h2>
          <p>\(msg)</p>
          <button onclick="location.href='http://127.0.0.1:3480'">Retry</button>
        </body>
        </html>
        """
        webView.loadHTMLString(html, baseURL: nil)

        guard !exhausting else { return }
        retryCount += 1
        pendingRetry?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.isViewLoaded, let wv = self.webView else { return }
            wv.load(URLRequest(url: self.targetURL, cachePolicy: .reloadIgnoringLocalCacheData))
        }
        pendingRetry = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: work)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var webVC: PopoverWebViewController!
    private var serverProcess: Process?
    private let serverURL = URL(string: "http://127.0.0.1:3480")!

    func applicationDidFinishLaunching(_ notification: Notification) {
        installEditMenu()
        ensureServerRunning()

        webVC = PopoverWebViewController(url: serverURL)
        popover = NSPopover()
        popover.contentSize = NSSize(width: 420, height: 620)
        popover.behavior = .transient
        popover.animates = true
        popover.contentViewController = webVC

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = statusItem.button {
            if let img = NSImage(systemSymbolName: "wifi", accessibilityDescription: "Wi-Fi Control") {
                img.isTemplate = true
                button.image = img
            } else {
                button.title = "Wi-Fi"
            }
            button.toolTip = "Wi-Fi Control (right-click for menu)"
            button.target = self
            button.action = #selector(handleStatusClick(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
        }
    }

    // Accessory apps have no default menu bar, so wire standard Edit shortcuts for WKWebView inputs.
    private func installEditMenu() {
        let mainMenu = NSMenu()
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)
        NSApp.mainMenu = mainMenu
    }

    private func ensureServerRunning() {
        var req = URLRequest(url: serverURL.appendingPathComponent("api/health"))
        req.timeoutInterval = 0.6
        URLSession.shared.dataTask(with: req) { [weak self] _, response, _ in
            let reachable = (response as? HTTPURLResponse)?.statusCode == 200
            if reachable { return }
            DispatchQueue.main.async {
                self?.spawnLocalServerIfNeeded()
            }
        }.resume()
    }

    private func spawnLocalServerIfNeeded() {
        if let proc = serverProcess, proc.isRunning { return }
        guard
            let info = Bundle.main.infoDictionary,
            let projectDir = info["WifiControlProjectDir"] as? String,
            let nodePath = info["WifiControlNodePath"] as? String
        else { return }

        let envPath = (projectDir as NSString).appendingPathComponent(".env")
        let entryPath = (projectDir as NSString).appendingPathComponent("server/dist/index.js")
        guard FileManager.default.fileExists(atPath: entryPath) else { return }

        let logDir = (projectDir as NSString).appendingPathComponent("data/logs")
        try? FileManager.default.createDirectory(atPath: logDir, withIntermediateDirectories: true)
        let errLogPath = (logDir as NSString).appendingPathComponent("menubar-stderr.log")
        if !FileManager.default.fileExists(atPath: errLogPath) {
            FileManager.default.createFile(atPath: errLogPath, contents: nil)
        }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodePath)
        var args: [String] = []
        if FileManager.default.fileExists(atPath: envPath) {
            args.append("--env-file=\(envPath)")
        }
        args.append("--no-warnings=ExperimentalWarning")
        args.append(entryPath)
        proc.arguments = args
        proc.currentDirectoryURL = URL(fileURLWithPath: projectDir)
        proc.standardOutput = FileHandle.nullDevice
        if let errHandle = FileHandle(forWritingAtPath: errLogPath) {
            errHandle.seekToEndOfFile()
            proc.standardError = errHandle
        } else {
            proc.standardError = FileHandle.nullDevice
        }

        do {
            try proc.run()
            serverProcess = proc
        } catch {
            // User can inspect data/logs/menubar-stderr.log or run the server manually.
        }
    }

    @objc private func handleStatusClick(_ sender: NSStatusBarButton) {
        guard let event = NSApp.currentEvent else {
            togglePopover(sender)
            return
        }
        if event.type == .rightMouseUp || event.modifierFlags.contains(.control) {
            showContextMenu(sender)
        } else {
            togglePopover(sender)
        }
    }

    private func togglePopover(_ sender: NSStatusBarButton) {
        if popover.isShown {
            popover.performClose(sender)
        } else {
            NSApp.activate(ignoringOtherApps: true)
            popover.show(relativeTo: sender.bounds, of: sender, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
        }
    }

    private func showContextMenu(_ sender: NSStatusBarButton) {
        if popover.isShown {
            popover.performClose(sender)
        }
        let menu = NSMenu()
        menu.addItem(withTitle: "Open in Browser", action: #selector(openInBrowser), keyEquivalent: "")
        menu.addItem(withTitle: "Reload", action: #selector(reloadView), keyEquivalent: "r")
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Wi-Fi Control", action: #selector(quitApp), keyEquivalent: "q")
        menu.items.forEach { $0.target = self }
        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    @objc private func openInBrowser() {
        NSWorkspace.shared.open(serverURL)
    }

    @objc private func reloadView() {
        ensureServerRunning()
        webVC.reload()
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
