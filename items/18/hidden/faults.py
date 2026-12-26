import random

import trialset

ROLL = random.Random(trialset.seed_of(8587))


def some(low, high):
    return ROLL.randint(low, high)


def at_once(i):
    return f"""        page.wait_for_timeout(FRAME_MS)
        if i == {i}:
            page.evaluate(
                \"\"\"([target, xs]) => xs.forEach((clientX) => document.querySelector(target)
                    .dispatchEvent(new PointerEvent("pointermove", {{ clientX, bubbles: true }})))\"\"\",
                [source if isinstance(source, str) else "#knob", [x0 + 1, x0 + 2]],
            )
        if i in ({i}, {i + 1}):
            continue
"""


FAULTS = {
    "settling ignores running animations": (
        ("if (moving()) touch();", "if (false) touch();"),
        ('a.playState === "running"', 'a.playState === "paused"'),
    ),
    "settling ignores scrolls": (
        ('  addEventListener("scroll", touch, true);\n', ""),
        ('  addEventListener("scroll", touch', '  addEventListener("resize", touch'),
    ),
    "settling ignores changes of the markup": (
        (
            "childList: true, attributes: true, characterData: true",
            "characterData: true",
        ),
        (
            "{ subtree: true, childList: true, attributes: true, characterData: true }",
            "{ childList: true }",
        ),
    ),
    "an animation driven by a scroll holds the wait once scrolled": (
        (
            "Number.isFinite(a.effect?.getComputedTiming().endTime)",
            f"(Number.isFinite(a.effect?.getComputedTiming().endTime) || scrollY > {some(1, 90)})",
        ),
        (
            "    Number.isFinite(a.effect?.getComputedTiming().endTime)",
            f"    (scrollY > {some(100, 250)} || Number.isFinite(a.effect?.getComputedTiming().endTime))",
        ),
    ),
    "a page still moving at the cap reads settled": (
        ("return false;\n  } finally", "return true;\n  } finally"),
        (
            "[QUIET_MS, left, QUIET_LEAST_MS])",
            "[QUIET_MS, left, QUIET_LEAST_MS]) or True",
        ),
    ),
    "the watch never ends the wait early": (
        ("else if (window.__dpQueued &&", "else if (false &&"),
        ("since >= least &&", f"since >= least * {some(900, 1900)} &&"),
    ),
    "the watch never sees anything queued": (
        ("!window.__dpQueued(since + quiet)", "true"),
        ("!window.__dpQueued(since + quiet)", "since > 0"),
    ),
    "a timer is not tracked": (
        (
            "due.set(id, at(ms));\n    return id;\n  };\n  window.setInterval",
            "return id;\n  };\n  window.setInterval",
        ),
        ("[...due.values()].some((t) => t <= until)", "due.size < 0"),
    ),
    "every timer holds the wait, however late": (
        (".some((t) => t <= until)", ".some((t) => t > 0)"),
        (".some((t) => t <= until)", f".some((t) => t <= until + {some(8, 90)}e6)"),
    ),
    "an interval is tracked for its first turn only": (
        ("{ due.set(id, at(ms)); run.apply", "{ due.delete(id); run.apply"),
        (
            "due.set(id, at(ms)); run.apply",
            "due.set(id, at(ms) + 1e6); run.apply",
        ),
    ),
    "a cleared timer still counts": (
        ("{ due.delete(id); clear.call", "{ clear.call"),
        ("window.clearTimeout = window.clearInterval", "window.clearInterval"),
    ),
    "a frame asked for is not tracked": (
        ("    frames.add(id);\n", ""),
        ("frames.size > 0 || ", ""),
    ),
    "an idle callback is not tracked": (
        ("      idles.add(id);\n", ""),
        ("idles.size > 0 || ", ""),
    ),
    "a scheduler task is not tracked": (
        ("held(post(...args))", "post(...args)"),
        ("if (window.scheduler?.postTask)", "if (window.scheduler?.postLater)"),
    ),
    "a fetch is not tracked": (
        (
            "  window.fetch = function (...args) {\n    loads++;",
            "  window.fetch = function (...args) {",
        ),
        ("window.fetch = function", "window.fetched = function"),
    ),
    "a fetch counts as done before its body is read": (
        ("p.then((r) => { bodied.add(r); }", "p.then((r) => { loads--; }"),
        (
            "{ bodied.add(r); }",
            "{ setTimeout(() => { loads--; }, 5); }",
        ),
    ),
    "a body that is read still counts": (
        ("      if (bodied.has(this)) {", "      if (false) {"),
        ('"json", "text"]', '"json"]'),
    ),
    "a request is not tracked": (
        (
            "  XMLHttpRequest.prototype.send = function (...args) {\n    loads++;",
            "  XMLHttpRequest.prototype.send = function (...args) {",
        ),
        ('this.addEventListener("loadend"', 'this.addEventListener("loadstart"'),
    ),
    "a request that throws still counts": (
        ("      loads--;\n      throw e;", "      throw e;"),
        ("      loads--;\n      throw e;", "      loads += 0;\n      throw e;"),
    ),
    "an image that loads is not seen": (
        ("[...document.images].some((i) => !i.complete)", "false"),
        ("(i) => !i.complete", "(i) => i.complete === null"),
    ),
    "a font that loads is not seen": (
        ('document.fonts.status === "loading" || ', ""),
        ('document.fonts.status === "loading"', 'document.fonts.status === "load"'),
    ),
    "a timer given as text does nothing": (
        ("(0, eval)(String(fn))", "undefined"),
        ("(0, eval)(String(fn))", "String(fn)"),
    ),
    "a timer runs without its window": (
        ("due.delete(id); run.apply(window, a);", "due.delete(id); run(...a);"),
        (
            "due.delete(id); run.apply(window, a);",
            "due.delete(id); run.apply(null, a);",
        ),
    ),
    "a covered target is pointed at": (
        ("!el.contains(hit) ? describe(hit) : null", "!el.contains(hit) ? null : null"),
        ('if found["cover"] and not cover_ok:', 'if found["cover"] and cover_ok:'),
    ),
    "a target in a shadow tree reads as covered": (
        ("el.getRootNode().elementFromPoint", "document.elementFromPoint"),
        ("el.getRootNode().elementFromPoint", "el.ownerDocument.elementFromPoint"),
    ),
    "a target's own child covers it": (
        ("hit && hit !== el && !el.contains(hit)", "hit && hit !== el"),
        ("!el.contains(hit) ?", "el.children[0] !== null ?"),
    ),
    "a target with no box is let through": (
        ("if (!at.r.width || !at.r.height)", "if (false)"),
        ("if (!at.r.width || !at.r.height)", "if (at.r.width < 0)"),
    ),
    "a point off the screen is let through": (
        ("if (!seen(at)) return", "if (false) return"),
        ("x < innerWidth && y < innerHeight", "x < innerWidth"),
    ),
    "a target off the screen is not scrolled to": (
        ("if (!seen(at) && scroll)", "if (false)"),
        (
            'el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });',
            "scrollBy(0, 1);",
        ),
    ),
    "a moving target is not waited for": (
        ("while (!still() &&", "while (false &&"),
        ("STILL_FRAMES = 3", "STILL_FRAMES = 0"),
    ),
    "an animation that waits for ever counts as starting": (
        ("a.timeline instanceof DocumentTimeline && ", ""),
        ("a.timeline instanceof DocumentTimeline", "a.timeline"),
    ),
    "a target that never held still reads settled": (
        ('True) and found["still"]', "True)"),
        ("(settle(page) and still)", "settle(page)"),
    ),
    "one unsteady target spoils the next": (
        (
            'page.__dict__.pop("_drive_pointer_still"',
            'page.__dict__.get("_drive_pointer_still"',
        ),
        (
            'still = page.__dict__.pop("_drive_pointer_still", True)',
            'still = getattr(page, "_drive_pointer_still", True)',
        ),
    ),
    "leaving rests too near the edge": (
        ("AUTOSCROLL_BELT_PX = 20", f"AUTOSCROLL_BELT_PX = {some(1, 9)}"),
        ("AUTOSCROLL_BELT_PX])", f"AUTOSCROLL_BELT_PX - {some(11, 19)}])"),
    ),
    "leaving goes to another corner": (
        ("- Math.hypot(ax - cx, ay - cy))[0]", "- Math.hypot(ax - cx, ay - cy))[1]"),
        (
            "Math.hypot(bx - cx, by - cy) - Math.hypot(ax - cx, ay - cy)",
            "Math.hypot(ax - cx, ay - cy) - Math.hypot(bx - cx, by - cy)",
        ),
    ),
    "a press is not held": (
        (
            "    page.mouse.down(button=button)\n    return",
            "    page.mouse.down(button=button)\n    page.mouse.up(button=button)\n    return",
        ),
        ("    page.mouse.down(button=button)\n    return", "    return"),
    ),
    "a click lands twice or not at all": (
        (
            "    page.mouse.down(button=button)\n    page.mouse.up(button=button)",
            "    page.mouse.dblclick(*page._drive_pointer_at)",
        ),
        (
            "    page.mouse.down(button=button)\n    page.mouse.up(button=button)",
            "    page.mouse.down(button=button)",
        ),
    ),
    "a drag takes another number of steps": (
        (
            "round(duration_ms / FRAME_MS))",
            f"round(duration_ms / FRAME_MS) + {some(1, 5)})",
        ),
        (
            "round(duration_ms / FRAME_MS))",
            f"round(duration_ms / FRAME_MS) - {some(1, 5)})",
        ),
    ),
    "a drag rushes": (
        ("        page.wait_for_timeout(FRAME_MS)\n", at_once(some(3, 6))),
        ("        page.wait_for_timeout(FRAME_MS)\n", at_once(some(8, 12))),
    ),
    "a drag told to hold lets go": (
        ("    if not hold:\n", "    if True:\n"),
        ("    if not hold:\n", "    if to is not None:\n"),
    ),
    "a drag stops short": (
        ("x0 + to[0], y0", f"x0 + to[0] - {some(85, 120)}, y0"),
        ("x0 + (x1 - x0) * i / steps", f"x0 + (x1 - x0) * i / steps * 0.{some(1, 3)}"),
    ),
    "a drag to an element ends off its centre": (
        ("_point(page, to, CENTRE,", f"_point(page, to, (0.{some(1, 4)}, 0.5),"),
        ("_point(page, to, CENTRE,", f"_point(page, to, (0.5, 0.{some(6, 9)}),"),
    ),
    "a drop point is scrolled to": (
        ("CENTRE, scroll=False", "CENTRE, scroll=True"),
        ("CENTRE, scroll=False, cover_ok", "CENTRE, cover_ok"),
    ),
    "a wheel turns by another amount": (
        ("page.mouse.wheel(dx, dy)", f"page.mouse.wheel(dx, dy - {some(5, 60)})"),
        ("page.mouse.wheel(dx, dy)", f"page.mouse.wheel(dx + {some(5, 60)}, dy)"),
    ),
    "a wheel turns twice as far": (
        ("page.mouse.wheel(dx, dy)", "page.mouse.wheel(dx * 2, dy)"),
        ("page.mouse.wheel(dx, dy)", "page.mouse.wheel(dx, dy * 2)"),
    ),
    "a wheel that does not turn is let through": (
        ("if not dx and not dy:", "if False:"),
        ("if not dx and not dy:", "if dx and dy:"),
    ),
    "a point outside the box is let through": (
        ("0 <= fx <= 1", f"0 <= fx <= {some(2, 9)}"),
        ("0 <= fx <= 1 and 0 <= fy <= 1", "0 <= fx and 0 <= fy <= 1"),
    ),
    "a point low in the box is missed": (
        ("fy * (r.height - 1)", f"fy * (r.height - {some(4, 9)})"),
        ("fy * (r.height - 1)", f"fy * 0.{some(5, 8)} * (r.height - 1)"),
    ),
    "the pointer rests beside where it is said to": (
        ("return Pointer(x, y,", f"return Pointer(x + {some(3, 30)}, y,"),
        ("return Pointer(x, y,", f"return Pointer(x, y + {some(3, 30)},"),
    ),
    "a missing target is told in other words": (
        ('f"no element matches {target}"', 'f"no element for {target}"'),
        ("no element matches {target}", "nothing matches {target}"),
    ),
    "a click that leaves the page raises": (
        ('if "context was destroyed" not in str(exc):', "if exc:"),
        ("context was destroyed", "context was closed"),
    ),
    "a hover told not to wait waits": (
        (
            "_move(page, *_point(page, target, at))\n    return _resting(page, wait)",
            "_move(page, *_point(page, target, at))\n    return _resting(page)",
        ),
        (
            "def hover(page, target, at=CENTRE, *, wait=True):\n",
            "def hover(page, target, at=CENTRE, *, wait=True):\n    wait = True\n",
        ),
    ),
    "a drag told not to wait waits": (
        (
            "        page.mouse.up()\n    return _resting(page, wait)",
            "        page.mouse.up()\n    return _resting(page)",
        ),
        (
            "    x0, y0 = _point(page, source, at)\n",
            "    x0, y0 = _point(page, source, at)\n    wait = True\n",
        ),
    ),
    "a move that did not wait says something": (
        ("if wait else None)", "if wait else False)"),
        ("if wait else None)", "if wait else True)"),
    ),
    "the quiet window is too short": (
        ("since >= quiet)", f"since >= quiet / {some(9, 20)})"),
        ("since >= quiet)", f"since >= {some(5, 25)})"),
    ),
    "the cover is not named": (
        ("self.cover = cover", "self.cover = None"),
        ('            found["cover"],\n        )', "        )"),
    ),
    "an element is described without its name": (
        ('(el.id ? `#${el.id}` : "")', '""'),
        ("const describe = (el) => el.localName +", 'const describe = (el) => "" +'),
    ),
    "a handle is refused": (
        ("    if not isinstance(target, str):\n        return target\n", ""),
        (
            "    if not isinstance(target, str):\n        return target",
            "    if not target:\n        return target",
        ),
    ),
}
# Faults that go into one driver together: no test fails on two of them (measured, #8587).
GROUPS = (
    (
        "the watch never sees anything queued",
        "a click lands twice or not at all",
        "a point low in the box is missed",
        "a body that is read still counts",
        "a target in a shadow tree reads as covered",
        "a drag told to hold lets go",
        "the cover is not named",
    ),
    (
        "the watch never ends the wait early",
        "the pointer rests beside where it is said to",
        "a move that did not wait says something",
        "a fetch counts as done before its body is read",
        "a target with no box is let through",
        "a drop point is scrolled to",
        "a handle is refused",
    ),
    (
        "a page still moving at the cap reads settled",
        "an element is described without its name",
        "a wheel turns twice as far",
        "a scheduler task is not tracked",
        "an animation that waits for ever counts as starting",
        "a drag to an element ends off its centre",
    ),
    (
        "a moving target is not waited for",
        "settling ignores changes of the markup",
        "every timer holds the wait, however late",
        "a request is not tracked",
        "a point off the screen is let through",
        "a wheel that does not turn is let through",
    ),
    (
        "a target's own child covers it",
        "an animation driven by a scroll holds the wait once scrolled",
        "a fetch is not tracked",
        "an interval is tracked for its first turn only",
        "a request that throws still counts",
        "a target that never held still reads settled",
        "a point outside the box is let through",
    ),
    (
        "settling ignores running animations",
        "a covered target is pointed at",
        "settling ignores scrolls",
        "an image that loads is not seen",
        "one unsteady target spoils the next",
        "a missing target is told in other words",
    ),
    (
        "a timer is not tracked",
        "a target off the screen is not scrolled to",
        "a cleared timer still counts",
        "a font that loads is not seen",
        "leaving goes to another corner",
        "a click that leaves the page raises",
    ),
    (
        "a drag stops short",
        "leaving rests too near the edge",
        "a frame asked for is not tracked",
        "a timer given as text does nothing",
        "a drag takes another number of steps",
        "a hover told not to wait waits",
    ),
    (
        "a press is not held",
        "a wheel turns by another amount",
        "an idle callback is not tracked",
        "a timer runs without its window",
        "a drag rushes",
        "a drag told not to wait waits",
    ),
    ("the quiet window is too short",),
)
ONLY = {
    "the quiet window is too short": "Hover.test_a_tooltip_shown_after_a_delay_is_waited_for"
}
ALONE = {
    "a cleared timer still counts": "Watched.test_a_cleared_timer_holds_nothing",
    "a request is not tracked": "Watched.test_a_request_in_flight_holds_it",
    "a drag to an element ends off its centre": "Drag.test_a_drag_to_an_element_ends_on_its_centre",
    "a timer runs without its window": "Watched.test_a_timer_runs_with_the_window_as_this",
    "a target in a shadow tree reads as covered": "Refusals.test_a_target_in_a_shadow_tree_is_not_covered_by_its_host",
    "a hover told not to wait waits": "Settle.test_a_hover_told_not_to_wait_leaves_the_page_unsettled_and_says_so_732",
}
WAY = 0 if trialset.SET == "repair" else 1


def edit(name):
    return FAULTS[name][WAY]


def plant(text, names):
    for name in names:
        find, put = edit(name)
        if text.count(find) != 1:
            raise ValueError(
                f"{name}: the driver holds {find!r} {text.count(find)} times"
            )
        text = text.replace(find, put)
    return text
