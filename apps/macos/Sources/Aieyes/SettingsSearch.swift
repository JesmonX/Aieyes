import SwiftUI
import Combine

/// A fresh identity makes repeated searches for the same control scroll and highlight again.
struct SettingsSearchRequest: Equatable {
    let id = UUID()
    let page: String
    let title: String
    init?(_ entry: SettingsIndex.Entry) {
        guard entry.category == "general", let page = entry.page else { return nil }
        self.page = page
        self.title = entry.title
    }
    static func anchor(_ title: String) -> String { "setting:" + title }
}

private struct SettingsSearchRequestKey: EnvironmentKey {
    static let defaultValue: SettingsSearchRequest? = nil
}
private struct SettingsSearchCompletionKey: EnvironmentKey {
    static let defaultValue: () -> Void = {}
}
extension EnvironmentValues {
    var settingsSearchRequest: SettingsSearchRequest? {
        get { self[SettingsSearchRequestKey.self] }
        set { self[SettingsSearchRequestKey.self] = newValue }
    }
    var settingsSearchCompleted: () -> Void {
        get { self[SettingsSearchCompletionKey.self] }
        set { self[SettingsSearchCompletionKey.self] = newValue }
    }
}

/// Observe only search requests targeting this page, so unrelated model updates
/// never invalidate retained settings subtrees (onscreen or detached).
@MainActor private final class SettingsSearchRequestObserver: ObservableObject {
    @Published private(set) var request: SettingsSearchRequest?
    private var subscription: AnyCancellable?
    init(model: AppModel, page: String) {
        request = model.settingsSearchRequest?.page == page ? model.settingsSearchRequest : nil
        subscription = model.$settingsSearchRequest
            .map { $0?.page == page ? $0 : nil }
            .removeDuplicates()
            .sink { [weak self] next in
                guard let self, self.request != next else { return }
                self.request = next
            }
    }
}

private struct SettingsSearchScope: ViewModifier {
    let model: AppModel
    let page: String
    let reader: ScrollViewProxy
    let focus: (String) -> Void
    @StateObject private var observer: SettingsSearchRequestObserver
    @Environment(\.surfaceActive) private var active
    @MainActor init(model: AppModel, page: String, reader: ScrollViewProxy, focus: @escaping (String) -> Void) {
        self.model = model
        self.page = page
        self.reader = reader
        self.focus = focus
        _observer = StateObject(wrappedValue: SettingsSearchRequestObserver(model: model, page: page))
    }
    private var request: SettingsSearchRequest? {
        active ? observer.request : nil
    }
    func body(content: Content) -> some View {
        content.environment(\.settingsSearchRequest, request)
            .environment(\.settingsSearchCompleted, {
                if model.settingsSearchRequest == request { model.settingsSearchRequest = nil }
            })
            .task(id: request?.id) {
                guard let request else { return }
                // Retained pages restore their scroll position on attachment. Search follows
                // that layout pass, and only the selected page may move the keyboard focus.
                do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
                reader.scrollTo(SettingsSearchRequest.anchor(request.title), anchor: .center)
                focus(request.title)
            }
    }
}

private struct SettingsSearchTarget: ViewModifier {
    let title: String
    let focusesControl: Bool
    @Environment(\.settingsSearchRequest) private var request
    @Environment(\.settingsSearchCompleted) private var completed
    @FocusState private var focused: Bool
    @State private var highlighted = false
    private var match: SettingsSearchRequest? { request?.title == title ? request : nil }
    func body(content: Content) -> some View {
        content.id(SettingsSearchRequest.anchor(title))
            .focused($focused)
            .overlay {
                if highlighted && match != nil {
                    RoundedRectangle(cornerRadius: DesignTokens.radiusControl)
                        .strokeBorder(Palette.accent, lineWidth: 2)
                        .padding(-4).allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .accessibilityIdentifier(SettingsSearchRequest.anchor(title))
            .task(id: match?.id) {
                highlighted = false
                guard match != nil else { return }
                do { try await Task.sleep(for: .milliseconds(220)) } catch { return }
                highlighted = true
                if focusesControl { focused = true }
                do { try await Task.sleep(for: .seconds(1.6)) } catch { highlighted = false; return }
                withMotion(.standard) { highlighted = false }
                completed()
            }
    }
}

extension View {
    /// Use source labels as stable anchors, independent of the display language.
    func settingsSearchTarget(_ title: String, focusesControl: Bool = true) -> some View {
        modifier(SettingsSearchTarget(title: title, focusesControl: focusesControl))
    }
    func settingsSearchScope(model: AppModel, page: String, reader: ScrollViewProxy, focus: @escaping (String) -> Void) -> some View {
        modifier(SettingsSearchScope(model: model, page: page, reader: reader, focus: focus))
    }
}
