import Cocoa
import UserNotifications
import WebKit

private struct DashboardPollDevice: Decodable {
    let mac: String
    let name: String
    let ip: String
    let online: Bool
    let known: Bool
    let blocked: Bool
}

private struct DashboardPollResponse: Decodable {
    let routerReachable: Bool
    let online: [DashboardPollDevice]
}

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
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 480, height: 660), configuration: config)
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

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var webVC: PopoverWebViewController!
    private var serverProcess: Process?
    private var pollTimer: Timer?
    private var isPollingDevices = false
    private var pollAuthBackoffUntil: Date = .distantPast
    private var seenUnknownMacs = Set<String>()
    private var seededUnknownDevices = false
    private let serverURL = URL(string: "http://127.0.0.1:3480")!

    func applicationDidFinishLaunching(_ notification: Notification) {
        installEditMenu()
        configureNotifications()
        ensureServerRunning()

        webVC = PopoverWebViewController(url: serverURL)
        popover = NSPopover()
        popover.contentSize = NSSize(width: 480, height: 660)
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

        pollTimer = Timer.scheduledTimer(withTimeInterval: 30.0, repeats: true) { [weak self] _ in
            self?.checkForNewDevices()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { [weak self] in
            self?.checkForNewDevices()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        pollTimer?.invalidate()
        pollTimer = nil
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
        }
    }

    private func configureNotifications() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let button = self.statusItem.button else { return }
            if !self.popover.isShown {
                self.togglePopover(button)
            }
        }
        completionHandler()
    }

    private func readLocalAppPin() -> String? {
        guard
            let info = Bundle.main.infoDictionary,
            let projectDir = info["WifiControlProjectDir"] as? String
        else { return nil }
        let envPath = (projectDir as NSString).appendingPathComponent(".env")
        guard let text = try? String(contentsOfFile: envPath, encoding: .utf8) else { return nil }
        for line in text.split(whereSeparator: \.isNewline) {
            var trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("export ") {
                trimmed = String(trimmed.dropFirst("export ".count)).trimmingCharacters(in: .whitespaces)
            }
            guard trimmed.hasPrefix("APP_PIN=") else { continue }
            var val = String(trimmed.dropFirst("APP_PIN=".count)).trimmingCharacters(in: .whitespaces)
            if (val.hasPrefix("\"") && val.hasSuffix("\"")) || (val.hasPrefix("'") && val.hasSuffix("'")),
               val.count >= 2 {
                val = String(val.dropFirst().dropLast())
            } else if let commentIdx = val.firstIndex(of: "#") {
                val = String(val[..<commentIdx]).trimmingCharacters(in: .whitespaces)
            }
            return val.isEmpty ? nil : val
        }
        return nil
    }

    private func checkForNewDevices() {
        guard !isPollingDevices, Date() >= pollAuthBackoffUntil else { return }
        isPollingDevices = true
        var req = URLRequest(url: serverURL.appendingPathComponent("api/dashboard"))
        req.timeoutInterval = 5.0
        if let pin = readLocalAppPin() {
            req.setValue(pin, forHTTPHeaderField: "X-App-Pin")
        }
        URLSession.shared.dataTask(with: req) { [weak self] data, response, _ in
            guard let self else { return }
            defer {
                DispatchQueue.main.async { self.isPollingDevices = false }
            }
            guard let http = response as? HTTPURLResponse else { return }
            if http.statusCode == 401 || http.statusCode == 429 {
                DispatchQueue.main.async {
                    self.pollAuthBackoffUntil = Date().addingTimeInterval(300)
                }
                return
            }
            guard
                http.statusCode == 200,
                let data,
                let payload = try? JSONDecoder().decode(DashboardPollResponse.self, from: data),
                payload.routerReachable
            else { return }

            let unknowns = payload.online.filter { !$0.known && !$0.blocked }
            DispatchQueue.main.async {
                if !self.seededUnknownDevices {
                    self.seededUnknownDevices = true
                    self.seenUnknownMacs = Set(unknowns.map { $0.mac })
                    return
                }
                for dev in unknowns where !self.seenUnknownMacs.contains(dev.mac) {
                    self.seenUnknownMacs.insert(dev.mac)
                    self.postUnknownDeviceNotification(dev)
                }
            }
        }.resume()
    }

    private func postUnknownDeviceNotification(_ dev: DashboardPollDevice) {
        let content = UNMutableNotificationContent()
        content.title = "New Wi-Fi device joined"
        content.body = "\(dev.name) (\(dev.ip.isEmpty ? dev.mac : dev.ip)) connected to your Wi-Fi."
        content.sound = .default
        let req = UNNotificationRequest(
            identifier: "unknown-\(dev.mac)",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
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
