import SwiftUI
import WebKit
import ThreeDAICore

struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var email = ""
    @State private var pastedToken = ""
    @State private var magicStatus = ""
    @State private var showLogin = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Server") {
                    TextField("Base URL", text: $model.baseURLString)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Text("Default is https://object-viewer.com")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Section("Sign in") {
                    TextField("Email", text: $email)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.emailAddress)
                    Button("Send magic link") {
                        Task { await sendMagicLink() }
                    }
                    Button("Open sign-in browser") { showLogin = true }
                    if !magicStatus.isEmpty {
                        Text(magicStatus).font(.caption)
                    }
                    SecureField("Session token / sid cookie", text: $pastedToken)
                    Button("Save token") {
                        model.saveToken(pastedToken.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                    if !model.token.isEmpty {
                        Text("Signed in (token stored in Keychain)")
                            .font(.caption)
                        Button("Sign out", role: .destructive) {
                            model.saveToken("")
                            pastedToken = ""
                        }
                    }
                }

                Section("Capture defaults") {
                    Toggle("Lock exposure and white balance", isOn: $model.lockExposureByDefault)
                    Picker("Default kind", selection: $model.sceneKind) {
                        Text("Object").tag(SceneKind.object)
                        Text("Vehicle").tag(SceneKind.vehicle)
                    }
                }
            }
            .navigationTitle("Settings")
            .onAppear { pastedToken = model.token }
            .sheet(isPresented: $showLogin) {
                MagicLinkWebView(baseURL: model.baseURL) { cookie in
                    model.saveToken(cookie)
                    pastedToken = cookie
                    showLogin = false
                }
            }
        }
    }

    private func sendMagicLink() async {
        do {
            try await model.apiClient().requestMagicLink(email: email)
            magicStatus = "Check your email, then open the link in the sign-in browser."
        } catch {
            magicStatus = error.localizedDescription
        }
    }
}

struct MagicLinkWebView: UIViewControllerRepresentable {
    var baseURL: URL
    var onCookie: (String) -> Void

    func makeUIViewController(context: Context) -> MagicLinkController {
        let controller = MagicLinkController()
        controller.baseURL = baseURL
        controller.onCookie = onCookie
        return controller
    }

    func updateUIViewController(_ uiViewController: MagicLinkController, context: Context) {}
}

final class MagicLinkController: UIViewController, WKNavigationDelegate {
    var baseURL: URL = URL(string: "https://object-viewer.com")!
    var onCookie: ((String) -> Void)?
    private var webView: WKWebView!

    override func viewDidLoad() {
        super.viewDidLoad()
        webView = WKWebView(frame: view.bounds)
        webView.navigationDelegate = self
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(webView)
        webView.load(URLRequest(url: baseURL.appendingPathComponent("login")))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self else { return }
            if let sid = cookies.first(where: { $0.name == "sid" })?.value, !sid.isEmpty {
                DispatchQueue.main.async { self.onCookie?(sid) }
            }
        }
    }
}
