"""Sky Islands: a cozy floating-island builder that grows as you study in Anki.

Every answer button press earns timber and stone. The first answer on a new
card also earns a sky crystal. Your world is one per Anki profile and starts
empty the day you install, no matter how much you've studied before.
"""

import json
import os
import re
import time

from aqt import gui_hooks, mw
from aqt.qt import QAction, QApplication, Qt, QTimer, QVBoxLayout, QWidget
from aqt.utils import restoreGeom, saveGeom, tooltip
from aqt.webview import AnkiWebView

from . import gist_sync
from . import world as W

ADDON_DIR = os.path.dirname(os.path.abspath(__file__))
USER_FILES = os.path.join(ADDON_DIR, "user_files")
WEB_DIR = os.path.join(ADDON_DIR, "web")
CARD_TYPE_NEW = 0

MAX_FRIENDS = 5
PUSH_DELAY_AFTER_REVIEWS_MS = 2 * 60 * 1000  # batch up a study session
PUSH_DELAY_AFTER_BUILD_MS = 4 * 1000
CLOSE_PUSH_TIMEOUT_S = 4


def _read(name):
    with open(os.path.join(WEB_DIR, name), "r", encoding="utf-8") as f:
        return f.read()


def _clean_code(text):
    """Accept a bare gist id or a pasted gist URL."""
    text = (text or "").strip().rstrip("/")
    if "/" in text:
        text = text.split("/")[-1]
    return re.sub(r"[^A-Za-z0-9]", "", text)


class SkyWindow(QWidget):
    def __init__(self, ctl):
        super().__init__(mw, Qt.WindowType.Window)
        self.ctl = ctl
        self.ready = False
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose)
        self.setWindowTitle("Sky Islands")
        self.setMinimumSize(900, 620)
        self.resize(1180, 780)
        restoreGeom(self, "skyIslandsWindow")

        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        self.web = AnkiWebView(parent=self)
        layout.addWidget(self.web)
        self.web.set_bridge_command(self._on_bridge, self)

        html = ctl.page_html()
        try:
            self.web.stdHtml(html, css=[], js=[], context=self, default_css=False)
        except TypeError:  # older Anki without default_css
            self.web.stdHtml(html, css=[], js=[], context=self)

    def _on_bridge(self, cmd):
        return self.ctl.handle_bridge(self, cmd)

    def send(self, fn, payload):
        if self.ready:
            self.web.eval("window.SkyGame && SkyGame.%s(%s);" % (fn, json.dumps(payload)))

    def closeEvent(self, event):
        saveGeom(self, "skyIslandsWindow")
        self.ctl.window_closed(self)
        try:
            self.web.cleanup()
        except Exception:
            pass
        super().closeEvent(event)


