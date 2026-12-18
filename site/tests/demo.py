"""Run with Python Playwright against a local Vite server. All API traffic is simulated.
This file covers technical mode; tests/simple.py covers the simple start screen."""
import hashlib
import os
import re
from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("BASE_URL", "http://127.0.0.1:5198/")
ready = {"ok": True, "enabled": True, "sandbox": {"available": True}, "approvalVersion": 1}
posts = []
errors = []


def api(route):
    req = route.request
    if req.method == "GET":
        if req.url.endswith("/sandbox-status"):
            return route.fulfill(json=ready if chat else {"ok": False}, status=200 if chat else 503)
        if req.url.endswith("/sandbox-luxor"):
            return route.fulfill(json={"available": luxor})
    if req.method == "POST":
        posts.append(req.post_data_json)
        if req.url.endswith("/sandbox-luxor"):
            if success:
                return route.fulfill(json={"stdout": "639", "receipt": {
                    "code": "PKT-TEST", "sha256": hashlib.sha256(b"{}").hexdigest(), "evidence": "{}",
                }})
            return route.fulfill(status=429, json={"error": "run_quota_exhausted"})
        if req.url.endswith("/sandbox-chat"):
            return route.fulfill(json={"reply": "Fixture response."})
    raise AssertionError(req.url)


