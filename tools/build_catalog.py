#!/usr/bin/env python3
"""Build the single catalog.json consumed by the Android standalone host.

Mirrors HostApi.CreateAsync in the upstream v1.5.0 Windows host (data -> catalog),
so the ported Svelte UI sees the same shapes as the desktop build.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "src/ui/src/lib/standalone/catalog.json"

CLEAN = re.compile(r"<[@$][^>]*>|</>")
NO_SECOND = {"独行", "调和", "协防干员"}
PEOPLE_SECOND = {"精准", "坚守", "助力", "不屈", "聚合", "奥术"}


def load(name):
    with open(DATA / name, encoding="utf-8") as f:
        return json.load(f)


def clean(text):
    return CLEAN.sub("", text or "")


def operation_income_sources(operators, equipment):
    pattern = re.compile(r"(之后每回合开始时|下回合)额外获得(\d+)资金")
    sources = []

    def add(name, trigger, normal, elite):
        a, b = pattern.search(normal), pattern.search(elite)
        if a and b:
            sources.append({
                "name": name,
                "trigger": trigger,
                "kind": "once" if a.group(1) == "下回合" else "each",
                "amount": int(a.group(2)),
                "eliteAmount": int(b.group(2)),
            })

    for e in equipment:
        add(e["name"], "equipment", clean(e["normal"]["effectDescription"]), clean(e["elite"]["effectDescription"]))
    for o in operators:
        normal = "".join(clean(t["traitDescription"]) for t in o["normal"]["traits"] if "<售出时>" in t["traitDescription"])
        elite = "".join(clean(t["traitDescription"]) for t in o["elite"]["traits"] if "<售出时>" in t["traitDescription"])
        add(o["name"], "sell", normal, elite)
    return sources


def covenant_thresholds(c):
    core = c["bondType"] == "SEASON"
    basic = c.get("activateCount") or (3 if core else 2)
    if c["name"] in NO_SECOND:
        return [basic]
    if core:
        return [basic, 6]
    if c["name"] in PEOPLE_SECOND:
        return [basic, 3]
    return [basic]


def boss_rounds(routes, boss_id):
    allowed = lambda k: bool(re.fullmatch(r"mode_single_[0-9]+", k)) or (k.startswith("mode_multi_") and not k.endswith("_funny"))
    boss_ids = routes.get("bossIds", {})
    rounds = set()
    for mode, battle_rounds in routes.get("battles", {}).items():
        if not allowed(mode):
            continue
        for round_no, battles in battle_rounds.items():
            if any(b.get("bossId") and boss_ids.get(b["bossId"]) == boss_id for b in battles):
                rounds.add(int(round_no))
    return sorted(rounds)


def main():
    operators = load("operators.json")["operators"]
    covenant_file = load("covenants.json")
    covenants = covenant_file["covenants"]
    equipment = load("equipment.json")["equipment"]
    strategies = load("strategies.json")["strategies"]
    ids = load("covenant_ids.json")
    bosses = load("bosses.json")["bosses"]
    enemy_types = load("enemy_types.json")["types"]
    maps = load("garrison_maps.json")["maps"]
    routes = load("garrison_routes.json")
    categories = load("equipment_categories.json")["categories"]
    effects = load("covenant_effects.json")["covenants"]
    extra = load("codex_extra.json")

    for e in equipment:
        e["categories"] = categories.get(e["name"]) or ["其他"]

    def variants(vs):
        return [{"id": v["specialEnemyId"], "name": v["enemyName"], "weight": v["weight"]} for v in vs]

    catalog = {
        "maps": [{"id": m["id"], "name": m["name"]} for m in sorted(maps, key=lambda m: m["id"])],
        "enemies": load("enemies.json"),
        "bounties": load("bounties.json"),
        "incomeSources": operation_income_sources(operators, equipment),
        "covenants": [
            {
                "id": ids[c["name"]],
                "name": c["name"],
                "kind": "core" if c["bondType"] == "SEASON" else "extra",
                "hasLayers": bool(c.get("hasLayers")),
                "thresholds": covenant_thresholds(c),
                "effects": [{"condition": clean(x["condition"]), "text": clean(x["text"])} for x in effects.get(c["name"], [])],
            }
            for c in covenants
        ],
        "operators": [
            {
                "name": o["name"],
                "tier": o["tier"],
                "obtain": o.get("obtain"),
                "diy": bool(o.get("diy")),
                "core": [ids[x] for x in o["coreCovenants"]],
                "extra": [ids[x] for x in o["additionalCovenants"]],
                "normal": [{"type": t["traitType"], "text": clean(t["traitDescription"])} for t in o["normal"]["traits"]],
                "elite": [{"type": t["traitType"], "text": clean(t["traitDescription"])} for t in o["elite"]["traits"]],
            }
            for o in operators
        ],
        "equipment": [
            {
                "name": e["name"],
                "tier": e["tier"],
                "categories": e["categories"],
                "normal": clean(e["normal"]["effectDescription"]),
                "elite": clean(e["elite"]["effectDescription"]),
            }
            for e in equipment
        ],
        "bosses": [
            {
                "id": b["enemyId"],
                "name": b["name"],
                "routeRounds": boss_rounds(routes, b["enemyId"]),
                "abilities": [clean(a) for a in b["abilityList"]],
            }
            for b in bosses
        ],
        "enemyTypes": [
            {
                "code": t["typeCode"],
                "name": t["typeName"],
                "firstHalf": variants(t["firstHalfVariants"]),
                "secondHalf": variants(t["secondHalfVariants"]),
            }
            for t in enemy_types.values()
        ],
        "strategies": [
            {"id": s["id"], "name": s["name"], "initiator": s["initiator"], "description": clean(s["description"])}
            for s in strategies
        ],
        "enemyBuffs": load("enemy_buffs.json"),
    }

    # codex_extra.json supplies the enriched per-entry fields (skills, modules, skins, hp, ...)
    for category, key in (("equipment", "name"), ("operators", "name"), ("bosses", "id")):
        for entry in catalog[category]:
            fields = extra.get(category, {}).get(entry[key])
            if fields:
                entry.update(fields)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{OUT} -> {OUT.stat().st_size/1024:.0f} KiB")
    for key in ("covenants", "operators", "equipment", "bosses", "enemyTypes", "strategies", "enemies", "bounties"):
        print(f"  {key}: {len(catalog[key])}")


if __name__ == "__main__":
    main()