class Controller:
    def __init__(self):
        self.rules = W.load_rules(os.path.join(WEB_DIR, "rules.json"))
        self.world = None
        self.path = None
        self.window = None
        self.dirty = False
        self.pushing = False
        self.push_again = False
        self.fetching = set()
        self.sync = {"state": "idle", "text": "", "last_push": 0}
        self.friends = {}  # code -> {"ok", "world", "error", "fetchedAt"}
        self.pending_new = set()
        self.timer = QTimer(mw)
        self.timer.setSingleShot(True)
        self.timer.timeout.connect(lambda: self.push())

    # ---------------------------------------------------------------- config
    def conf(self):
        return mw.addonManager.getConfig(__name__) or {}

    def token(self):
        return (self.conf().get("github_token") or "").strip()

    def friend_codes(self):
        """Up to MAX_FRIENDS codes. Version 1 stored a single "friend_code"; it's folded in here."""
        conf = self.conf()
        raw = conf.get("friend_codes")
        codes = [_clean_code(c) for c in raw] if isinstance(raw, list) else []
        old = _clean_code(conf.get("friend_code"))
        if old:
            codes.insert(0, old)
        out = []
        mine = self.world.get("gist_id") if self.world else ""
        for c in codes:
            if c and c not in out and c != mine:
                out.append(c)
        return out[:MAX_FRIENDS]

    def migrate_config(self):
        conf = self.conf()
        if _clean_code(conf.get("friend_code")) or not isinstance(conf.get("friend_codes"), list):
            conf["friend_codes"] = self.friend_codes()
            conf["friend_code"] = ""
            mw.addonManager.writeConfig(__name__, conf)

    # --------------------------------------------------------------- profile
    def profile_opened(self):
        self.path = W.world_path(USER_FILES, mw.pm.name)
        self.world = W.load_world(self.path)
        self.dirty = False
        self.friends = {}
        self.migrate_config()
        self.sync = {"state": "idle", "text": "", "last_push": 0}
        if self.token():
            self.request_push(15 * 1000)

    def profile_closing(self):
        if self.window:
            self.window.close()
        if self.world is None:
            return
        self.timer.stop()
        self.save()
        token = self.token()
        if self.dirty and token and not self.pushing:
            try:
                snap = W.public_snapshot(self.world, mw.pm.name)
                gid = gist_sync.push_world(token, self.world.get("gist_id"), snap,
                                           timeout=CLOSE_PUSH_TIMEOUT_S)
                if gid != self.world.get("gist_id"):
                    self.world["gist_id"] = gid
                    self.save()
            except Exception:
                pass  # it'll push next time Anki opens
        self.world = None

    def save(self):
        if self.world is not None and self.path:
            W.save_world(self.path, self.world)

    # --------------------------------------------------------------- reviews
    def will_answer(self, ease_tuple, reviewer, card):
        try:
            if card.type == CARD_TYPE_NEW:
                self.pending_new.add(card.id)
        except Exception:
            pass
        return ease_tuple

    def did_answer(self, reviewer, card, ease):
        if self.world is None:
            return
        is_new = card.id in self.pending_new
        self.pending_new.discard(card.id)
        gains = W.grant_answer(self.world, self.rules, is_new)
        self.save()
        self.dirty = True
        self.request_push(PUSH_DELAY_AFTER_REVIEWS_MS)
        if self.window:
            self.window.send("onGain", {"gains": gains, "isNew": is_new, "world": self.world})

    # ---------------------------------------------------------------- window
    def open_window(self):
        if self.world is None:
            tooltip("Open a profile first.")
            return
        if self.window:
            self.window.showNormal()
            self.window.raise_()
            self.window.activateWindow()
            return
        self.window = SkyWindow(self)
        self.window.show()

    def window_closed(self, win):
        if self.window is win:
            self.window = None
        if self.dirty:
            self.request_push(PUSH_DELAY_AFTER_BUILD_MS)

    def page_html(self):
        return "<style>%s</style>%s<script>%s</script>" % (
            _read("style.css"), _read("body.html"), _read("game.js"))

    def settings_payload(self):
        return {
            "name": self.world.get("name", "") if self.world else "",
            "profile": mw.pm.name or "",
            "hasToken": bool(self.token()),
            "myCode": self.world.get("gist_id", "") if self.world else "",
            "friendCodes": self.friend_codes(),
            "maxFriends": MAX_FRIENDS,
        }

    # ---------------------------------------------------------------- bridge
    def handle_bridge(self, win, cmd):
        if not cmd.startswith("sky:"):
            return None
        name, _, arg = cmd[4:].partition(":")
        try:
            payload = json.loads(arg) if arg else {}
        except ValueError:
            payload = {}
        if self.world is None:
            return json.dumps({"ok": False, "msg": "No profile is open."})

        if name == "init":
            win.ready = True
            for code in self.friend_codes():
                if code not in self.friends:
                    self.fetch_friend(code)
            return json.dumps({
                "rules": self.rules, "world": self.world,
                "settings": self.settings_payload(), "sync": self.sync,
                "friends": self.friends_payload(),
            })

        action = ACTIONS.get(name)
        if action:
            try:
                ok, msg = action(self.world, self.rules, payload)
            except (TypeError, ValueError, KeyError):
                ok, msg = False, "That didn't work. Try again."
            if ok:
                self.world["last_active"] = int(time.time())
                self.save()
                self.dirty = True
                self.request_push(PUSH_DELAY_AFTER_BUILD_MS)
            return json.dumps({"ok": ok, "msg": msg, "world": self.world})

        if name == "settings":
            return json.dumps(self.save_settings(payload))

        if name == "syncNow":
            self.push(force=True)
            for code in self.friend_codes():
                self.fetch_friend(code)
            return json.dumps({"ok": True})

        if name == "fetchFriend":
            code = _clean_code(payload.get("code"))
            for c in ([code] if code else self.friend_codes()):
                if c in self.friend_codes():
                    self.fetch_friend(c)
            return json.dumps({"ok": True})

        if name == "copy":
            QApplication.clipboard().setText(str(payload.get("text", "")))
            return json.dumps({"ok": True})

        if name == "dismissWelcome":
            self.world.setdefault("flags", {})["welcome_dismissed"] = True
            self.save()
            return json.dumps({"ok": True})

        return json.dumps({"ok": False, "msg": "Unknown command."})

    def save_settings(self, payload):
        conf = self.conf()
        name = str(payload.get("name", "")).strip()[:40]
        if name != self.world.get("name", ""):
            self.world["name"] = name
            self.save()
            self.dirty = True
        token = str(payload.get("token", "")).strip()
        if token:
            conf["github_token"] = token
        if payload.get("clearToken"):
            conf["github_token"] = ""
        raw = payload.get("friendCodes")
        if not isinstance(raw, list):
            raw = [payload.get("friendCode", "")]  # tolerate the old single-code page
        mine = self.world.get("gist_id", "")
        codes = []
        for c in raw:
            c = _clean_code(c)
            if c and c not in codes and c != mine:
                codes.append(c)
        codes = codes[:MAX_FRIENDS]
        conf["friend_codes"] = codes
        conf["friend_code"] = ""
        mw.addonManager.writeConfig(__name__, conf)
        for c in list(self.friends):
            if c not in codes:
                del self.friends[c]
        for c in codes:
            if c not in self.friends:
                self.fetch_friend(c)
        if self.token() and (self.dirty or not self.world.get("gist_id")):
            self.push(force=True)
        elif not self.token():
            self.set_sync("offline", "Add a GitHub token to share your sky.")
        return {"ok": True, "settings": self.settings_payload()}

    # ------------------------------------------------------------------ sync
    def set_sync(self, state, text):
        self.sync["state"] = state
        self.sync["text"] = text
        if self.window:
            self.window.send("onSync", self.sync)

    def request_push(self, delay_ms):
        if not self.timer.isActive() or self.timer.remainingTime() > delay_ms:
            self.timer.start(delay_ms)

    def push(self, force=False):
        token = self.token()
        if self.world is None:
            return
        if not token:
            self.set_sync("offline", "Add a GitHub token to share your sky.")
            return
        if not (self.dirty or force or not self.world.get("gist_id")):
            return
        if self.pushing:
            self.push_again = True
            return
        self.pushing = True
        self.dirty = False
        world_ref, path_ref = self.world, self.path
        snap = W.public_snapshot(world_ref, mw.pm.name)
        gid = world_ref.get("gist_id", "")
        self.set_sync("syncing", "Saving your sky")

        def task():
            return gist_sync.push_world(token, gid, snap)

        def done(fut):
            self.pushing = False
            try:
                new_id = fut.result()
            except Exception as e:
                if world_ref is self.world:
                    self.dirty = True
                self.set_sync("error", str(e))
            else:
                if new_id != world_ref.get("gist_id"):
                    world_ref["gist_id"] = new_id
                    W.save_world(path_ref, world_ref)
                self.sync["last_push"] = int(time.time())
                self.set_sync("ok", "Saved")
                if self.window and world_ref is self.world:
                    self.window.send("onSettings", self.settings_payload())
            if self.push_again:
                self.push_again = False
                self.push()

        mw.taskman.run_in_background(task, done)

    def friends_payload(self):
        return [dict(self.friends.get(c) or {}, code=c) for c in self.friend_codes()]

    def fetch_friend(self, code):
        if not code or code in self.fetching:
            return
        self.fetching.add(code)
        token = self.token() or None
        previous = (self.friends.get(code) or {}).get("world")

        def task():
            return gist_sync.fetch_world(code, token)

        def done(fut):
            self.fetching.discard(code)
            try:
                data = fut.result()
                result = {"ok": True, "world": data, "fetchedAt": int(time.time())}
            except Exception as e:
                result = {"ok": False, "error": str(e), "world": previous}
            if code in self.friend_codes():
                self.friends[code] = result
                if self.window:
                    self.window.send("onFriend", dict(result, code=code))

        mw.taskman.run_in_background(task, done)


