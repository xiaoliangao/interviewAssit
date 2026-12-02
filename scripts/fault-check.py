"""在一次性目录内逐点杀进程、重开服务并核对持久化结果。用法：python3 scripts/fault-check.py"""
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from contextlib import closing

ROOT = Path(__file__).resolve().parents[1]
POINTS = ("outward.after_intent", "outward.after_click", "agent.tool_started",
          "agent.mid_stream", "task.leased", "compaction.before_write",
          "memory.purge_mid", "migration.mid", "backup.mid")


def scalar(path, query):
    with closing(sqlite3.connect(path)) as db:
        return db.execute(query).fetchone()[0]


def check(worker, work, model, point, repeatable=False):
    directory = work / (point + ("-read" if repeatable else ""))
    data = directory / "data"
    data.mkdir(parents=True)
    database = data / "app.db"
    if point == "migration.mid":
        with closing(sqlite3.connect(database)) as db, db:
            db.executescript("""
                CREATE TABLE goose_db_version(id INTEGER PRIMARY KEY,version_id INTEGER NOT NULL,
                    is_applied INTEGER NOT NULL,tstamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
                INSERT INTO goose_db_version(version_id,is_applied) VALUES(0,1);
                CREATE TABLE probe(value TEXT);
                INSERT INTO probe VALUES('before');
            """)
    env = {**os.environ, "CV_CHECK_WORK": str(directory), "CV_CHECK_POINT": point,
           "CV_CHECK_MODEL": model, "CV_FAULT": point, "CV_CHECK_READ": "1" if repeatable else "0"}
    command = [worker, "-test.run=^TestFaultCheckWorker$", "-test.timeout=70s"]
    crash = subprocess.run(command, env=env, capture_output=True, text=True, timeout=80)
    if crash.returncode != -signal.SIGKILL or f"CV_FAULT {point}" not in crash.stderr:
        raise RuntimeError(f"未在注入点收到 SIGKILL ({crash.returncode})\n{crash.stdout[-2000:]}{crash.stderr[-2000:]}")
    if point == "migration.mid":
        snapshots = list((data / "backups/migrations").glob("migration-*/app.db"))
        assert len(snapshots) == 1
        for path in [database, snapshots[0]]:
            assert scalar(path, "SELECT value FROM probe") == "before"
            assert scalar(path, "SELECT max(version_id) FROM goose_db_version") == 0
            assert scalar(path, "SELECT count(*) FROM sqlite_schema WHERE type='table'") == 2
    elif point == "backup.mid":
        assert not list((data / "backups").glob("cv-daily-*"))
    else:
        with closing(sqlite3.connect(database)) as db, db:
            assert db.execute("SELECT count(*) FROM tasks WHERE state='running' AND lease_until>0").fetchone()[0] == 1
            if point == "compaction.before_write":
                assert db.execute("SELECT count(*) FROM conversation_items WHERE kind='compaction'").fetchone()[0] == 0
            # 只拨过本次临时库的两分钟租约；重排、重试走实际的队列。
            db.execute("UPDATE tasks SET lease_until=1 WHERE state='running'")
    del env["CV_FAULT"]
    recovery = subprocess.run(command, env=env, capture_output=True, text=True, timeout=80)
    if recovery.returncode:
        raise RuntimeError(recovery.stdout[-2000:] + recovery.stderr[-2000:])
    if point.startswith("outward."):
        assert scalar(database, "SELECT state FROM outward_actions") == "unknown"
        assert scalar(database, "SELECT state FROM tasks WHERE kind='fault.click'") == "waiting_user"
        assert scalar(database, "SELECT count(*) FROM proposals WHERE kind='outward.unknown' AND status='pending'") == 1
        clicks = directory / "clicks"
        assert (clicks.read_text().count("click") if clicks.exists() else 0) == int(point.endswith("click"))
    elif point == "task.leased":
        assert scalar(database, "SELECT state FROM tasks WHERE kind='fault.probe'") == "done"
    elif point == "agent.tool_started":
        expected = "done" if repeatable else "interrupted"
        assert scalar(database, "SELECT tool_state FROM conversation_items WHERE kind='tool' AND json_extract(details,'$.journal') IS NULL") == expected
        assert scalar(database, "SELECT count(*) FROM proposals") == 0
    elif point == "agent.mid_stream":
        assert scalar(database, "SELECT count(*) FROM conversation_items WHERE kind='event' AND content LIKE '%中断%'") > 0
        assert scalar(database, "SELECT state FROM tasks WHERE kind='agent_turn'") == "done"
    elif point == "compaction.before_write":
        assert scalar(database, "SELECT count(*) FROM conversation_items WHERE kind='compaction' AND json_valid(content)") == 1
    elif point == "memory.purge_mid":
        assert scalar(database, "SELECT purged_at FROM memory_tombstones") > 0
        assert scalar(database, "SELECT count(*) FROM memories WHERE content<>''") == 0
        assert scalar(database, "SELECT count(*) FROM memory_evidence WHERE quote IS NOT NULL") == 0
    elif point == "migration.mid":
        assert scalar(database, "SELECT value FROM probe") == "before"
        assert scalar(database, "SELECT max(version_id) FROM goose_db_version") > 0
    elif point == "backup.mid":
        backups = list((data / "backups").glob("cv-daily-*/app.db"))
        assert len(backups) == 1 and scalar(backups[0], "PRAGMA quick_check") == "ok"


def main():
    with tempfile.TemporaryDirectory(prefix="cv-fault-") as tmp:
        work = Path(tmp)
        worker = work / "worker"
        subprocess.run(["go", "test", "-c", "./cmd/app", "-o", worker], cwd=ROOT, check=True)
        port = work / "model-port"
        server = subprocess.Popen([sys.executable, "-I", ROOT / "scripts/fake-model.py", "0",
                                   work / "requests.jsonl", port])
        failed = []
        try:
            for _ in range(100):
                if port.exists() and port.read_text():
                    break
                time.sleep(0.05)
            model = "http://127.0.0.1:" + port.read_text() + "/v1"
            for point in POINTS:
                try:
                    check(worker, work, model, point)
                    if point == "agent.tool_started":
                        check(worker, work, model, point, repeatable=True)
                    print(f"PASS {point}", flush=True)
                except Exception as error:
                    import traceback
                    traceback.print_exception(error)
                    failed.append(point)
                    print(f"FAIL {point}", flush=True)
        finally:
            server.terminate()
            server.wait()
        return bool(failed)


if __name__ == "__main__":
    sys.exit(main())
