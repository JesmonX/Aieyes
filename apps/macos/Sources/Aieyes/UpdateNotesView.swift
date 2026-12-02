import Foundation
import SwiftUI

/// Foundation parses Markdown's inline and block semantics. SwiftUI Text handles the inline
/// styles; the surrounding views preserve headings, lists, code, quotes and table structure.
enum UpdateMarkdown {
    struct Row {
        let id: Int
        let header: Bool
        var cells: [AttributedString]
    }
    enum Content {
        case paragraph(AttributedString)
        case heading(Int, AttributedString)
        case code(String)
        case divider
        case table([Row])
    }
    struct Block: Identifiable {
        let id: Int
        var content: Content
        var depth = 0
        var marker: String?
        var quoted = false
    }

    static func webURL(_ url: URL) -> Bool {
        ["https", "http"].contains(url.scheme?.lowercased() ?? "") && url.host != nil && url.user == nil && url.password == nil
    }

    static func inline(_ value: AttributedString) -> AttributedString {
        var text = value
        for run in value.runs {
            // Images remain their alternative text, and links never launch custom protocols.
            text[run.range].imageURL = nil
            if let url = run.link, !webURL(url) { text[run.range].link = nil }
            if run.inlinePresentationIntent?.contains(.code) == true {
                text[run.range].font = .system(size: DesignTokens.fontSecondary, design: .monospaced)
            }
        }
        return text
    }

    static func blocks(_ markdown: String) -> [Block] {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        let parsed = (try? AttributedString(markdown: markdown, options: options)) ?? AttributedString(markdown)
        var result: [Block] = [], seenItems = Set<Int>()
        for (intent, range) in parsed.runs[\.presentationIntent] {
            let components = intent?.components ?? []
            let text = inline(AttributedString(parsed[range]))
            if let table = components.first(where: { if case .table = $0.kind { return true }; return false }),
               let row = components.first(where: { if case .tableHeaderRow = $0.kind { return true }; if case .tableRow = $0.kind { return true }; return false }) {
                var rows: [Row] = []
                if result.last?.id == table.identity, case .table(let existing) = result.last?.content {
                    rows = existing; result.removeLast()
                }
                if rows.last?.id == row.identity { rows[rows.count - 1].cells.append(text) }
                else { rows.append(Row(id: row.identity, header: row.kind == .tableHeaderRow, cells: [text])) }
                result.append(Block(id: table.identity, content: .table(rows)))
                continue
            }
            var block = Block(id: components.first?.identity ?? -(result.count + 1), content: .paragraph(text))
            var ordinal: Int?, itemID: Int?, ordered: Bool?
            for component in components {
                switch component.kind {
                case .header(let level): block.content = .heading(level, text)
                case .codeBlock: block.content = .code(String(parsed[range].characters))
                case .thematicBreak: block.content = .divider
                case .blockQuote: block.quoted = true
                case .listItem(let value): if itemID == nil { ordinal = value; itemID = component.identity }
                case .orderedList: block.depth += 1; if ordered == nil { ordered = true }
                case .unorderedList: block.depth += 1; if ordered == nil { ordered = false }
                default: break
                }
            }
            if let itemID, seenItems.insert(itemID).inserted {
                block.marker = ordered == true ? "\(ordinal ?? 1)." : block.depth > 1 ? "◦" : "•"
            }
            result.append(block)
        }
        return result
    }
}

struct UpdateNotesView: View {
    private let blocks: [UpdateMarkdown.Block]
    init(markdown: String) { blocks = UpdateMarkdown.blocks(markdown) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.element.id) { index, block in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if block.depth > 0 {
                        Text(block.marker ?? "").frame(minWidth: 16, alignment: .trailing).accessibilityHidden(block.marker == nil)
                    }
                    content(block.content).frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.leading, CGFloat(max(0, block.depth - 1)) * 16 + (block.quoted ? 12 : 0))
                .overlay(alignment: .leading) {
                    if block.quoted { Rectangle().fill(.quaternary).frame(width: 3) }
                }
                .padding(.top, index == 0 ? 0 : block.depth > 0 ? 8 : 12)
            }
        }
        .font(AppFont.body)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
        .environment(\.openURL, OpenURLAction { UpdateMarkdown.webURL($0) ? .systemAction : .discarded })
    }

    @ViewBuilder private func content(_ content: UpdateMarkdown.Content) -> some View {
        switch content {
        case .paragraph(let text): Text(text).fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            Text(text).font(level == 1 ? AppFont.title : level == 2 ? AppFont.section : AppFont.body.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
        case .code(let text):
            ScrollView(.horizontal) {
                Text(verbatim: text).font(.system(size: DesignTokens.fontSecondary, design: .monospaced))
                    .fixedSize(horizontal: true, vertical: true).padding(12)
            }
            .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
        case .divider: Color(nsColor: .separatorColor).frame(height: 1).accessibilityHidden(true)
        case .table(let rows):
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(rows, id: \.id) { row in
                    GridRow {
                        ForEach(Array(row.cells.enumerated()), id: \.offset) { _, cell in
                            Text(cell).fontWeight(row.header ? .semibold : .regular)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading).padding(8)
                                .background(row.header ? Color.primary.opacity(0.05) : .clear)
                        }
                    }
                    if row.id != rows.last?.id { Divider().gridCellUnsizedAxes(.horizontal) }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: DesignTokens.radiusControl))
            .overlay(RoundedRectangle(cornerRadius: DesignTokens.radiusControl).strokeBorder(.quaternary))
        }
    }
}
