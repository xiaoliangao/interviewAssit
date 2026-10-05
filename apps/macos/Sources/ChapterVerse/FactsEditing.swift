import SwiftUI

/// 事实库的编辑态。
///
/// 界面改的是这份草稿，不是 `FactsView` 本身 —— 后者是从 sidecar 读回来的快照。
/// 「改了但没保存」和「已经写进文件」必须能分开，因为文件才是真源：
/// 只要没点保存，`data/facts/` 里的东西一个字节都没动。
struct FactsDraft {
    var fields: [String: String] = [:]
    /// 经历记录。**原样保留读回来的那一行，界面只覆盖它编辑过的那几栏。**
    ///
    /// 早先是把整行拍平成字符串再原样写回，结果 `is_statutory` 这种布尔字段
    /// 被写成了 `"true"` 字符串，contract 校验直接不过 —— 而档案校验不过
    /// 会让整个事实库的主张都作废（`currentProfileVersion` 拿到的是空列表）。
    /// 界面不认识的字段一个都不要碰，这样将来 schema 加字段也不会被这里弄丢。
    var education: [RecordDraft] = []
    var employment: [RecordDraft] = []
    /// 实习生网申最常问的三段（CET、奖学金、竞赛）。以前界面上没有编辑器，只能手编文件
    var certificate: [RecordDraft] = []
    var language: [RecordDraft] = []
    var award: [RecordDraft] = []
    /// 项目经历（网申用）。描述是你自己写的，助手照原样填
    var project: [RecordDraft] = []
    /// 网申常答：你写好的回答，助手按问题对上表单那一格、原样填
    var answers: [AnswerDraft] = []
    /// 求职偏好默认值。和经历记录同一个道理：读回来的整份原样留着，
    /// 界面只覆盖它认识的那几个键 —— 期望薪资、意向城市这些这一页不编，但一个都不能丢
    var preferences = RecordDraft()

    var seeking = "社招"
    var degree = ""
    var expYears = ""
    var salaryFloor = ""
    var salaryTarget = ""
    var cities = ""
    var roles = ""
    var stack = ""
    var remote = true
}

/// 一条网申常答
struct AnswerDraft {
    var q = ""
    var a = ""
}

/// 一条经历记录：原始 JSON + 界面改过的那几栏
struct RecordDraft {
    var original: [String: JSONValue?] = [:]
    var edits: [String: String] = [:]

    func text(_ key: String) -> String {
        if let e = edits[key] { return e }
        switch original[key] {
        case .some(.string(let v)): return v
        case .some(.number(let n)): return n == n.rounded() ? String(Int(n)) : String(n)
        case .some(.bool(let b)): return b ? "true" : "false"
        default: return ""
        }
    }

    /// 写回：从原始行出发，只覆盖界面改过的键
    func merged() -> [String: JSONValue?] {
        var out = original
        for (k, v) in edits {
            out[k] = v.isEmpty ? nil : .string(v)
        }
        return out.compactMapValues { $0 }.mapValues { Optional($0) }
    }

    /// 偏好的写回：和 `merged()` 一样只覆盖改过的键，但偏好是带类型的 ——
    /// 每周天数是整数、调剂是布尔，写成字符串 contract 就不认。
    /// 数字框里填了认不出的东西就原样交上去：让校验把问题带回来，
    /// 比悄悄丢掉用户刚打的字强
    func mergedTyped(numbers: Set<String>, bools: Set<String>) -> [String: JSONValue?] {
        var out = original.compactMapValues { $0 }
        for (k, raw) in edits {
            let v = raw.trimmingCharacters(in: .whitespaces)
            let typed: JSONValue?
            if v.isEmpty {
                typed = nil
            } else if numbers.contains(k) {
                typed = Double(v).map { .number($0) } ?? .string(v)
            } else if bools.contains(k) {
                typed = v == "true" ? .bool(true) : v == "false" ? .bool(false) : nil
            } else {
                typed = .string(v)
            }
            if let typed { out[k] = typed } else { out.removeValue(forKey: k) }
        }
        return out.mapValues { Optional($0) }
    }
}