def _i(p, key, default=-1):
    return int(p.get(key, default))


ACTIONS = {
    "build": lambda w, r, p: W.build(w, r, str(p.get("type")), _i(p, "island"), _i(p, "i"), _i(p, "j")),
    "remove": lambda w, r, p: W.remove(w, r, _i(p, "id")),
    "unlock": lambda w, r, p: W.unlock_island(w, r, _i(p, "island")),
    "placeItem": lambda w, r, p: W.place_item(w, r, _i(p, "building"), str(p.get("type")),
                                              _i(p, "i"), _i(p, "j"), _i(p, "rot", 0)),
    "removeItem": lambda w, r, p: W.remove_item(w, r, _i(p, "building"), _i(p, "id")),
    "adopt": lambda w, r, p: W.adopt(w, r, str(p.get("type")), p.get("name", ""), p.get("home")),
    "renameAnimal": lambda w, r, p: W.rename_animal(w, r, _i(p, "id"), p.get("name", "")),
    "moveAnimal": lambda w, r, p: W.move_animal(w, r, _i(p, "id"), p.get("home")),
    "releaseAnimal": lambda w, r, p: W.release_animal(w, r, _i(p, "id")),
}


controller = Controller()

gui_hooks.profile_did_open.append(controller.profile_opened)
gui_hooks.profile_will_close.append(controller.profile_closing)
gui_hooks.reviewer_will_answer_card.append(controller.will_answer)
gui_hooks.reviewer_did_answer_card.append(controller.did_answer)

_action = QAction("Sky Islands", mw)
_action.triggered.connect(controller.open_window)
mw.form.menuTools.addAction(_action)


def _add_toolbar_link(links, toolbar):
    """A little floating island in Anki's top bar, next to Decks, Add, Browse..."""
    try:
        icon = _read("toolbar_icon.svg").strip()
        toolbar.link_handlers["sky_islands"] = controller.open_window
        links.append(
            '<a class="hitem" tabindex="-1" aria-label="Sky Islands" title="Sky Islands" '
            'id="sky_islands" href="#" onclick="return pycmd(\'sky_islands\')">%s</a>' % icon)
    except Exception:
        # Older Anki: fall back to a plain text link
        try:
            links.append(toolbar.create_link("sky_islands", "Sky Islands", controller.open_window,
                                             tip="Sky Islands", id="sky_islands"))
        except Exception:
            pass


if hasattr(gui_hooks, "top_toolbar_did_init_links"):
    gui_hooks.top_toolbar_did_init_links.append(_add_toolbar_link)
