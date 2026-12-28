import Foundation
import ThreeDAICore
import Combine

@MainActor
final class AppModel: ObservableObject {
    @Published var baseURLString: String {
        didSet { UserDefaults.standard.set(baseURLString, forKey: "baseURL") }
    }
    @Published var token: String
    @Published var lockExposureByDefault: Bool {
        didSet { UserDefaults.standard.set(lockExposureByDefault, forKey: "lockExposure") }
    }
    @Published var sceneKind: SceneKind = .object
    @Published var lastCapture: FinishedCapture?
    @Published var lastSceneId: String?
    @Published var lastShareURL: URL?
    @Published var statusMessage: String = ""

    let keychain = KeychainTokenStore()

    init() {
        baseURLString = UserDefaults.standard.string(forKey: "baseURL") ?? "https://object-viewer.com"
        lockExposureByDefault = UserDefaults.standard.object(forKey: "lockExposure") as? Bool ?? true
        token = KeychainTokenStore().read() ?? ""
    }

    var baseURL: URL {
        URL(string: baseURLString) ?? URL(string: "https://object-viewer.com")!
    }

    func apiClient() -> ThreeDAIAPIClient {
        ThreeDAIAPIClient(baseURL: baseURL, token: token.isEmpty ? nil : token)
    }

    func saveToken(_ value: String) {
        token = value
        if value.isEmpty {
            keychain.delete()
        } else {
            keychain.save(value)
        }
    }
}

struct FinishedCapture: Identifiable {
    var id: String { captureId }
    var captureId: String
    var mode: CaptureMode
    var sceneKind: SceneKind
    var parentSceneId: String?
    var videoURL: URL
    var bundleURL: URL
    var coverage: CoverageSnapshot
    var originalDistanceM: Double?
}