extension AppModel {
    /// 生成事实库模板。只补缺的那几份，已有文件一个都不动。
    ///
    /// 生成完要重新走一遍 `boot()` 的后半段：这时候 rubric 才存在，
    /// 那些「事实库不在就抛」的通道也才答得上话
    func scaffoldFacts() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await client.factsEnsure(
                ["profile", "claim", "repos", "sources", "rubric", "readme"])
            failure = nil
            needsSetup = false
            try await reload()
            startAutoCollect()
            toast = "已创建个人资料"
        } catch {
            failure = error.localizedDescription
            // 没建成就别放人进去 —— 里面每个面板都会当场抛
            needsSetup = true
        }
    }

    // MARK: 载入与回写

    func adoptFacts(_ v: FactsView) {
        var d = FactsDraft()
        d.fields = v.profile.fields
        d.education = v.profile.records.education.map { RecordDraft(original: $0) }
        d.employment = v.profile.records.employment.map { RecordDraft(original: $0) }
        d.certificate = v.profile.records.certificate.map { RecordDraft(original: $0) }
        d.language = v.profile.records.language.map { RecordDraft(original: $0) }
        d.award = v.profile.records.award.map { RecordDraft(original: $0) }
        d.project = v.profile.records.project.map { RecordDraft(original: $0) }
        d.answers = v.profile.answers.map { AnswerDraft(q: $0.q, a: $0.a) }
        d.preferences = RecordDraft(original: v.profile.preferences)
        d.seeking = v.rubric.seeking?.rawValue ?? "社招"
        d.degree = v.rubric.degree?.rawValue ?? ""
        d.expYears = v.rubric.exp_years.map { String(Int($0)) } ?? ""
        d.salaryFloor = v.rubric.salary_floor_yuan.map { String(Int($0)) } ?? ""
        d.salaryTarget = v.rubric.salary_target_yuan.map { String(Int($0)) } ?? ""
        d.cities = (v.rubric.cities ?? []).joined(separator: ", ")
        d.roles = (v.rubric.target_roles ?? []).joined(separator: ", ")
        d.stack = (v.rubric.stack ?? []).joined(separator: ", ")
        d.remote = v.rubric.accept_remote ?? true
        draft = d
        factsDirty = false
    }

    // MARK: 绑定

    private func bind(_ get: @escaping () -> String, _ set: @escaping (String) -> Void) -> Binding<String> {
        Binding(get: get, set: { [weak self] v in set(v); self?.factsDirty = true })
    }

    func fieldBinding(_ key: String) -> Binding<String> {
        bind({ [weak self] in self?.draft.fields[key] ?? "" },
             { [weak self] in self?.draft.fields[key] = $0.isEmpty ? nil : $0 })
    }

    /// 五段记录各在草稿的哪一栏。增删改都走这一个分派，
    /// 免得每加一段就多一处 if/else 忘了改
    private static func path(_ kind: FactsPanel.RecordKind) -> WritableKeyPath<FactsDraft, [RecordDraft]> {
        switch kind {
        case .education: return \.education
        case .employment: return \.employment
        case .certificate: return \.certificate
        case .language: return \.language
        case .award: return \.award
        case .project: return \.project
        }
    }

    func records(_ kind: FactsPanel.RecordKind) -> [RecordDraft] {
        draft[keyPath: Self.path(kind)]
    }

    func recordBinding(_ kind: FactsPanel.RecordKind, _ i: Int, _ key: String) -> Binding<String> {
        let path = Self.path(kind)
        return bind({ [weak self] in
            guard let self else { return "" }
            let rows = draft[keyPath: path]
            return i < rows.count ? rows[i].text(key) : ""
        }, { [weak self] v in
            guard let self, i < draft[keyPath: path].count else { return }
            draft[keyPath: path][i].edits[key] = v
        })
    }

    /// 网申常答的一栏（问 / 答）
    func answerBinding(_ i: Int, _ key: WritableKeyPath<AnswerDraft, String>) -> Binding<String> {
        bind({ [weak self] in
            guard let self, i < draft.answers.count else { return "" }
            return draft.answers[i][keyPath: key]
        }, { [weak self] v in
            guard let self, i < draft.answers.count else { return }
            draft.answers[i][keyPath: key] = v
        })
    }

    func addAnswer(_ q: String = "") {
        draft.answers.append(AnswerDraft(q: q))
        factsDirty = true
    }

    func removeAnswer(_ i: Int) {
        guard i < draft.answers.count else { return }
        draft.answers.remove(at: i)
        factsDirty = true
    }

    func preferenceBinding(_ key: String) -> Binding<String> {
        bind({ [weak self] in self?.draft.preferences.text(key) ?? "" },
             { [weak self] in self?.draft.preferences.edits[key] = $0 })
    }

    var rubricSeeking: Binding<String> { bind({ [weak self] in self?.draft.seeking ?? "社招" }, { [weak self] in self?.draft.seeking = $0 }) }
    var rubricDegree: Binding<String> { bind({ [weak self] in self?.draft.degree ?? "" }, { [weak self] in self?.draft.degree = $0 }) }
    var rubricExpYears: Binding<String> { bind({ [weak self] in self?.draft.expYears ?? "" }, { [weak self] in self?.draft.expYears = $0 }) }
    var rubricSalaryFloor: Binding<String> { bind({ [weak self] in self?.draft.salaryFloor ?? "" }, { [weak self] in self?.draft.salaryFloor = $0 }) }
    var rubricSalaryTarget: Binding<String> { bind({ [weak self] in self?.draft.salaryTarget ?? "" }, { [weak self] in self?.draft.salaryTarget = $0 }) }
    var rubricCities: Binding<String> { bind({ [weak self] in self?.draft.cities ?? "" }, { [weak self] in self?.draft.cities = $0 }) }
    var rubricRoles: Binding<String> { bind({ [weak self] in self?.draft.roles ?? "" }, { [weak self] in self?.draft.roles = $0 }) }
    var rubricStack: Binding<String> { bind({ [weak self] in self?.draft.stack ?? "" }, { [weak self] in self?.draft.stack = $0 }) }
    var rubricRemote: Binding<Bool> {
        Binding(get: { [weak self] in self?.draft.remote ?? true },
                set: { [weak self] in self?.draft.remote = $0; self?.factsDirty = true })
    }

    // MARK: 记录增删

    func addRecord(_ kind: FactsPanel.RecordKind) {
        // kind 有默认值「工作」，但新记录显式写上 —— 把三个月的实习
        // 当成正式履历填进网申表单，是背调会查出来的事
        let row = kind == .employment ? RecordDraft(original: ["kind": .string("工作")]) : RecordDraft()
        draft[keyPath: Self.path(kind)].append(row)
        factsDirty = true
    }

    func removeRecord(_ kind: FactsPanel.RecordKind, _ i: Int) {
        let path = Self.path(kind)
        guard i < draft[keyPath: path].count else { return }
        draft[keyPath: path].remove(at: i)
        factsDirty = true
    }

    // MARK: 保存

    private static func list(_ s: String) -> [String] {
        s.split(whereSeparator: { ",，、".contains($0) })
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    func saveFacts() async {
        guard let v = facts else { return }
        do {
            let profile = ProfileDraft(
                fields: draft.fields,
                // 是否统招、是否在职是布尔：写成字符串 "true" contract 就不认（见 mergedTyped）
                records: ProfileDraft_records(
                    education: draft.education.map { $0.mergedTyped(numbers: [], bools: ["is_statutory"]) },
                    employment: draft.employment.map { $0.mergedTyped(numbers: [], bools: ["is_current"]) },
                    certificate: draft.certificate.map { $0.merged() },
                    language: draft.language.map { $0.merged() },
                    award: draft.award.map { $0.merged() },
                    project: draft.project.map { $0.merged() }),
                preferences: draft.preferences.mergedTyped(
                    numbers: ["intern_days_per_week", "intern_months"],
                    bools: ["accept_adjustment", "willing_relocate", "willing_travel"]),
                answers: draft.answers.map { ProfileDraft_answersItem(q: $0.q, a: $0.a) })
            let rubric = RubricDraft(
                domain: v.rubric.domain,
                seeking: RubricDraft_seeking(rawValue: draft.seeking),
                cities: Self.list(draft.cities),
                accept_remote: draft.remote,
                stack: Self.list(draft.stack),
                target_roles: Self.list(draft.roles),
                acceptable_schedules: v.rubric.acceptable_schedules,
                degree: RubricDraft_degree(rawValue: draft.degree),
                exp_years: Double(draft.expYears),
                salary_floor_yuan: Double(draft.salaryFloor),
                salary_target_yuan: Double(draft.salaryTarget))

            let p = try await client.factsSaveProfile(profile)
            let r = try await client.factsSaveRubric(rubric)
            let issues = p.issues + r.issues
            try await reload()
            factsDirty = false
            // 保存失败不是靠异常报的：contract 校验不过时会带着 issues 回来
            toast = issues.isEmpty
                ? "已保存。点「重新载入」后用于评分"
                : "已保存，但有 \(issues.count) 处需要修正：\(issues.prefix(2).map(\.message).joined(separator: "；"))"
        } catch {
            failure = error.localizedDescription
        }
    }

    func syncFacts() async {
        do {
            let r = try await client.factsSync()
            try await reload()
            toast = "已重新载入：经历要点新增 \(Int(r.claimsInserted))，更新 \(Int(r.claimsUpdated))"
                // staleFiles 是 A 阶段发现的那个「preload 手抄本漏掉、界面一直看不见」的字段
                + (r.staleFiles.isEmpty ? "" : "，\(r.staleFiles.count) 个文件未更新")
        } catch {
            failure = error.localizedDescription
        }
    }
}
