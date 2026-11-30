"""Open the built frontend in Chrome and require native setup and login forms."""

from html.parser import HTMLParser
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import URLError
from urllib.request import Request, urlopen


class FormInputs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.forms = []
        self.form = None

    def handle_starttag(self, tag, attrs):
        if tag == "form":
            self.form = {}
            self.forms.append(self.form)
        elif tag == "input" and self.form is not None:
            attrs = dict(attrs)
            self.form[attrs.get("id")] = attrs.get("autocomplete")

    def handle_endtag(self, tag):
        if tag == "form":
            self.form = None


def check_form(chrome, url, profile, setup):
    command = [
        chrome, "--headless", "--disable-gpu", "--disable-dev-shm-usage",
        "--no-sandbox", "--no-first-run", "--disable-background-networking",
        "--virtual-time-budget=10000", "--dump-dom", "--user-data-dir=" + str(profile), url,
    ]
    parser = FormInputs()
    dom = subprocess.check_output(command, stderr=subprocess.DEVNULL, timeout=45, text=True)
    parser.feed(dom)
    expected = {"username": "username", "password": "new-password" if setup else "current-password"}
    if setup:
        expected["confirmPassword"] = "new-password"
    if not any(all(form.get(key) == value for key, value in expected.items()) for form in parser.forms):
        raise SystemExit(f"Built frontend did not render the {'setup' if setup else 'login'} form")
    print(f"PASS built frontend {'setup' if setup else 'login'} form", flush=True)


def main():
    image = sys.argv[1]
    chrome = os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium")
    if not chrome:
        raise SystemExit("Chrome or Chromium is required to verify the built login UI")
    name = "pilotdeck-login-" + secrets.token_hex(8)
    subprocess.run([
        "docker", "run", "--pull=never", "--detach", "--name", name,
        "-p", "127.0.0.1::3001", "-v", "/lzcapp/var/PilotDeck",
        "-e", "PILOT_HOME=/lzcapp/var/PilotDeck/.pilotdeck-state",
        "-e", "DATABASE_PATH=/lzcapp/var/PilotDeck/.pilotdeck-state/auth.db",
        "-e", "WORKSPACES_ROOT=/lzcapp/var/PilotDeck", "-e", "PILOTDECK_DISABLE_LOCAL_AUTH=0",
        "-e", "JWT_SECRET=" + secrets.token_hex(32), image,
    ], stdout=subprocess.DEVNULL, check=True)
    try:
        port = subprocess.check_output(["docker", "port", name, "3001/tcp"], text=True).strip()
        url = "http://" + port
        for _ in range(60):
            try:
                with urlopen(url + "/api/auth/status", timeout=2) as response:
                    status = json.load(response)
                break
            except (URLError, OSError):
                time.sleep(1)
        else:
            raise SystemExit("Built frontend server did not become ready")
        if status.get("needsSetup") is not True:
            raise SystemExit("Expected a fresh server requiring account setup")
        with TemporaryDirectory() as temp:
            check_form(chrome, url, Path(temp) / "new", True)
            payload = json.dumps({"username": "browser-check", "password": secrets.token_urlsafe(24)}).encode()
            request = Request(url + "/api/auth/register", data=payload, headers={"Content-Type": "application/json"})
            with urlopen(request, timeout=15) as response:
                if json.load(response).get("success") is not True:
                    raise SystemExit("Could not create the temporary browser-check account")
            check_form(chrome, url, Path(temp) / "returning", False)
    finally:
        subprocess.run(["docker", "rm", "--force", "--volumes", name], check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    main()
