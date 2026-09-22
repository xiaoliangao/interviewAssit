import AppKit
import SwiftUI

/// 简历：按 JD 从已复核的事实生成。
///
/// 四件事必须一眼看见，因为它们决定「这份能不能发出去」：闸门拦下的、
/// 因为数字没核实而略过的指标、**PDF 到底出没出来**（HTML 不等于可投递 PDF）、
/// 以及模板退回的原因。按本界面的规则，这四样都上朱。
struct ResumePanel: View {
    @ObservedObject var model: AppModel
    @State private var mode = "draft"
    @State private var rewrite = false
    @State private var template = ""
    @State private var jdText = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: D.between) {
                PanelHeader(title: "简历", summary: summary)
                generate
                if let r = model.lastResume { result(r) }
                versions
                templates
            }
            .panelSurface()
        }
        .background(D.paper)
    }

    private var summary: String {
        var parts: [String] = []
        if let d = model.detail { parts.append("目标：\(d.company)　\(d.title)") }
        else { parts.append("没有选中岗位") }
        if !model.versions.isEmpty { parts.append("\(model.versions.count) 个版本") }
        return parts.joined(separator: "　")
    }

    // MARK: 生成

    @ViewBuilder private var generate: some View {
        VStack(alignment: .leading, spacing: D.group) {
            SectionHead(text: "生成")

            if model.detail == nil {
                Text("先在岗位池选一个岗位，或者直接贴一段 JD。")
                    .font(D.small).foregroundStyle(D.quiet)
                TextEditor(text: $jdText)
                    .font(D.small).frame(maxWidth: D.proseWidth, minHeight: 80)
                    .overlay(RoundedRectangle(cornerRadius: 4).stroke(D.rule))
            }

            HStack(spacing: D.group) {
                Picker("", selection: $mode) {
                    Text("草稿").tag("draft")
                    Text("最终稿").tag("final")
                }.labelsHidden().frame(width: 130)

                Picker("", selection: $template) {
                    Text("默认模板").tag("")
                    ForEach(model.templates, id: \.id) { t in
                        Text(t.name).tag(t.id)
                    }
                }.labelsHidden().frame(width: 180)

                Toggle("让模型改写措辞", isOn: $rewrite)
                Spacer()
                Button("生成") {
                    Task {
                        await model.generateResume(
                            mode: mode, rewrite: rewrite,
                            template: template.isEmpty ? nil : template,
                            jdText: model.detail == nil ? jdText : nil)
                    }
                }
                .buttonStyle(.borderedProminent)
                .disabled(model.busy || (model.detail == nil && jdText.count < 20))
            }

            Prose(text: mode == "final"
                  ? "最终稿会走全部闸门：待确认或已过期的主张会让生成失败，标着「待补」的指标渲染成占位符，永远不由模型填数字。"
                  : "草稿允许待确认的主张进来，用来看排版和取舍。它不该发出去。",
                  font: D.small)
                .foregroundStyle(mode == "final" ? D.ink : D.quiet)

            if let probe = model.latexProbe, probe.engine == nil {
                Prose(text: "本机没有 LaTeX 引擎，选 LaTeX 模板会退回 HTML 排版。", font: D.small)
                    .foregroundStyle(D.quiet)
            }
        }
    }

    // MARK: 这一版

    @ViewBuilder private func result(_ r: GenerateForJobResult) -> some View {
        VStack(alignment: .leading, spacing: D.group) {
            HStack(alignment: .firstTextBaseline) {
                SectionHead(text: "这一版")
                Text(r.templateUsed).font(D.small).foregroundStyle(D.faint)
                Spacer()
                if let p = r.pdfPath { Button("打开 PDF") { model.openFile(p) }.controlSize(.small) }
                Button("打开网页版") { model.openFile(r.htmlPath) }.controlSize(.small)
            }

            // HTML 出来了不代表 PDF 出来了。这条必须显眼
            if let e = r.pdfError {
                Prose(text: "PDF 没出来：\(e)", font: D.small).foregroundStyle(D.vermilion)
            } else if r.pdfPath == nil {
                Prose(text: "只生成了网页版，没有 PDF。投递前要确认拿到的是 PDF。", font: D.small)
                    .foregroundStyle(D.vermilion)
            }
            if let note = r.templateNote {
                Prose(text: note, font: D.small).foregroundStyle(D.vermilion)
            }

            if !r.violations.isEmpty {
                block("闸门拦下的", owed: true) {
                    ForEach(r.violations.indices, id: \.self) { i in
                        let v = r.violations[i]
                        Prose(text: v.message + (v.claimId.map { "（\($0)）" } ?? ""), font: D.small)
                            .foregroundStyle(D.vermilion)
                    }
                }
            }

            // 被降级的主张必须在这儿露面。没有这一块的时候，你把一条事实
            // 改成待确认之后重新生成，简历就只是悄悄少一段经历 ——
            // 而「这条没匹配上」和「这条被你自己降级了」是两回事
            if !r.excludedClaims.isEmpty {
                block("没进这一版的主张", owed: true) {
                    ForEach(r.excludedClaims.indices, id: \.self) { i in
                        let e = r.excludedClaims[i]
                        LedgerRow(dense: true, leadWidth: 64) {
                            StateWord(text: e.status, owed: true)
                        } content: {
                            Prose(text: e.sourceFact, font: D.small)
                        }
                    }
                    Prose(text: "它们匹配这个岗位，但最终稿只收已确认的。要用就先去主张账本核一遍。",
                          font: D.tiny).foregroundStyle(D.faint)
                }
            }

            if !r.droppedMetrics.isEmpty {
                block("略过的指标", owed: true) {
                    ForEach(r.droppedMetrics.indices, id: \.self) { i in
                        let d = r.droppedMetrics[i]
                        Prose(text: "\(d.claimId)：\(d.names.joined(separator: "、"))", font: D.small)
                            .foregroundStyle(D.vermilion)
                    }
                    Prose(text: "这些数字不会由模型填——要么你核实后写进事实库，要么它不出现在简历上。",
                          font: D.tiny).foregroundStyle(D.faint)
                }
            }

            if !r.rewriteSkipped.isEmpty {
                block("改写跳过的", owed: false) {
                    ForEach(r.rewriteSkipped.indices, id: \.self) { i in
                        let s = r.rewriteSkipped[i]
                        Prose(text: "\(s.claimId)：\(s.reason)", font: D.small).foregroundStyle(D.quiet)
                    }
                }
            }

            block("正文 \(r.bullets.count) 条", owed: false) {
                ForEach(r.bullets.indices, id: \.self) { i in
                    let b = r.bullets[i]
                    LedgerRow(dense: true) {
                        Text(b.section).font(D.small).foregroundStyle(D.quiet)
                    } content: {
                        HStack(alignment: .top, spacing: D.inline) {
                            Prose(text: b.text, font: D.small)
                            if b.rewritten {
                                Text("已改写").font(D.tiny).foregroundStyle(D.faint)
                            }
                        }
                    }
                    if i < r.bullets.count - 1 { Divider().overlay(D.rule) }
                }
            }
        }
    }

    // MARK: 版本与模板

    @ViewBuilder private var versions: some View {
        if !model.versions.isEmpty {
            VStack(alignment: .leading, spacing: D.inline) {
                SectionHead(text: "历史版本", count: model.versions.count)
                ForEach(model.versions, id: \.id) { v in
                    LedgerRow(dense: true, leadWidth: 84) {
                        Text(String(v.createdAt.prefix(10)))
                            .font(D.small).monospacedDigit().foregroundStyle(D.quiet)
                    } content: {
                        HStack(alignment: .firstTextBaseline, spacing: D.inline) {
                            Text(v.label).font(D.small)
                            Text("\(Int(v.bulletCount)) 条").font(D.tiny)
                                .monospacedDigit().foregroundStyle(D.faint)
                            if Int(v.sentCount) > 0 {
                                // 投出去过的版本不可变，它是那次投递的证据
                                Text("已投 \(Int(v.sentCount))").font(D.tiny).foregroundStyle(D.quiet)
                            }
                            if !v.staleReasons.isEmpty {
                                StateWord(text: "已过时", owed: true)
                                    .help(v.staleReasons.joined(separator: "、"))
                            }
                            Spacer(minLength: D.inline)
                            if v.adoptedAt != nil {
                                Text("采用中").font(D.tiny).foregroundStyle(D.quiet)
                                Button("取消采用") { Task { await model.unadopt(v.id) } }
                                    .controlSize(.small)
                            } else {
                                Button("采用") { Task { await model.adopt(v.id) } }
                                    .controlSize(.small)
                            }
                        }
                    }
                    Divider().overlay(D.rule)
                }
            }
        }
    }

    @ViewBuilder private var templates: some View {
        VStack(alignment: .leading, spacing: D.inline) {
            SectionHead(text: "模板", count: model.templates.count)
            ForEach(model.templates, id: \.id) { t in
                LedgerRow(dense: true, leadWidth: 84) {
                    Text(t.name).font(D.small)
                } content: {
                    HStack(alignment: .top, spacing: D.inline) {
                        Prose(text: t.note, font: D.small).foregroundStyle(D.quiet)
                        Spacer(minLength: D.inline)
                        if let c = t.credit {
                            // 借来的东西要记一笔来源和许可
                            Text("\(c.source)　\(c.license)")
                                .font(D.tiny).foregroundStyle(D.faint)
                        }
                    }
                }
                Divider().overlay(D.rule)
            }
        }
    }

    @ViewBuilder private func block<C: View>(
        _ title: String, owed: Bool, @ViewBuilder _ content: () -> C
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(D.small)
                .foregroundStyle(owed ? D.vermilion : D.quiet)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
