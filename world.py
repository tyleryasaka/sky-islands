"""Game state for Sky Islands.

This module has no Anki imports so it can be tested on its own. The world is a
plain dict that is saved as JSON. Every change goes through a function here, so
the rules (costs, valid tiles, unlock order) are enforced in one place.
"""

import json
import os
import re
import tempfile
import time

WORLD_VERSION = 2
RESOURCE_KEYS = ("timber", "stone", "crystal")


# --------------------------------------------------------------------------
# Rules
# --------------------------------------------------------------------------

def load_rules(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def island_def(rules, island_id):
    for isl in rules["islands"]:
        if isl["id"] == island_id:
            return isl
    return None


def tile_exists(isl, i, j):
    shape = isl["shape"]
    if not (0 <= i < len(shape)):
        return False
    row = shape[i]
    return 0 <= j < len(row) and row[j] == "#"


# --------------------------------------------------------------------------
# World creation, loading and saving
# --------------------------------------------------------------------------

def new_world():
    now = int(time.time())
    return {
        "version": WORLD_VERSION,
        "name": "",
        "created": now,
        "last_active": now,
        "resources": {k: 0 for k in RESOURCE_KEYS},
        "stats": {"answers": 0, "new_cards": 0},
        "unlocked": [0],
        "buildings": [],
        "next_id": 1,
        "gist_id": "",
        "flags": {},
        "interiors": {},
        "animals": [],
    }


def _merge_defaults(world):
    """Fill in any keys missing from an older or partial save."""
    base = new_world()
    for key, value in base.items():
        if key not in world:
            world[key] = value
    for k in RESOURCE_KEYS:
        world["resources"].setdefault(k, 0)
    world["stats"].setdefault("answers", 0)
    world["stats"].setdefault("new_cards", 0)
    if not isinstance(world.get("interiors"), dict):
        world["interiors"] = {}
    if not isinstance(world.get("animals"), list):
        world["animals"] = []
    if 0 not in world["unlocked"]:
        world["unlocked"].insert(0, 0)
    return world


def safe_profile_name(name):
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", name or "default").strip("_")
    return cleaned or "default"


def world_path(user_files_dir, profile_name):
    return os.path.join(user_files_dir, "world-%s.json" % safe_profile_name(profile_name))


def load_world(path):
    if not os.path.exists(path):
        return new_world()
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise ValueError("world file is not an object")
        return _merge_defaults(data)
    except (OSError, ValueError):
        # Keep the unreadable file for inspection instead of overwriting it.
        backup = path + ".broken-%d" % int(time.time())
        try:
            os.replace(path, backup)
        except OSError:
            pass
        return new_world()


def save_world(path, world):
    """Write atomically so a crash mid-write can't corrupt the save."""
    folder = os.path.dirname(path)
    os.makedirs(folder, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".world-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(world, f, indent=1)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


# --------------------------------------------------------------------------
# Resources
# --------------------------------------------------------------------------

def can_afford(world, cost):
    res = world["resources"]
    return all(res.get(k, 0) >= v for k, v in (cost or {}).items())


def _add(world, amounts, sign=1):
    for k, v in (amounts or {}).items():
        world["resources"][k] = world["resources"].get(k, 0) + sign * v


def grant_answer(world, rules, is_new_card):
    """Called once per answer button press. Returns what was gained."""
    gains = dict(rules["rewards"]["per_answer"])
    if is_new_card:
        for k, v in rules["rewards"]["new_card_bonus"].items():
            gains[k] = gains.get(k, 0) + v
    _add(world, gains)
    world["stats"]["answers"] += 1
    if is_new_card:
        world["stats"]["new_cards"] += 1
    world["last_active"] = int(time.time())
    return gains


# --------------------------------------------------------------------------
# Actions (each returns (ok, message))
# --------------------------------------------------------------------------

def _missing_text(world, rules, cost):
    names = rules.get("resources", {})
    parts = []
    for k, v in cost.items():
        have = world["resources"].get(k, 0)
        if have < v:
            label = names.get(k, {}).get("name", k).lower()
            parts.append("%d more %s" % (v - have, label))
    return "You need " + " and ".join(parts) + "."


def build(world, rules, btype, island_id, i, j):
    spec = rules["buildings"].get(btype)
    if spec is None:
        return False, "Unknown building."
    if island_id not in world["unlocked"]:
        return False, "That island isn't unlocked yet."
    isl = island_def(rules, island_id)
    if isl is None or not tile_exists(isl, i, j):
        return False, "That spot isn't on the island."
    for b in world["buildings"]:
        if b["island"] == island_id and b["i"] == i and b["j"] == j:
            return False, "Something is already built there."
    if not spec.get("walkable"):
        living = len(animals_at(world, {"island": island_id}))
        if living and island_free_count(world, rules, island_id) - 1 < living:
            return False, "Leave a free spot for each animal that lives on %s." % isl["name"]
    cost = spec["cost"]
    if not can_afford(world, cost):
        return False, _missing_text(world, rules, cost)
    _add(world, cost, sign=-1)
    world["buildings"].append({
        "id": world["next_id"], "type": btype, "island": island_id, "i": i, "j": j,
    })
    world["next_id"] += 1
    return True, "Built %s." % spec["name"].lower()


def remove(world, rules, building_id):
    for idx, b in enumerate(world["buildings"]):
        if b["id"] == building_id:
            spec = rules["buildings"].get(b["type"])
            if spec:
                _add(world, spec["cost"])  # full refund: nothing is ever lost
            inside = world["interiors"].pop(str(building_id), None) or {}
            for item in inside.get("items", []) + inside.get("rugs", []):
                fspec = rules.get("furniture", {}).get(item.get("type"))
                if fspec:
                    _add(world, fspec["cost"])
            moved = []
            for a in world["animals"]:
                if a["home"].get("room") == building_id:
                    a["home"] = {"island": b["island"]}
                    moved.append(a["name"])
            del world["buildings"][idx]
            name = spec["name"].lower() if spec else "building"
            msg = "Removed %s. Materials returned." % name
            if moved:
                msg += " %s moved outside." % _join_names(moved)
            return True, msg
    return False, "That building is already gone."


def _join_names(names):
    if len(names) == 1:
        return names[0]
    return ", ".join(names[:-1]) + " and " + names[-1]


def next_locked_island(world, rules):
    for isl in sorted(rules["islands"], key=lambda x: x["id"]):
        if isl["id"] not in world["unlocked"]:
            return isl
    return None


def unlock_island(world, rules, island_id):
    nxt = next_locked_island(world, rules)
    if nxt is None:
        return False, "Every island is already unlocked."
    if nxt["id"] != island_id:
        return False, "Islands unlock in order. %s is next." % nxt["name"]
    cost = nxt["cost"] or {}
    if not can_afford(world, cost):
        return False, _missing_text(world, rules, cost)
    _add(world, cost, sign=-1)
    world["unlocked"].append(island_id)
    return True, "%s rose from the clouds." % nxt["name"]


# --------------------------------------------------------------------------
# What gets shared with your friend
# --------------------------------------------------------------------------

SHARE_FORMAT = "sky-islands/1"


def public_snapshot(world, fallback_name):
    return {
        "format": SHARE_FORMAT,
        "name": world.get("name") or fallback_name,
        "updated": int(time.time()),
        "last_active": world["last_active"],
        "resources": dict(world["resources"]),
        "stats": dict(world["stats"]),
        "unlocked": list(world["unlocked"]),
        "buildings": [
            {"id": b["id"], "type": b["type"], "island": b["island"], "i": b["i"], "j": b["j"]}
            for b in world["buildings"]
        ],
        "interiors": json.loads(json.dumps(world.get("interiors", {}))),
        "animals": [dict(a, home=dict(a["home"])) for a in world.get("animals", [])],
    }


# --------------------------------------------------------------------------
# Rooms: furniture inside buildings
# --------------------------------------------------------------------------

def find_building(world, building_id):
    for b in world["buildings"]:
        if b["id"] == building_id:
            return b
    return None


def room_def(rules, btype):
    return rules.get("rooms", {}).get(btype)


def footprint(size, rot):
    """Size is [length, depth]; turning swaps which grid axis each runs along."""
    sx, sy = size
    return (sy, sx) if rot else (sx, sy)


def tiles_of(i, j, size, rot):
    la, lb = footprint(size, rot)
    return {(i + a, j + b) for a in range(la) for b in range(lb)}


def room_tiles(room):
    w, d = room["size"]
    return {(i, j) for i in range(w) for j in range(d)}


def fixture_tiles(room):
    f = room.get("fixture")
    return tiles_of(f["i"], f["j"], f["size"], f.get("rot", 0)) if f else set()


def interior(world, building_id, create=False):
    key = str(building_id)
    inside = world["interiors"].get(key)
    if inside is None:
        inside = {"items": [], "rugs": []}
        if create:
            world["interiors"][key] = inside
    inside.setdefault("items", [])
    inside.setdefault("rugs", [])
    return inside


def _blocking_item_tiles(rules, inside):
    out = set()
    for it in inside["items"]:
        spec = rules["furniture"].get(it["type"])
        if spec and not spec.get("walkable"):
            out |= tiles_of(it["i"], it["j"], spec["size"], it.get("rot", 0))
    return out


def room_free_count(world, rules, building_id):
    b = find_building(world, building_id)
    room = room_def(rules, b["type"]) if b else None
    if not room:
        return 0
    inside = interior(world, building_id)
    blocked = fixture_tiles(room) | _blocking_item_tiles(rules, inside)
    return len(room_tiles(room) - blocked)


def place_item(world, rules, building_id, ftype, i, j, rot):
    b = find_building(world, building_id)
    if b is None:
        return False, "That building is gone."
    room = room_def(rules, b["type"])
    if room is None:
        return False, "You can't go inside that building."
    spec = rules.get("furniture", {}).get(ftype)
    if spec is None:
        return False, "Unknown furniture."
    rot = 1 if rot else 0
    tiles = tiles_of(i, j, spec["size"], rot)
    if not tiles <= room_tiles(room):
        return False, "That doesn't fit there."
    if tiles & fixture_tiles(room):
        return False, "The %s is in the way." % room["fixture"]["name"].lower()
    inside = interior(world, building_id)
    layer = "rugs" if spec.get("layer") == "rug" else "items"
    for other in inside[layer]:
        ospec = rules["furniture"].get(other["type"])
        if ospec and tiles & tiles_of(other["i"], other["j"], ospec["size"], other.get("rot", 0)):
            return False, "A rug is already there." if layer == "rugs" else "Something is already there."
    if layer == "items" and not spec.get("walkable"):
        living = len(animals_at(world, {"room": building_id}))
        if living and room_free_count(world, rules, building_id) - len(tiles) < living:
            return False, "Leave a free spot for each animal that lives here."
    if not can_afford(world, spec["cost"]):
        return False, _missing_text(world, rules, spec["cost"])
    _add(world, spec["cost"], sign=-1)
    inside = interior(world, building_id, create=True)
    inside[layer].append({"id": world["next_id"], "type": ftype, "i": i, "j": j, "rot": rot})
    world["next_id"] += 1
    return True, "Placed %s." % spec["name"].lower()


def remove_item(world, rules, building_id, item_id):
    inside = interior(world, building_id)
    for layer in ("items", "rugs"):
        for idx, it in enumerate(inside[layer]):
            if it["id"] == item_id:
                spec = rules["furniture"].get(it["type"])
                if spec:
                    _add(world, spec["cost"])
                del inside[layer][idx]
                name = spec["name"].lower() if spec else "item"
                return True, "Removed %s. Materials returned." % name
    return False, "That's already gone."


# --------------------------------------------------------------------------
# Animals
# --------------------------------------------------------------------------

def clean_name(name, rules):
    name = re.sub(r"[\x00-\x1f\x7f]", "", str(name or ""))
    name = re.sub(r"\s+", " ", name).strip()
    return name[: rules.get("max_name_length", 20)]


def animals_at(world, home):
    if "room" in home:
        return [a for a in world["animals"] if a["home"].get("room") == home["room"]]
    return [a for a in world["animals"] if a["home"].get("island") == home.get("island")]


def island_free_count(world, rules, island_id):
    isl = island_def(rules, island_id)
    if isl is None:
        return 0
    tiles = {(i, j) for i, row in enumerate(isl["shape"]) for j, c in enumerate(row) if c == "#"}
    for b in world["buildings"]:
        spec = rules["buildings"].get(b["type"], {})
        if b["island"] == island_id and not spec.get("walkable"):
            tiles.discard((b["i"], b["j"]))
    return len(tiles)


def _parse_home(home):
    if not isinstance(home, dict):
        return None
    try:
        if "room" in home:
            return {"room": int(home["room"])}
        if "island" in home:
            return {"island": int(home["island"])}
    except (TypeError, ValueError):
        return None
    return None


def _check_home(world, rules, home, exclude_id=None):
    """Returns (ok, message, place_name)."""
    if home is None:
        return False, "Pick a place for them to live.", ""
    if "room" in home:
        b = find_building(world, home["room"])
        room = room_def(rules, b["type"]) if b else None
        if room is None:
            return False, "That room isn't there anymore.", ""
        cap, free = room["animal_cap"], room_free_count(world, rules, home["room"])
        place = "This " + room["name"].lower()
    else:
        if home["island"] not in world["unlocked"]:
            return False, "That island isn't unlocked yet.", ""
        isl = island_def(rules, home["island"])
        cap, free = rules.get("island_animal_cap", 4), island_free_count(world, rules, home["island"])
        place = isl["name"]
    living = [a for a in animals_at(world, home) if a["id"] != exclude_id]
    if len(living) >= cap:
        return False, "%s already has %d animals, which is the most it can hold." % (place, cap), place
    if free < len(living) + 1:
        return False, "There's no free floor left for another animal to roam.", place
    return True, "", place


def adopt(world, rules, atype, name, home):
    spec = rules.get("animals", {}).get(atype)
    if spec is None:
        return False, "Unknown animal."
    home = _parse_home(home)
    ok, msg, _ = _check_home(world, rules, home)
    if not ok:
        return False, msg
    if not can_afford(world, spec["cost"]):
        return False, _missing_text(world, rules, spec["cost"])
    name = clean_name(name, rules)
    if not name:
        taken = {a["name"] for a in world["animals"]}
        pool = [n for n in rules.get("pet_names", ["Pip"]) if n not in taken] or ["Pip"]
        name = pool[len(world["animals"]) % len(pool)]
    _add(world, spec["cost"], sign=-1)
    world["animals"].append({"id": world["next_id"], "type": atype, "name": name, "home": home})
    world["next_id"] += 1
    return True, "Welcome home, %s." % name


def _find_animal(world, animal_id):
    for a in world["animals"]:
        if a["id"] == animal_id:
            return a
    return None


def rename_animal(world, rules, animal_id, name):
    a = _find_animal(world, animal_id)
    if a is None:
        return False, "That animal isn't here anymore."
    name = clean_name(name, rules)
    if not name:
        return False, "Give them a name first."
    a["name"] = name
    return True, "Renamed to %s." % name


def move_animal(world, rules, animal_id, home):
    a = _find_animal(world, animal_id)
    if a is None:
        return False, "That animal isn't here anymore."
    home = _parse_home(home)
    if home == a["home"]:
        return True, "%s already lives there." % a["name"]
    ok, msg, place = _check_home(world, rules, home, exclude_id=animal_id)
    if not ok:
        return False, msg
    a["home"] = home
    return True, "%s moved in." % a["name"]


def release_animal(world, rules, animal_id):
    for idx, a in enumerate(world["animals"]):
        if a["id"] == animal_id:
            spec = rules.get("animals", {}).get(a["type"])
            if spec:
                _add(world, spec["cost"])
            del world["animals"][idx]
            return True, "Said goodbye to %s. Materials returned." % a["name"]
    return False, "That animal isn't here anymore."
