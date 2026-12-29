"""Start an isolated editor and a private browser profile. No real model login."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import subprocess

from playwright.sync_api import sync_playwright
from browser_support import RESULTS


@contextmanager
def isolated_editor(label):
    with TemporaryDirectory(prefix="inkwell-ui-") as home, sync_playwright() as playwright:
        directory = Path(home).resolve()
        env = {k: v for k, v in os.environ.items() if not k.startswith("INKWELL_")}
        env.update(INKWELL_HOME=str(directory), INKWELL_PORT="0")
        if distribution := os.environ.get("INKWELL_TEST_DIST"):
            folder = Path(distribution).resolve(strict=True)
            if not folder.is_relative_to(Path(".runtime").resolve()) or not (folder / "index.html").is_file():
                raise ValueError("Use an isolated frontend build inside .runtime")
            env["INKWELL_DIST"] = str(folder)
        server = subprocess.Popen(["node", "server/main.ts"], stdout=subprocess.PIPE, text=True, env=env)
        try:
            url = server.stdout.readline().strip().split()[-1]
            assert url.startswith("http://127.0.0.1:")
            browser = playwright.chromium.launch(channel="chrome")
            context = browser.new_context(viewport={"width": 1280, "height": 820})
            page = context.new_page()
            page.set_default_timeout(6000)
            errors = []
            page.on("pageerror", lambda err: errors.append(str(err)))

            def intercept(route):
                request = route.request
                if request.url == url + "api/account":
                    return route.fulfill(json={})
                if not request.url.startswith(url):
                    errors.append("Unexpected non-local browser request")
                    return route.abort()
                route.continue_()

            context.route("**/*", intercept)
            try:
                yield page, url, directory
                assert not errors, errors
            except Exception:
                page.screenshot(path=RESULTS / (label + "-failure.png"))
                raise
            finally:
                browser.close()
        finally:
            server.terminate()
            server.wait(timeout=10)
