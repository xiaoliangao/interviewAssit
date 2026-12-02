#!/usr/bin/env python3
"""从 BOSS 直聘公开的选项表生成前端用的城市、行业、公司规模、职位类别（web/src/data/boss.json）。

目标页的城市、行业、规模和方向名称照 BOSS 的叫法选，采集回来的岗位用的也是这套词，打分时对得上。
城市要和 internal/browser/boss/city_codes.json 一致（采集只认那张表里的城市），不一致就报错退出。
用法：python3 -I scripts/boss-taxonomy.py
"""
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
BASE = "https://www.zhipin.com/wapi/zpCommon/data/"


def fetch(name):
    raw = subprocess.run(["curl", "-sS", "--max-time", "20", "-A", "Mozilla/5.0", BASE + name + ".json"],
                         check=True, capture_output=True).stdout
    data = json.loads(raw)
    if data.get("code") != 0:
        sys.exit(f"{name}.json 返回 {data.get('code')}：{data.get('message')}")
    return data["zpData"]


def names(nodes):
    return [n["name"] for n in nodes or []]


city = fetch("city")
cities = [{"name": "热门城市", "items": names(city["hotCityList"])}]
cities += [{"name": p["name"], "items": names(p["subLevelModelList"])} for p in city["cityList"]]
codes = json.loads((ROOT / "internal/browser/boss/city_codes.json").read_text())
listed = {c for g in cities for c in g["items"]}
if listed != set(codes):
    sys.exit(f"城市表和 city_codes.json 不一致：多 {sorted(listed - set(codes))[:5]}，少 {sorted(set(codes) - listed)[:5]}")

out = {
    "cities": cities,
    "industries": [{"name": g["name"], "items": names(g["subLevelModelList"])} for g in fetch("industry")],
    "scales": names(fetch("scale")),
    "positions": [
        {"name": g["name"], "groups": [{"name": s["name"], "items": names(s["subLevelModelList"])}
                                        for s in g["subLevelModelList"] or []]}
        for g in fetch("position")
    ],
}
path = ROOT / "web/src/data/boss.json"
path.parent.mkdir(exist_ok=True)
path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"写入 {path.relative_to(ROOT)}：城市 {len(listed)}，行业 {sum(len(g['items']) for g in out['industries'])}，"
      f"规模 {len(out['scales'])}，职位 {sum(len(s['items']) for g in out['positions'] for s in g['groups'])}")
