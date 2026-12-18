"""Simple mode and starter templates. Python Playwright against a local Vite server; all API traffic is simulated.
Simple mode only hides detail: every write still waits for the visitor's one-time approval."""
import hashlib
import os
import pathlib
import re
import time
from playwright.sync_api import expect, sync_playwright

BASE = os.getenv("BASE_URL", "http://127.0.0.1:5198/")
HTML = ("<!doctype html><html><head><meta charset=utf-8></head><body><h1>Tareas de hoy</h1>"
        "<script>fetch('https://example.com').catch(()=>{})</script></body></html>")
state = {"chat": False}
posts = []
errors = []


def api(route):
    req = route.request
    if req.method == "GET" and req.url.endswith("/sandbox-status"):
        if not state["chat"]:
            return route.fulfill(status=503, json={"ok": False})
        return route.fulfill(json={"ok": True, "enabled": True, "sandbox": {"available": True}, "approvalVersion": 1})
    if req.method == "GET" and req.url.endswith("/sandbox-luxor"):
        return route.fulfill(json={"available": True})
    body = req.post_data_json
    posts.append(body)
    if req.url.endswith("/sandbox-luxor"):
        return route.fulfill(json={"stdout": "639", "receipt": {
            "code": "PKT-SIMPLE", "sha256": hashlib.sha256(b"{}").hexdigest(), "evidence": "{}"}})
    if body.get("operation") == "decision":
        return route.fulfill(json={"reply": "Listo, creé index.html.",
                                   "files": [{"name": "index.html", "type": "file", "size": len(HTML)}],
                                   "trace": [{"tool": "write", "path": "index.html", "ok": True}],
                                   "receipt": {"code": "PKT-CHAT", "sha256": hashlib.sha256(HTML.encode()).hexdigest(),
                                               "evidence": "{}"}})
    if body.get("operation") == "file":
        return route.fulfill(json={"path": "index.html", "content": HTML, "truncated": False})
    return route.fulfill(json={"reply": "Voy a crear index.html.", "approval": {
        "id": "a1", "expiresAt": int(time.time() * 1000) + 90_000,
        "action": {"tool": "write", "path": "index.html", "content": HTML}}})


