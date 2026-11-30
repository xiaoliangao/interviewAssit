# 第 7 步 R · 资料库

## 验收证据

| 验收项 | 后端检查 |
| --- | --- |
| SET-04 经历和要点 | `TestMetricSpans` 检查带单位数字、年份和版本排除、表情符号后的 UTF-16 区间。 `TestProfileLibraryFlow` 检查经历排序、已确认过滤、参与程度、出处名称及原文、数字有无佐证、简历版本去重计数、编辑补记手动出处和关联删除。测试同时读取助手的 `AgentClaims`，核对其 JSON 布尔值和「了解」参与程度。 |
| SET-05 按求职类型的字段 | `TestTargetPrefValidation` 覆盖校招、实习、社招，以及列表、数字区间、日期、月份、数字、布尔、选项和文本。 `TestTargetTypeSwitch` 验证切换到新类型时删除旧类型专属字段并保留共用字段。 |
| SET-06 求职目标与母版 | `TestProfileLibraryFlow` 在临时 SQLite 创建校招、实习两个方向，直接回读各自的母版归属与初始内容，检查默认、切换和顺序编号。 `TestTargetCardMerge` 通过确认卡片服务验证指定方向、当前方向和不适用字段。 |
| SET-07 登记库 | `TestRegistryKeyAndValueValidation` 检查固定键表、教育序号、手机和邮箱，以及拒收期望到岗和实习时长。 `TestRegistryMaskedViewAndReorder` 检查列表 JSON 中的身份掩码、加密存储、本机显示原值、删除和教育重排。 |
| SET-08 首次打开 | `TestOnboardingState` 检查快档和强档配置、已确认要点、未归档方向和关闭状态。 |
| SET-09 附件库 | `TestDeleteAttachmentDropsEvidence` 在真实临时目录和 SQLite 中检查去重、0600、重命名保留扩展名、过滤、解绑出处和最后一个文件引用删除。 `TestAttachmentPathStaysInLibrary` 检查绝对路径、父目录和符号链接越界。 |

目标表单、侧栏快捷键、首次打开界面、Finder 和文件拖拽由主持人验收。

```sh
go test ./internal/profile/... ./internal/store/...
go vet ./internal/profile/...
go test ./internal/...
```

## 接线

`profile.New(profile.Deps{DB: db, Registry: registry, Now: clock})` 返回 `*profile.Service`。省略 `Now` 时使用系统时钟。下表省略各方法的首参 `context.Context`。写操作默认只返回 `error`。日期字段 `created_at`、`updated_at` 是 Unix 毫秒。

| 界面 | Go 方法 |
| --- | --- |
| 经历和要点 | `Experiences() ([]Experience, error)`、`UpdateExperience(id, ExperienceEdit)`、`DeleteExperience(id)`、`UpdateClaim(id, ClaimEdit)`、`DeleteClaim(id)`、`AddEvidence(claimID, attachmentID)`、`RemoveSource(sourceID)`。 |
| 求职目标 | `Targets() ([]Target, error)`、`CreateTarget(name, JobType) (Target, error)`、`UpdateTarget(id, TargetEdit)`、`ArchiveTarget(id)`、`CurrentTarget() (int64, error)`、`SetCurrentTarget(id)`。当前方向为一个 JSON 数字，无未归档方向时为 `0`。若保存的方向已归档，回退到创建最早的未归档方向。 `ordinal` 从 1 开始，按未归档方向的创建顺序排列。 |
| 登记 | `RegistryFields() ([]RegistryEntry, error)`、`RevealRegistry(key) (string, error)`、`PutRegistry(key, value)`、`DeleteRegistry(key)`、`RemoveEducation(index)`。教育按序号展开到最高已填序号，首次新增从 `edu[0]` 开始。未填字段的 `display`、本机显示结果为 `""`，列表的 `updated_at` 为 `null`。 |
| 附件 | `ImportAttachment(path, kind, title) (Attachment, error)`、`Attachments(kind) ([]Attachment, error)`、`RenameAttachment(id, title)`、`DeleteAttachment(id)`、`AttachmentPath(id) (string, error)`。筛选为 `""` 时列出所有种类。 `AttachmentPath` 只供本机打开文件与 Finder 使用。 |
| 首次打开 | `Onboarding() (OnboardingState, error)`、`DismissOnboarding()`。 `model` 检查 `models.routing` 的快、强两档是否都设有服务商名和模型名，连接校验由模型设置负责。 |

