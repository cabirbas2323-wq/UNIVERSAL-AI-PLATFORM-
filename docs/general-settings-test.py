"""Disposable dev server only. Usage: python general-settings-test.py PORT CHROMIUM_PATH"""
import sys
from playwright.sync_api import sync_playwright, expect

origin = "http://127.0.0.1:" + str(int(sys.argv[1]))
with sync_playwright() as api:
    browser = api.chromium.launch(executable_path=sys.argv[2], args=["--no-sandbox"])
    print("Chromium", browser.version)
    page = browser.new_page(viewport={"width":1600,"height":900})
    page.set_default_timeout(12000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda req: requests.append((req.method, req.url)))
    page.context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(origin+"/") else route.abort())
    page.goto(origin+"/")
    page.locator("#settings").press("Enter")
    expect(page.locator("#screen")).to_be_focused()
    assert not page.locator("#navigation").is_visible()
    assert page.evaluate('''[...document.querySelectorAll('#console-panel input, #console-panel select, #console-panel textarea, #screen select')].every(i=>i.labels.length>0)''')
    search=page.locator("#pref-search")
    initial=len(requests)
    for query, target in [("cihaz","peer-title"),("İZİN","prompt-title"),("gorunum","theme-choice"),("token","identity-title"),("ortam","context-title")]:
        search.fill(query)
        search.press("Enter")
        expect(page.locator("#"+target)).to_be_focused()
        assert page.evaluate("""() => {
          const el=document.activeElement,r=el.getBoundingClientRect();
          return r.top>=0 && r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
            && parseFloat(getComputedStyle(el).outlineWidth)>=2
        }"""),target
    search.fill("hiçböylebirşeyyok")
    expect(page.locator("#pref-match")).to_contain_text("Eşleşme yok")
    search.press("Escape")
    expect(page.locator("#pref-results button")).to_have_count(8)
    assert len(requests)==initial
    print("PASS labelled inputs, keyboard search in Turkish, focus visibility, no search request")
    for theme in ["dark","light","auto","light"]:
        page.select_option("#theme-choice",theme)
        expect(page.locator("#theme-notice")).to_have_text("Bu tarayıcıda kaydedildi")
        page.reload()
        page.click("#settings")
        expect(page.locator("#theme-notice")).to_have_text("Bu tarayıcıda kayıtlı")
        expect(page.locator("#theme-choice")).to_have_value(theme)
        assert page.evaluate('document.body.classList.contains("light")')==(theme=="light")
        for size in [320,390,768,1024,1600]:
            page.set_viewport_size({"width":size,"height":900})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"),(theme,size)
            assert page.evaluate("""[...document.querySelectorAll('#pref-results button,#auth-mode,#connect,#theme-choice')].every(el=>el.offsetHeight>=40 && el.scrollWidth<=el.clientWidth+1)"""),(theme,size)
    print("PASS all three themes survive reload; no document overflow or clipped index from 320 to 1600")
    page.select_option("#auth-mode","bearer")
    page.fill("#token","invalid")
    page.click("#connect")
    expect(page.locator("#status")).to_contain_text("başarısız")
    assert page.input_value("#token")==""
    page.screenshot(path="settings-error.png")
    page.select_option("#auth-mode","dev")
    page.click("#connect")
    expect(page.locator("#identity-detail")).to_contain_text("user_owner")
    page.fill("#workspace-name","Yerel deneme")
    page.click("#create-workspace")
    expect(page.locator("#create-room")).to_be_enabled()
    page.fill("#room-name","Taslak")
    page.click("#create-room")
    expect(page.locator("#start")).to_be_enabled()
    page.fill("#session-label","Güvenli iptal denemesi")
    before=len(requests)
    dialogs=[]
    def dismiss(dialog):
        dialogs.append(dialog.type)
        dialog.dismiss()
    page.once("dialog",dismiss)
    page.click("#start")
    assert dialogs==["confirm"] and len(requests)==before
    page.click("#disconnect")
    expect(page.locator("#navigation")).to_be_hidden()
    page.reload()
    page.click("#settings")
    expect(page.locator("#identity-detail")).to_have_text("Bağlı kimlik yok.")
    assert not page.input_value("#token")
    page.click("#connect")
    expect(page.locator("#workspace")).to_contain_text("Yerel deneme")
    page.select_option("#workspace",label="Yerel deneme")
    expect(page.locator("#workspace option:checked")).to_contain_text("Yerel deneme")
    expect(page.locator("#room option:checked")).to_contain_text("Taslak")
    assert page.evaluate("""async()=>{const db=await new Promise((r,j)=>{const op=indexedDB.open('uap-appearance');op.onsuccess=()=>r(op.result);op.onerror=j});
      const items=await new Promise(r=>{const op=db.transaction('preferences').objectStore('preferences').getAll();op.onsuccess=()=>r(op.result)});
      db.close();return JSON.stringify(items)==='["light"]' && localStorage.length===0 && sessionStorage.length===0}""")
    print("PASS invalid key cleared, cancelled real process action before dispatch, identity reset, SQLite scope readback, preference store only theme")
    page.add_init_script("Object.defineProperty(window,'indexedDB',{get(){throw new Error('unavailable')}})")
    page.goto(origin+"/#settings")
    page.reload()
    page.select_option("#theme-choice","dark")
    expect(page.locator("#theme-notice")).to_contain_text("Kaydedilemedi")
    page.emulate_media(forced_colors="active")
    search.focus()
    search.press("Tab")
    assert page.evaluate("parseFloat(getComputedStyle(document.activeElement).outlineWidth)>=2")
    print("PASS blocked preference storage retained session theme and disclosed failure; forced-color keyboard focus")
    assert not errors,errors
    assert all(url.startswith(origin+"/") for _,url in requests)
    browser.close()
