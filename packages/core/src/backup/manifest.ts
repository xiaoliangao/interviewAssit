/**
 * 备份清单。备份目录里唯一一个不是原样拷贝的文件。
 *
 * 它存在是为了让「恢复」能先回答一个问题：这份备份是完整的吗。
 * 没有清单的话，恢复只能把看到的东西拷回去 —— 一份拷到一半就断电的备份
 * 和一份完整的备份长得一模一样，而你会在最需要它的那天才发现区别。
 *
 * 所以清单里存的是每个文件的 sha256，恢复前逐个核对。
 */

/** 认得出的清单版本。改格式要改这个数，恢复端据此拒绝看不懂的备份。 */
export const BACKUP_FORMAT = 'assit-backup/1';

export interface BackupCounts {
  claims: number;
  applications: number;
  questions: number;
  reviews: number;
  sessions: number;
  artifacts: number;
  jobs: number;
}

export interface BackupManifest {
  format: string;
  createdAt: string;
  /**
   * 备份来自哪个数据目录。
   *
   * 用来把 `file_ops.staged_path` 里的绝对路径改写到恢复后的位置。
   * 不记的话，一次「已提交但还没发布」的写入在恢复之后就补不完了 ——
   * 更糟的是源路径万一在这台机器上还存在，会从一个不相干的位置发布。
   */
  sourceDataDir: string;
  /** 最后一条已应用的迁移。恢复到一个更旧的版本上要能看出来 */
  schemaHead: string | null;
  counts: BackupCounts;
  /** 相对备份根的路径 → sha256。DB 也在里面 */
  files: Record<string, string>;
  totalBytes: number;
  /** 有意没放进来的东西，逐条写明原因，别让人以为是漏了 */
  excluded: { what: string; why: string }[];
}

export class BadBackup extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'BadBackup';
  }
}

export function parseManifest(raw: string): BackupManifest {
  let m: BackupManifest;
  try {
    m = JSON.parse(raw) as BackupManifest;
  } catch {
    throw new BadBackup('manifest.json 不是合法 JSON，这份备份不完整');
  }
  if (m.format !== BACKUP_FORMAT) {
    throw new BadBackup(
      `备份格式是 ${String(m.format)}，这个版本只认 ${BACKUP_FORMAT}。\n` +
        '  用当初创建它的那个版本来恢复。',
    );
  }
  if (!m.files || typeof m.files !== 'object') throw new BadBackup('manifest.json 里没有文件清单');
  return m;
}