`ProfileBinding` 可直接使用 `profile.PrefFields`、`profile.RegistryFields` 和 `profile.AttachmentKinds` 生成目录。 `Metrics(text) []Span` 可供建档写入要点时计算 `has_metric`。

列表刷新订阅 `store.Change.Table`。经历及要点订阅 `experiences`、`claims`、`claim_sources`、`resume_versions`、`attachments`、`imports`。方向订阅 `targets`、`settings` 和 `resume_versions`。登记订阅 `registry_fields`。附件订阅 `attachments`。首次打开订阅 `settings`、`claims`、`targets`。表级通知的 `id` 为 0。

## JSON 示例

### 经历列表与编辑

```json
[
  {
    "id": 1,
    "kind": "project",
    "title": "压测项目",
    "org": "示例团队",
    "period": "2025.07–2025.10",
    "created_at": 1796040000000,
    "updated_at": 1796040000000,
    "claims": [
      {
        "id": 1,
        "code": "E01",
        "title": "压力测试",
        "text": "达到 4k QPS",
        "involvement": "aware",
        "has_metric": true,
        "metrics": [{"start": 3, "end": 9}],
        "backed": true,
        "sources": [{"id": 2, "kind": "upload", "ref": "attachment:4", "name": "压测报告.pdf", "excerpt": ""}],
        "uses": 1
      }
    ]
  }
]
```

`ExperienceEdit` 示例为 `{"title":"检索项目","org":"示例团队","period":"2025.07–2025.10"}`。 `ClaimEdit` 示例为 `{"title":"压力测试","text":"达到 4k QPS","involvement":"aware"}`。省略字段会保留原值。要点参与程度为 `lead`、`member`、`aware`，空字符串表示尚未填写。 `Span` 为左闭右开的 UTF-16 下标。

### 目标列表与编辑

```json
[
  {
    "id": 1,
    "name": "后端开发",
    "job_type": "campus",
    "prefs": {"cities": ["北京"], "salary": {"min": 25, "max": 30}, "start_date": "2027-03-01"},
    "master_id": 1,
    "ordinal": 1,
    "created_at": 1796040000000,
    "updated_at": 1796040000001
  }
]
```

`TargetEdit` 示例为 `{"job_type":"intern","prefs":{"start_date":"2027-03-01","days_per_week":4}}`。提供 `prefs` 时替换整份偏好，提供 `{}` 可清空。省略 `prefs` 时保留偏好，并在切换求职类型时裁剪字段。母版以 `kind="master"` 和 `content={"claim_ids":[]}` 创建。归档保留该方向和母版记录。

### 登记、附件与首次打开

```json
[
  {"key":"profile.email","label":"邮箱","group":"个人信息","identity":true,"set":true,"display":"****@example.com","updated_at":1796040000000},
  {"key":"edu[0].school","label":"学校","group":"教育","identity":false,"set":false,"display":"","updated_at":null}
]
```

```json
[
  {"id":4,"kind":"evidence","title":"压测报告","sha256":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","size":0,"created_at":1796040000000}
]
```

```json
{"model":true,"experience":true,"target":false,"dismissed":false}
```

附件路径为 `attachments/<小写 SHA256>/<清理后的原文件名>`。同一内容再次导入会返回已有的记录及原类型。重命名同时更新磁盘文件名，并保留原扩展名。删除会解绑建档记录与原附件并删除对该附件的上传出处，保留建档记录本身。

## 确认卡片与设置

把 `service.CardHandlers()` 中的 `change.target` 注册到 `proposals.Service`。例如 `{"target_id":1,"prefs":{"start_date":"2027-03-01"}}`。省略 `target_id` 时在同意卡片时解析当前方向。已有方向和更新时间时，建议在条目附上 `target: "targets/1"` 及 `target_updated_at`。执行时校验字段并合并到已有偏好，同一次卡片中同一方向的变更应放进一条。

- `profile.current_target` 存储所选方向的数字 ID。
- `profile.onboarding_dismissed` 存储布尔值，默认 `false`。
- `models.routing` 由 `llmcall` 保存，资料库只读取。
