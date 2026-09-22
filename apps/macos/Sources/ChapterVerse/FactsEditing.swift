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
            toast = "生成了 \(Int(r.created)) 份模板"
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

    func recordBinding(_ kind: FactsPanel.RecordKind, _ i: Int, _ key: String) -> Binding<String> {
        bind({ [weak self] in
            guard let self else { return "" }
            let rows = kind == .education ? draft.education : draft.employment
            return i < rows.count ? rows[i].text(key) : ""
        }, { [weak self] v in
            guard let self else { return }
            if kind == .education {
                if i < draft.education.count { draft.education[i].edits[key] = v }
            } else {
                if i < draft.employment.count { draft.employment[i].edits[key] = v }
            }
        })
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
        if kind == .education {
            draft.education.append(RecordDraft())
        } else {
            // kind 有默认值「工作」，但新记录显式写上 —— 把三个月的实习
            // 当成正式履历填进网申表单，是背调会查出来的事
            draft.employment.append(RecordDraft(original: ["kind": .string("工作")]))
        }
        factsDirty = true
    }

    func removeRecord(_ kind: FactsPanel.RecordKind, _ i: Int) {
        if kind == .education {
            guard i < draft.education.count else { return }
            draft.education.remove(at: i)
        } else {
            guard i < draft.employment.count else { return }
            draft.employment.remove(at: i)
        }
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
                records: ProfileDraft_records(
                    education: draft.education.map { $0.merged() },
                    employment: draft.employment.map { $0.merged() },
                    certificate: v.profile.records.certificate,
                    language: v.profile.records.language,
                    award: v.profile.records.award),
                preferences: v.profile.preferences)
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
                ? "已写回文件。打分要等「同步到库」之后才变"
                : "写回了，但有 \(issues.count) 条校验问题：\(issues.prefix(2).map(\.message).joined(separator: "；"))"
        } catch {
            failure = error.localizedDescription
        }
    }

    func syncFacts() async {
        do {
            let r = try await client.factsSync()
            try await reload()
            toast = "已同步：主张新增 \(Int(r.claimsInserted))、更新 \(Int(r.claimsUpdated))、未变 \(Int(r.claimsUnchanged))"
                // staleFiles 是 A 阶段发现的那个「preload 手抄本漏掉、界面一直看不见」的字段
                + (r.staleFiles.isEmpty ? "" : "；\(r.staleFiles.count) 个文件比库里旧")
        } catch {
            failure = error.localizedDescription
        }
    }
}