def check_width(page):
    assert page.locator(".demo-start").evaluate("(e) => e.scrollWidth <= e.clientWidth + 1")


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL") or None, headless=True)
    context = browser.new_context(viewport={"width": 1280, "height": 860}, locale="es-MX", reduced_motion="reduce")
    page = context.new_page()
    page.set_default_timeout(5000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.route("**/api/**", api)
    page.route("https://fonts.*/*", lambda route: route.abort())

    # A new visitor lands on the template picker, with the first template open.
    page.goto(BASE, wait_until="networkidle")
    picker = page.locator(".template-picker")
    expect(picker.locator("li")).to_have_count(4)
    expect(page.get_by_role("button", name="Modo técnico", exact=True)).to_have_attribute("aria-pressed", "false")
    panel = page.locator("#plantilla-tareas")
    expect(panel).to_be_visible()
    expect(panel).to_contain_text("El agente en vivo está en pausa")
    # v6: a clear notice says the live agent is paused, with no made-up date, and how you'll know it's back.
    notice = page.locator(".live-notice")
    expect(notice).to_have_attribute("data-state", "paused")
    expect(notice).to_contain_text("Aún no tiene fecha de regreso")
    expect(notice).to_contain_text("cada 15 segundos")
    expect(panel.get_by_text("Pedirle al agente que la haga")).to_have_count(0)
    frame = panel.locator(".app-preview iframe")
    assert frame.get_attribute("sandbox") == "allow-scripts"
    assert "Content-Security-Policy" in frame.get_attribute("srcdoc")
    expect(panel.frame_locator("iframe").locator("button").first).to_be_visible()
    # Technical words stay out of the start screen.
    start = page.locator(".demo-start").inner_text()
    for word in ["SHA-256", "bwrap", "Bubblewrap", "stdout"]:
        assert word not in start, word
    check_width(page)

    # Paused chat: a saved replay walks through the same approval step, all in the browser.
    panel.get_by_role("button", name="Ver al agente hacerla").click()
    expect(panel.locator(".app-placeholder")).to_contain_text("Aquí aparece tu app cuando le des permiso.")
    expect(panel.locator(".app-preview")).to_have_count(0)
    expect(panel.locator(".replay-approval")).to_contain_text("¿Le das permiso? Solo vale para esta vez.")
    expect(panel.locator(".app-changes")).to_have_count(0)
    panel.locator(".replay-approval").get_by_role("button", name="Aprobar (1×)").click()
    expect(panel.get_by_text("Listo, creé index.html.", exact=False)).to_be_visible()
    expect(panel.frame_locator("iframe").locator("h1")).to_have_text("Mis tareas")

    # Change chips: each change shows what it adds and waits for one approval.
    frame = panel.locator(".app-preview iframe")
    panel.get_by_role("button", name="Hazla azul").click()
    change = panel.locator(".app-change-approval")
    expect(change).to_contain_text("Cambiar el color principal a azul.")
    assert "#2563eb" not in frame.get_attribute("srcdoc")
    change.get_by_role("button", name="Aprobar (1×)").click()
    expect(frame).to_have_attribute("srcdoc", re.compile("--accent:#2563eb"))
    expect(panel.get_by_role("button", name="Hazla azul")).to_be_disabled()
    color = panel.frame_locator("iframe").locator("form button").evaluate("(b) => getComputedStyle(b).backgroundColor")
    assert color == "rgb(37, 99, 235)", color
    panel.get_by_role("button", name="Modo oscuro").click()
    panel.locator(".app-change-approval").get_by_role("button", name="Aprobar (1×)").click()
    panel.get_by_role("button", name="Letra más grande").click()
    panel.locator(".app-change-approval").get_by_role("button", name="Rechazar").click()
    expect(panel.locator(".app-change-approval")).to_have_count(0)
    assert "--size:19px" not in frame.get_attribute("srcdoc") and "--bg:#121614" in frame.get_attribute("srcdoc")

    # Download: the file keeps the no-network policy and the approved changes.
    with page.expect_download() as info:
        panel.get_by_role("button", name="Descargar mi app").click()
    download = info.value
    assert download.suggested_filename == "una-lista-de-tareas.html", download.suggested_filename
    saved = pathlib.Path(download.path()).read_text()
    assert "Content-Security-Policy" in saved and "--accent:#2563eb" in saved and "--bg:#121614" in saved
    panel.get_by_role("button", name="Quitar cambios").click()
    expect(frame).not_to_have_attribute("srcdoc", re.compile("data-change"))
    assert posts == [], posts

    # Every template has a working example.
    for name, anchor in [("Una página para mi negocio", "negocio"), ("Dividir la cuenta", "cuenta"),
                         ("Una invitación a mi fiesta", "invitacion")]:
        picker.get_by_text(name).click()
        shown = page.locator(f"#plantilla-{anchor}")
        expect(shown).to_be_visible()
        expect(shown.frame_locator("iframe").locator("body")).not_to_be_empty()

    # Saying no in the replay creates nothing, and you can start over.
    shown.get_by_role("button", name="Ver al agente hacerla").click()
    shown.locator(".replay-approval").get_by_role("button", name="Rechazar").click()
    expect(shown.locator(".app-placeholder")).to_contain_text("No se creó nada")
    shown.get_by_role("button", name="Empezar otra vez").click()
    expect(shown.frame_locator("iframe").locator("body")).not_to_be_empty()
    assert posts == [], posts

    # Luxor in simple mode: approval first, the receipt sits behind "Ver el comprobante".
    page.get_by_text("Probar un ejemplo en vivo").click()
    luxor = page.locator("#sandbox-luxor")
    expect(luxor).to_be_visible()
    assert posts == []
    luxor.get_by_text("Aprobar y ejecutar (1×)").click()
    expect(luxor.get_by_text("Esto respondió la computadora", exact=False)).to_be_visible()
    receipt = luxor.locator("details.tech-details").first
    expect(receipt.locator("summary")).to_have_text("Ver el comprobante")
    expect(luxor.get_by_text("PKT-SIMPLE")).to_be_hidden()
    receipt.locator("summary").click()
    expect(luxor.get_by_text("PKT-SIMPLE")).to_be_visible()
    assert len(posts) == 1 and posts[0]["approve"]

    # The agent comes back while the page is open: the notice says so, without a reload.
    state["chat"] = True
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(notice).to_have_attribute("data-state", "back")
    expect(notice).to_contain_text("El agente en vivo volvió")
    notice.get_by_role("button", name="Cerrar aviso").click()
    expect(page.locator(".live-notice")).to_have_count(0)

    # Live chat: a template sends its prompt; the write still waits for one approval.
    page.goto(BASE + "?lang=es#plantilla-tareas", wait_until="networkidle")
    page.get_by_role("button", name="Pedirle al agente que la haga").click()
    approval = page.locator(".sandbox-approval")
    expect(approval).to_be_visible()
    expect(approval).to_contain_text("¿Le das permiso? Solo vale para esta vez.")
    expect(approval).to_contain_text("Tareas de hoy")
    assert "Escribe solo index.html" in posts[-1]["message"], posts[-1]
    expect(page.locator(".chat-bubble.user").last).not_to_contain_text("Escribe solo index.html")
    assert not any(p.get("operation") == "decision" for p in posts)
    approval.locator(".fire-btn").click()
    preview = page.locator(".workspace-preview iframe")
    expect(preview).to_be_visible()
    assert preview.get_attribute("sandbox") == "allow-scripts"
    assert "connect-src" not in preview.get_attribute("srcdoc") and "default-src 'none'" in preview.get_attribute("srcdoc")
    expect(page.get_by_text("PKT-CHAT")).to_be_hidden()
    page.get_by_text("Ver el comprobante").first.click()
    expect(page.get_by_text("PKT-CHAT")).to_be_visible()
    expect(page.locator(".workspace-preview").get_by_role("button", name="Descargar mi app")).to_be_visible()

    # Live change chip: becomes a request to the agent, which still asks before writing.
    decisions = sum(1 for p in posts if p.get("operation") == "decision")
    page.locator(".workspace-preview").get_by_role("button", name="Hazla azul").click()
    expect(page.locator(".sandbox-approval")).to_be_visible()
    assert posts[-1]["message"].startswith("Cambia index.html:") and "#2563eb" in posts[-1]["message"], posts[-1]
    expect(page.locator(".chat-bubble.user").last).to_have_text("Hazla azul")
    assert sum(1 for p in posts if p.get("operation") == "decision") == decisions

    # The mode toggle sticks across visits; ?modo and technical links win.
    page.get_by_role("button", name="Modo técnico", exact=True).click()
    expect(page.locator(".demo-routes h2")).to_have_text("Empieza aquí")
    page.reload(wait_until="networkidle")
    expect(page.get_by_role("button", name="Modo técnico", exact=True)).to_have_attribute("aria-pressed", "true")
    page.goto(BASE + "?modo=simple", wait_until="networkidle")
    expect(page.locator(".template-picker")).to_be_visible()
    expect(page.locator(".demo-routes h2")).to_have_text("O pruébalo de otra forma")
    fresh = browser.new_page(locale="en-US", viewport={"width": 390, "height": 844})
    fresh.route("**/api/**", api)
    fresh.route("https://fonts.*/*", lambda route: route.abort())
    fresh.goto(BASE + "#api", wait_until="networkidle")
    expect(fresh.get_by_role("button", name="Technical mode", exact=True)).to_have_attribute("aria-pressed", "true")
    fresh.goto(BASE + "?modo=simple&lang=en", wait_until="networkidle")
    expect(fresh.locator(".template-picker h2")).to_have_text("What do you want to make?")
    expect(fresh.locator("#plantilla-tareas")).to_contain_text("Before it creates the file, the agent asks for your OK.")
    expect(fresh.locator(".live-notice")).to_have_count(0)  # live from the start: nothing to say
    check_width(fresh)
    fresh.close()

    assert not errors, errors
    browser.close()
    print("Simple OK: template picker, 4 sandboxed examples, CSP, paused replay with approve/reject, change chips, "
          "download with CSP, live change chip, Luxor receipt behind details, "
          "template prompt + one-time approval, mode toggle, ?modo and #api links, paused/back live notice")
