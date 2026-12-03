"""Docker 中运行的 data-agent 客户端 A，只使用合成测试数据。"""
import base64
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, "/data-agent/tools")
import nebula_memory
import nebula_team

origin = os.environ["TEST_ORIGIN"]
state = Path("/state")
token_file = state / "token"
work = state / "business"
record = work / ".data-agent"
marker = "DockerTeamPhaseTwoSignal"


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def command(tool, *args, failure=None):
    result = subprocess.run(
        [sys.executable, "-B", "-X", "utf8", "/data-agent/tools/" + tool + ".py", *args],
        capture_output=True, encoding="utf-8", timeout=45,
    )
    if failure:
        assert result.returncode and failure in result.stdout + result.stderr, (result.stdout, result.stderr)
        return
    assert result.returncode == 0, (result.stdout, result.stderr)
    return json.loads(result.stdout)


def indexed(tool, *args, **kwargs):
    return command(tool, "--index", str(state / "index.json"), *args,
                   "--work-directory", str(work), **kwargs)


def deliver(task_id, **kwargs):
    return indexed("knowledge_memory_capture", "delivered", "--kind", "calculation",
                   "--task-id", task_id, **kwargs)


def accept_fixture(task_id):
    result = indexed("knowledge_memory_capture", "precheck", "--task-id", task_id)
    row, = result["rows"]
    if not row["decision"]:
        choice = state / "fixture-decision.json"
        write_json(choice, [{"candidate": row["concept_key"], "action": "new",
                             "reason": "独立合成验收样本，使用唯一测试概念。",
                             "confirmation_ref": "Docker 合成测试夹具"}])
        indexed("knowledge_memory_capture", "decide-comparison", "--task-id", task_id, "--input", str(choice))


def make_task(task_id, large=False):
    task = record / "calculations" / task_id
    task.mkdir(parents=True, exist_ok=True)
    files = {
        "result.md": ("# 合成交付\n- 状态：已自检，未独立审核。\n" + marker + "\n").encode(),
        "query.sql": b"select count(*) as synthetic_count from synthetic_events;\n",
        "events.csv": b"event,day\nstart,2026-12-01\nend,2026-12-01\n",
    }
    if large:
        files["events.csv"] = b"x" * (8 * 1024 * 1024 + 1)
    for name, data in files.items():
        (task / name).write_bytes(data)
    write_json(task / "memory-candidates.json", {"items": [{
        "concept_key": task_id + "-demo", "scope": "Docker验收",
        "definition": marker + " 合成事件按 UTC 日期统计。" + task_id, "evidence_refs": list(files)
    }]})
    return files


def run():
    os.umask(0o077)
    mode = sys.argv[1]
    if mode == "online":
        nebula_team.read_token = lambda ref: token_file.read_text() if token_file.exists() else None
        nebula_team.write_token = lambda ref, token: token_file.write_text(token)
        identity = nebula_team.import_connection(Path("/fixture/access.nebula"), fetch=nebula_memory._get_json,
                                                 trust_origin=origin)
        assert identity["client_type"] == "data-agent"
    os.environ.update(NEBULA_TEAM_URL=origin, NEBULA_TEAM_TOKEN=token_file.read_text())
    if mode == "revoked":
        try:
            urlopen(Request(origin + "/api/team/identity", headers={"Authorization": "Bearer " + token_file.read_text()}), timeout=10)
        except HTTPError as error:
            assert error.code == 401, error.code
        else:
            raise AssertionError("撤销后身份查询仍然成功")
        result = subprocess.run([sys.executable, "/data-agent/tools/nebula_memory.py", "--index", str(state / "index.json"),
                                 "check-binding", "--work-directory", str(work)], capture_output=True)
        assert result.returncode != 0
        print(json.dumps({"identity_http": 401, "check_binding_exit": result.returncode}))
        return
    if mode == "offline":
        args = [sys.executable, "/data-agent/tools/knowledge_memory_capture.py", "--index", str(state / "index.json"),
                "delivered", "--work-directory", str(work), "--kind", "calculation", "--task-id", "DockerSmall"]
        attempt = subprocess.run(args, capture_output=True, encoding="utf-8", timeout=45)
        if attempt.returncode:
            assert any(fragment in attempt.stderr for fragment in ("无法", "不可用", "失败", "网络")), attempt.stderr
            print(json.dumps({"offline_attempt_exit": attempt.returncode}))
        else:
            result = json.loads(attempt.stdout)
            assert result["receipt_id"] == (state / "receipt").read_text() and result.get("sync_note"), result
            print(json.dumps({"offline_cached_status": result["status"], "sync_note": result["sync_note"]}))
        return
    if mode == "retry":
        receipt = deliver("DockerSmall")
        view = indexed("knowledge_memory_capture", "view-task", "--kind", "calculation", "--task-id", "DockerSmall")
        previous = (state / "receipt").read_text()
        assert receipt["receipt_id"] == view["receipt"]["receipt_id"] == previous
        print(json.dumps({"receipt_id": previous, "sync_status": view["sync_status"]}))
        return
    assert mode == "online"
    choices = command("project_index", "--index", str(state / "index.json"), "--list-team-projects")
    assert len(choices["projects"]) == 1 and choices["server_url"] == origin
    project = choices["projects"][0]
    scope = ["--workspace", project["workspace_id"], "--project-id", project["project_id"]]
    for directory in ("analysis-runs", "thread-registry"):
        (record / directory).mkdir(parents=True, exist_ok=True)
    for name in ("AGENTS.md", "request.md", "role-registry.json"):
        (record / name).write_text("{}" if name.endswith(".json") else "合成项目", encoding="utf-8")
    assert indexed("project_index", *scope)["status"] == "connected"
    binding = indexed("nebula_memory", "check-binding")
    profile_input = state / "profile.json"
    write_json(profile_input, {"title": "DockerProjectProfile", "text": "合成验收项目画像", "enabled": True})
    if not (state / "profile-done").exists():
        command("nebula_memory", "team", "submit-profile", "--layer", "project", *scope, "--input", str(profile_input))
        (state / "profile-done").touch()
    files = make_task("DockerSmall")
    accept_fixture("DockerSmall")
    first = deliver("DockerSmall")
    assert first["status"] == "published", first
    (state / "receipt").write_text(first["receipt_id"])
    search = indexed("nebula_memory", "search", "--query", marker)
    entry = next(row for row in search["hits"] if marker in json.dumps(row, ensure_ascii=False))
    source = indexed("nebula_memory", "source", "--path", entry["path"])
    verified = {}
    for item in source["files"]:
        name = Path(item["name"]).name
        data = base64.b64decode(item["base64"], validate=True)
        assert data == files[name] and len(data) == item["size"]
        assert hashlib.sha256(data).hexdigest() == item["sha256"]
        verified[name] = len(data)
    assert set(verified) == set(files), verified
    make_task("DockerLarge", large=True)
    accept_fixture("DockerLarge")
    deliver("DockerLarge", failure="8 MiB")
    print(json.dumps({"scope": binding["scope"], "receipt_id": first["receipt_id"], "entry_id": entry["path"],
                      "archived_bytes": verified, "sum_bytes": sum(verified.values()), "oversize_rejected": True}))


if __name__ == "__main__":
    run()
