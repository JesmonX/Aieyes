import SwiftUI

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

private struct SettingsSearchScope: ViewModifier {
    @ObservedObject var model: AppModel
    let page: String
    let reader: ScrollViewProxy
    let focus: (String) -> Void
    @Environment(\.surfaceActive) private var active
    private var request: SettingsSearchRequest? {
        active && model.settingsSearchRequest?.page == page ? model.settingsSearchRequest : nil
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
