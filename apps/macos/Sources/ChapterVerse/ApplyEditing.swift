import AppKit
import SwiftUI

/// 投递相关的动作。
///
/// **记录一次投递是这个系统里唯一需要你亲手指认的动作。** 数据库那一列的
/// CHECK 约束恒为 1，所以它证明不了「真有人批准过」—— 真正的证据是你在这里
/// 指定了哪一份 PDF、走的哪个渠道、什么时候。所以这条路径不做「一键记录」。
extension AppModel {
    func loadApply() async {
        do {
            pipeline = try await client.applyPipeline()
            queue = try await client.queueList()
            upcoming = try await client.schedUpcoming(14)
            if eventTypes.isEmpty {
                eventTypes = try await client.applyEventTypes()
                newEventType = eventTypes.first ?? ""
            }
        } catch {
            failure = error.localizedDescription
        }
    }

    func openApplication(_ id: String) async {
        do {
            timeline = try await client.applyEvents(id)
            snapshot = try await client.applySnapshot(id)
            applyPrep = try await client.prepLatest(id)
        } catch {
            failure = error.localizedDescription
        }
    }

    /// 记录一次投递。预检 → 看冷却告警 → 指认实际发出去的那份 PDF → 落库
    func startRecord(_ jobId: String) async {
        do {
            guard let d = try await client.jobsDetail(jobId), let posting = d.postingId else {
                failure = "这个岗位还没有挂牌记录，没法对应到具体哪一次投递"
                return
            }
            let pre = try await client.applyPreflight(posting)

            // 90 天内投过同一家的同类岗 —— 这是提醒，不是禁止，但要你明确越过
            var override = false
            if pre.cooldown.blocked {
                let go = await MainActor.run {
                    Panels.confirm(.object([
                        "title": .string("最近投过这家的同类岗"),
                        "message": .string(pre.cooldown.reason),
                        "confirmLabel": .string("仍然记录"),
                    ]))
                }
                if go != 1 { return }
                override = true
            }
            if let prev = pre.alreadyApplied {
                let go = await MainActor.run {
                    Panels.confirm(.object([
                        "title": .string("这个挂牌已经投过"),
                        "message": .string("\(String(prev.sentAt.prefix(10))) 投过一次。再记一次？"),
                        "confirmLabel": .string("仍然记录"),
                    ]))
                }
                if go != 1 { return }
            }

            // 指认实际发出去的那一份。不默认拿最新生成的那版 ——
            // 你真正发出去的可能不是它
            guard let pdf = await MainActor.run(body: {
                Panels.pickFile(.object([
                    "title": .string("选择你实际发出去的那份简历"),
                    "extensions": .array([.string("pdf")]),
                ]))
            }) else { return }

            let r = try await client.applyRecord(.init(
                postingId: posting,
                channel: d.applyChannel ?? "网申",
                resumePath: pdf,
                overrideCooldown: override))
            await loadApply()
            toast = "已记录，冻结了 \(r.snapshots.count) 份快照"
        } catch {
            failure = error.localizedDescription
        }
    }

    func dequeue(_ jobId: String) async {
        do {
            _ = try await client.queueRemove(jobId)
            await loadApply()
        } catch { failure = error.localizedDescription }
    }

    func enqueue(_ jobId: String) async {
        do {
            _ = try await client.queueAdd(jobId, nil)
            await loadApply()
            toast = "已加入待投队列"
        } catch { failure = error.localizedDescription }
    }

    func confirmEvent(_ eventId: Double, appId: String) async {
        do {
            _ = try await client.applyConfirmEvent(eventId)
            await openApplication(appId)
            await loadApply()
        } catch { failure = error.localizedDescription }
    }

    func rejectEvent(_ eventId: Double, appId: String) async {
        do {
            _ = try await client.applyRejectEvent(eventId)
            await openApplication(appId)
            await loadApply()
        } catch { failure = error.localizedDescription }
    }

    func addEvent(_ appId: String) async {
        do {
            _ = try await client.applyAddEvent(.init(applicationId: appId, type: newEventType))
            await openApplication(appId)
            await loadApply()
        } catch { failure = error.localizedDescription }
    }

    /// 导出日历文件。本地排期才是真源，这个文件只是给系统日历看的副本
    func exportIcs(_ scheduleId: String) async {
        do {
            let r = try await client.schedIcs(scheduleId)
            toast = r.opened ? "已交给日历应用" : "已导出日历文件"
        } catch { failure = error.localizedDescription }
    }
}