def check_width():
    assert page.locator(".demo-start").evaluate("(e) => e.scrollWidth <= e.clientWidth + 1")


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL") or None, headless=True)
    page = browser.new_page(viewport={"width": 1280, "height": 830}, reduced_motion="reduce")
    page.set_default_timeout(5000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    # These flows test the technical view; the visitor's choice is kept in localStorage.
    page.add_init_script("localStorage.setItem('isypocket:view-mode', 'technical')")
    page.route("**/api/**", api)
    page.route("https://fonts.*/*", lambda route: route.abort())
    chat, luxor, success = False, True, False
    page.goto(BASE + "?lang=en#sandbox-vivo", wait_until="networkidle")
    routes = page.locator(".demo-routes")
    expect(routes).to_contain_text("Chat paused")
    expect(routes.locator("[data-state=paused]")).to_be_visible()
    expect(routes).to_contain_text("Live")
    expect(page.locator(".live-notice")).to_contain_text("no return date yet")
    routes.get_by_text("Chat with the agent").click()
    expect(page.locator("#sandbox-chat").get_by_text("Retry connection")).to_be_visible()
    expect(page.locator(".sandbox-composer")).to_be_hidden()
    page.get_by_text("Watch replay").click()
    for label in ["Show plan", "Show approvals", "Show recorded result"]:
        page.get_by_role("button", name=label).click()
    expect(page.get_by_text("The sum is 639.", exact=False)).to_be_visible()
    with page.expect_download() as download:
        page.get_by_text("Download recorded evidence").click()
    digest = hashlib.sha256(download.value.path().read_bytes()).hexdigest()
    expect(page.locator("#sandbox-recording")).to_contain_text(digest)
    page.set_viewport_size({"width": 375, "height": 812})
    page.get_by_text("Español").click()
    expect(page).to_have_url(re.compile(r"lang=es#sandbox-recording$"))
    expect(page.locator("#sandbox-recording")).to_contain_text("La suma es 639")
    check_width()
    page.get_by_text("Volver a las opciones").click()
    routes.get_by_text("Empezar por iMessage").click()
    expect(page.locator("#imessage")).to_contain_text("vinculado")
    expect(page.get_by_text("Copiar START")).to_be_visible()
    check_width()
    page.get_by_text("Volver a las opciones").click()
    routes.get_by_text("Ejecutar Python en Luxor").click()
    expect(page.locator("#sandbox-luxor")).to_contain_text("from math import isqrt")
    check_width()
    assert posts == []
    page.get_by_text("Aprobar y ejecutar (1×)").click()
    expect(page.get_by_role("alert")).to_contain_text("Se agotó")
    assert len(posts) == 1 and posts[0]["approve"] and posts[0]["action"] == "first-20-primes"
    luxor = False
    page.goto(BASE + "?lang=en#sandbox-luxor", wait_until="networkidle")
    expect(page.get_by_text("Luxor is unavailable.", exact=False)).to_be_visible()
    expect(page.get_by_text("Approve and run (1×)")).to_be_hidden()
    page.get_by_text("Watch replay").click()
    expect(page.get_by_text("Show plan")).to_be_visible()
    assert len(posts) == 1
    routes.get_by_text("Chat with the agent").click()
    chat = True
    page.locator("#sandbox-chat").get_by_text("Retry connection").click()
    page.get_by_role("textbox", name="Message for the agent").fill("Test request")
    page.get_by_role("button", name="Send", exact=True).click()
    expect(page.get_by_text("Fixture response.")).to_be_visible()
    check_width()
    assert len(posts) == 2 and posts[1]["message"] == "Test request"
    luxor = success = True
    routes.get_by_text("Run Python on Luxor").click()
    page.locator("#sandbox-luxor").get_by_text("Retry connection").click()
    page.get_by_text("Approve and run (1×)").click()
    expect(page.get_by_text("Live output from Luxor")).to_be_visible()
    expect(page.get_by_text("Download Luxor evidence")).to_be_visible()
    assert len(posts) == 3 and posts[0]["id"] != posts[2]["id"]
    check_width()
    page.add_init_script("""
        const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type, ...rest) {
          return type.startsWith('webgl') ? null : get.call(this, type, ...rest);
        };
    """)
    page.goto(BASE + "?lang=es#sandbox-recording", wait_until="networkidle")
    expect(page.locator(".scene-preview")).to_be_visible()
    expect(page.get_by_text("Ver plan", exact=True)).to_be_visible()
    assert not errors, errors

    # Visitor language when no ?lang is given, and a demo is open without choosing.
    # A new visitor starts in simple mode, on the first template; ?modo=tecnico opens Luxor.
    for locale, heading, picker in [("es-MX", "O pruébalo de otra forma", "¿Qué quieres crear?"),
                                    ("en-GB", "Or try it another way", "What do you want to make?"),
                                    ("fr-FR", "Or try it another way", "What do you want to make?")]:
        visitor = browser.new_page(locale=locale, viewport={"width": 1280, "height": 830})
        visitor.route("**/api/**", api)
        visitor.route("https://fonts.*/*", lambda route: route.abort())
        visitor.goto(BASE, wait_until="networkidle")
        expect(visitor.locator(".demo-routes h2")).to_have_text(heading)
        expect(visitor.locator(".template-picker h2")).to_have_text(picker)
        expect(visitor.locator("#plantilla-tareas")).to_be_visible()
        visitor.goto(BASE + "?modo=tecnico", wait_until="networkidle")
        expect(visitor.locator(".demo-routes h2")).to_have_text("Empieza aquí" if locale == "es-MX" else "Start here")
        expect(visitor.locator("#sandbox-luxor")).to_be_visible()
        visitor.close()

    # The approved script keeps its lines even if a translator or style collapses whitespace.
    luxor, success = True, True
    page.goto(BASE + "?lang=en", wait_until="networkidle")
    block = page.locator("#sandbox-luxor .script-block")
    expect(block.locator(".script-line")).to_have_count(11)
    page.add_style_tag(content="pre, code, span { white-space: normal !important; }")
    tops = block.locator(".script-line").evaluate_all("(lines) => new Set(lines.map((l) => l.getBoundingClientRect().top)).size")
    assert tops == 11, tops
    assert block.get_attribute("translate") == "no"

    # More ready-to-run examples: each sends only its catalogue id.
    page.get_by_role("button", name="Fibonacci and the golden ratio").click()
    expect(block).to_contain_text("fibonacci.py")
    page.get_by_text("Approve and run (1×)").click()
    expect(page.get_by_text("Live output from Luxor")).to_be_visible()
    assert posts[-1]["action"] == "fibonacci", posts[-1]
    page.get_by_text("Try another example").click()
    page.get_by_role("button", name="Hash a receipt").click()
    expect(block).to_contain_text("hashlib")
    browser.close()
    print("Demo OK: offline chat, replay SHA-256, ES/EN, visitor language, iMessage, Luxor examples, consent and quota, chat recovery, script lines")
