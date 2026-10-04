import AppKit
import PDFKit
import SwiftUI

/// 简历模板的预览、导入、删除。
///
/// 预览是 core 排的（`templates:preview`）：网页模板经 `host:pdf` 回到外壳的 WebPdf，
/// LaTeX 经本机 TeX —— 和生成简历同一条路，所以预览长什么样，生成出来就长什么样。
/// 外壳这边只管「按什么顺序要」和「把 PDF 第一页画成缩略图」。
extension AppModel {
    func previewKey(_ id: String, _ source: TemplatesPreviewArg1? = nil) -> String {
        "\((source ?? previewSource).rawValue):\(id)"
    }

    /// 把每一套的预览要一遍。网页的在前、LaTeX 的在后：前者一秒一张，
    /// 后者第一次一张要十几秒 —— 别让五张 LaTeX 把所有格子都堵在「排版中」。
    ///
    /// 已经有图的也再问一次：缓存命中在 core 里只是算个 hash，而「我的内容」
    /// 在你改过档案、生成过新的一版之后就该换图了。
    func loadTemplatePreviews() async {
        previewTask?.cancel()
        let source = previewSource
        let order = templates.filter { $0.engine == .html } + templates.filter { $0.engine == .latex }
        previewProblem = nil
        let task = Task { @MainActor [weak self] in
            for t in order {
                guard let self, !Task.isCancelled else { return }
                do {
                    let p = try await self.client.templatesPreview(t.id, source)
                    if Task.isCancelled { return }
                    self.templatePreviews[self.previewKey(t.id, source)] = p
                } catch {
                    // 我的档案读不出来，十张格子会报同一句话。说一次就够
                    if source == .mine {
                        self.previewProblem = error.localizedDescription
                        return
                    }
                    self.templatePreviews[self.previewKey(t.id, source)] = TemplatePreview(
                        templateId: t.id, source: .sample, ok: false,
                        error: error.localizedDescription, cached: false)
                }
            }
        }
        previewTask = task
        await task.value
    }

    enum ImportOutcome { case done, cancelled, failed(String) }

    /// 选文件、校验、试排、导入都在 sidecar 里一步做完 —— 文件路径不经过外壳。
    /// 导进来就在「生成」的下拉里替你选上：刚导入一套模板，多半就是要拿它生成
    func importTemplate(engine: TemplatesImportFileArg0, name: String, source: String, license: String) async -> ImportOutcome {
        func clean(_ s: String) -> String? {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        do {
            guard let r = try await client.templatesImportFile(
                engine, .init(name: clean(name), source: clean(source), license: clean(license)))
            else { return .cancelled }
            templates = try await client.templatesList()
            templatePreviews[previewKey(r.template.id, .sample)] = r.preview
            resumeTemplate = r.template.id
            toast = "已导入「\(r.template.name)」，生成时已经选上它"
                + (r.warnings.isEmpty ? "" : "。" + r.warnings.joined(separator: " "))
            if previewSource == .mine { Task { await loadTemplatePreviews() } }
            return .done
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    /// `--ui-check` 用：网页那几套经 host:pdf 回到外壳排（反向调用 + WebKit 分页），
    /// LaTeX 经本机 TeX。只验网页的和第一套 LaTeX —— 五套 LaTeX 第一次要排一两分钟，验路通就够。
    /// 「ok」不算数，PDF 得真有页
    func checkTemplatePreviews() async -> (line: String, ok: Bool) {
        let pick = templates.filter { $0.engine == .html } + templates.filter { $0.engine == .latex }.prefix(1)
        var shown = 0, needTex = 0
        var broken: [String] = []
        for t in pick {
            do {
                let p = try await client.templatesPreview(t.id, .sample)
                if p.ok, let path = p.pdfPath, (PDFDocument(url: URL(fileURLWithPath: path))?.pageCount ?? 0) > 0 {
                    shown += 1
                } else if p.needs == "tex" {
                    needTex += 1
                } else {
                    broken.append("\(t.name)：\(p.error ?? "PDF 是空的")")
                }
            } catch {
                broken.append("\(t.name)：\(error.localizedDescription)")
            }
        }
        // 我的内容：真实档案读不读得出来是数据的状态，不是这次自检的失败 —— 报出来就行
        var mine: String
        do {
            let p = try await client.templatesPreview("classic", .mine)
            mine = p.ok ? "排出来了（\(p.note ?? "")）" : "没排出来：\(p.error ?? "")"
        } catch {
            mine = "排不了：\(error.localizedDescription)"
        }
        let line = "\(templates.count) 套 · 验了 \(pick.count) 套 · 排出来 \(shown) · 要装 TeX \(needTex)"
            + (broken.isEmpty ? "" : " · 排不出来：" + broken.joined(separator: "；"))
            + " · 我的内容\(mine)"
        return (line, broken.isEmpty)
    }

    /// `--gui-check` 用：两份 PDF 同时进排版器，各拿各的。
    ///
    /// 早先的排版器名为排队、实为覆盖 —— 第二份进来就把第一份顶掉，两个调用方拿到同一个结果。
    /// 这只在真的运行循环里验得出来（WebKit 的回调要主队列活着），所以放在双击那条路上
    static func checkRendererQueue() async -> (ok: Bool, detail: String) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("cv-queue-check-\(ProcessInfo.processInfo.processIdentifier)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let fa = dir.appendingPathComponent("a.pdf"), fb = dir.appendingPathComponent("b.pdf")
        async let a = WebPdf.render(html: "<p>queue-check-A</p>", to: fa)
        async let b = WebPdf.render(html: "<p>queue-check-B</p>", to: fb)
        let (ra, rb) = await (a, b)
        let ta = PDFDocument(url: fa)?.string ?? "", tb = PDFDocument(url: fb)?.string ?? ""
        let ok = ra.ok && rb.ok && ta.contains("queue-check-A") && tb.contains("queue-check-B")
        return (ok, ok ? "两份同时排，各拿各的" : "A=\(ta.prefix(20)) B=\(tb.prefix(20)) \(ra.reason ?? "") \(rb.reason ?? "")")
    }

    func removeTemplate(_ t: ResumeTemplate) async {
        do {
            _ = try await client.templatesRemove(t.id)
            templates = try await client.templatesList()
            templatePreviews = templatePreviews.filter { !$0.key.hasSuffix(":\(t.id)") }
            if resumeTemplate == t.id { resumeTemplate = "" }
            toast = "已删掉「\(t.name)」。用它生成过的那几版不受影响"
        } catch {
            failure = error.localizedDescription
        }
    }
}
