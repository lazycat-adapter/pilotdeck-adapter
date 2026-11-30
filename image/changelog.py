"""Describe the selected published PilotDeck release for the LazyCat store."""

import json
import os
import re
from urllib.request import ProxyHandler, Request, build_opener


def main():
    tag = os.environ["LAZYCAT_SOURCE_TAG"]
    if not re.fullmatch(r"v\d{4}\.\d{2}\.\d{2}(?:-r[2-9])?", tag):
        raise SystemExit("Expected a PilotDeck calendar release tag")
    path = f"/repos/OpenBMB/PilotDeck/releases/tags/{tag}"
    endpoint = os.environ.get("LAZYCAT_GITHUB_API_URL")
    if endpoint:
        if not re.fullmatch(r"http://127\.0\.0\.1:\d+", endpoint):
            raise SystemExit("Expected the executor's local GitHub metadata reader")
        request = Request(endpoint + path, headers={
            "X-Lazycat-GitHub-Session": os.environ["LAZYCAT_GITHUB_API_SESSION"],
        })
        reader = build_opener(ProxyHandler({}))
    else:
        reader = build_opener()
        request = Request("https://api.github.com" + path)
    with reader.open(request, timeout=90) as response:
        release = json.load(response)
    if release["tag_name"] != tag or release["draft"] or release["prerelease"] or not release["published_at"]:
        raise SystemExit(f"{tag} is not a published stable PilotDeck release")

    print(f"PilotDeck {tag}")
    if not os.environ.get("LAZYCAT_PREVIOUS_SOURCE_REVISION"):
        print("保留原工作区和账号，支持原密码登录，旧版懒猫 OIDC 用户可登录后设置密码。")
        print("Existing workspaces and accounts carry over. Sign in with your current password or use your existing LazyCat OIDC account to set a password.")
    lines = (release["body"] or "").splitlines()
    changes = []
    in_changes = False
    for line in lines:
        if line.startswith("#"):
            in_changes = bool(re.fullmatch(r"#+\s+(?:what['’]s changed|changes|changelog|release notes)\s*", line, re.I))
        elif in_changes and line.startswith(("* ", "- ")):
            change = re.sub(r"\s+by @[\w-]+ in https://github\.com/\S+\s*$", "", line[2:].strip())
            if change:
                changes.append(change[:300])
    if not changes:
        print("Updated the PilotDeck web application and gateway to this upstream release.")
    for change in changes[:8]:
        print("- " + change)
    print(f"https://github.com/OpenBMB/PilotDeck/releases/tag/{tag}")


if __name__ == "__main__":
    main()
