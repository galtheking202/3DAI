import ARKit
import SceneKit
import SwiftUI
import ThreeDAICore

struct CaptureView: View {
    @EnvironmentObject private var model: AppModel
    @StateObject private var controller = CaptureController()
    @State private var showReview = false
    @State private var mode: CaptureMode = .orbit
    @State private var lockExposure = true

    var body: some View {
        ZStack {
            ARPreview(session: controller.session.session)
                .ignoresSafeArea()
                .onTapGesture { controller.session.anchorCentre() }

            FramingOverlay(box: controller.live.framing?.box)

            VStack {
                HStack {
                    Picker("Mode", selection: $mode) {
                        Text("Orbit").tag(CaptureMode.orbit)
                        Text("Sharpen").tag(CaptureMode.sharpen)
                    }
                    .pickerStyle(.segmented)
                    .frame(maxWidth: 220)
                    Spacer()
                    Button {
                        lockExposure.toggle()
                        controller.session.setExposureLocked(lockExposure)
                    } label: {
                        Image(systemName: lockExposure ? "lock.fill" : "lock.open")
                            .padding(10)
                            .background(.ultraThinMaterial, in: Circle())
                    }
                }
                .padding()

                WarningPills(warnings: controller.live.warnings)
                if mode == .sharpen, model.lastSceneId == nil {
                    Text("Generate a scene first, then sharpen a part.")
                        .font(.caption)
                        .padding(8)
                        .background(.ultraThinMaterial, in: Capsule())
                }
                if let sharpen = controller.live.sharpen {
                    Text(sharpenHint(sharpen))
                        .font(.caption)
                        .padding(8)
                        .background(.ultraThinMaterial, in: Capsule())
                }

                Spacer()

                HStack(alignment: .bottom) {
                    CoverageHUD(coverage: controller.live.coverage)
                    Spacer()
                    VStack(alignment: .trailing, spacing: 8) {
                        Text(controller.live.tracking == .arkitLidar ? "LiDAR" : "VIO")
                            .font(.caption.weight(.semibold))
                            .padding(6)
                            .background(.ultraThinMaterial, in: Capsule())
                        Text(String(format: "%.0f°/s  blur %.0f", controller.live.angularVelocity, controller.live.blurScore))
                            .font(.caption2)
                            .padding(6)
                            .background(.ultraThinMaterial, in: Capsule())
                    }
                }
                .padding(.horizontal)

                Button(controller.live.isRecording ? "Finish" : "Record") {
                    if controller.live.isRecording {
                        Task {
                            await controller.finish()
                            showReview = true
                        }
                    } else {
                        controller.start(
                            mode: mode,
                            kind: model.sceneKind,
                            parentSceneId: mode == .sharpen ? model.lastSceneId : nil,
                            originalDistance: model.lastCapture?.originalDistanceM,
                            lockExposure: lockExposure
                        )
                    }
                }
                .buttonStyle(.borderedProminent)
                .padding(.bottom, 24)
            }
        }
        .onAppear {
            lockExposure = model.lockExposureByDefault
            controller.startPreview()
        }
        .onDisappear { controller.session.pause() }
        .sheet(isPresented: $showReview) {
            FinishReviewSheet(capture: controller.finished) {
                if let finished = controller.finished {
                    model.lastCapture = finished
                }
                showReview = false
            }
        }
    }

    private func sharpenHint(_ state: SharpenState) -> String {
        switch state.phase {
        case .matchMedium:
            return "Start at medium distance, matching the original orbit and lighting."
        case .moveCloser:
            return "Now move closer to the part you want to sharpen."
        case .collectCloseups:
            return "Hold steady: \(state.sharpFrameCount)/10 sharp frames."
        case .ready:
            return "Sharpen capture is ready to finish."
        }
    }
}

@MainActor
final class CaptureController: ObservableObject {
    let session = ARKitCaptureSession()
    @Published var live = LiveCaptureState(coverage: CoverageTracker().snapshot(), tracking: .arkitVio)
    @Published var finished: FinishedCapture?

    init() {
        session.onUpdate = { [weak self] state in
            self?.live = state
        }
    }

    func startPreview() {
        session.startPreview()
    }

    func start(mode: CaptureMode, kind: SceneKind, parentSceneId: String?, originalDistance: Double?, lockExposure: Bool) {
        do {
            try session.startRecording(
                mode: mode,
                sceneKind: kind,
                parentSceneId: parentSceneId,
                originalDistanceM: originalDistance,
                lockExposure: lockExposure
            )
        } catch {
            print("record failed: \(error)")
        }
    }

    func finish() async {
        do {
            finished = try await session.stopRecording()
        } catch {
            print("finish failed: \(error)")
        }
    }
}

struct ARPreview: UIViewRepresentable {
    let session: ARSession

    func makeUIView(context: Context) -> ARSCNView {
        let view = ARSCNView(frame: .zero)
        view.session = session
        view.automaticallyUpdatesLighting = true
        view.scene = SCNScene()
        return view
    }

    func updateUIView(_ uiView: ARSCNView, context: Context) {
        uiView.session = session
    }
}

struct FinishReviewSheet: View {
    var capture: FinishedCapture?
    var onContinue: () -> Void

    var body: some View {
        NavigationStack {
            List {
                if let capture {
                    Section("Coverage") {
                        Text(capture.coverage.ready ? "Coverage meets finish thresholds." : "Some angles are still missing.")
                        ForEach(capture.coverage.missingArcs, id: \.self) { arc in
                            Text(arc)
                        }
                    }
                    Section("Files") {
                        Text(capture.videoURL.lastPathComponent)
                        Text(capture.bundleURL.lastPathComponent)
                    }
                } else {
                    Text("No capture yet.")
                }
            }
            .navigationTitle("Review capture")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Continue to upload", action: onContinue)
                }
            }
        }
    }
}
