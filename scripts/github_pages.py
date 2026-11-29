"""Enable/check GitHub Pages using existing Git credentials, without logging secrets.

No credentials are created or persisted. Run with --enable once after pushing.
Visibility is preserved unless --make-public is explicitly selected.
"""
import argparse
import json
import os
import subprocess
import sys
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

REPOSITORY = "iantonyjohn/flat_search"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--enable", action="store_true")
    parser.add_argument("--make-public", action="store_true", help="Publish the repository source and office coordinates; use only with the owner's explicit authorization")
    args = parser.parse_args()
    environment = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never")
    credential = subprocess.run(["git", "credential", "fill"], input="protocol=https\nhost=github.com\n\n", text=True, capture_output=True, env=environment, timeout=30)
    fields = dict(line.split("=", 1) for line in credential.stdout.splitlines() if "=" in line)
    token = fields.get("password")
    if not token:
        print("No existing GitHub credential is available. Enable Pages in repository Settings > Pages > GitHub Actions.")
        return 1

    def api(path, method="GET", body=None):
        request = Request(f"https://api.github.com/repos/{REPOSITORY}{path}", method=method,
                          data=json.dumps(body).encode() if body is not None else None,
                          headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "BetweenPagesSetup", "Content-Type": "application/json"})
        try:
            with urlopen(request, timeout=30) as response:
                content = response.read()
                return response.status, json.loads(content) if content else {}
        except HTTPError as error:
            # Print only curated fields below, never response headers or credentials.
            try:
                return error.code, json.loads(error.read())
            except ValueError:
                return error.code, {}

    status, repo = api("")
    if status != 200:
        print(f"GitHub repository access returned HTTP {status}.")
        return 1
    print(json.dumps({"repository": repo.get("full_name"), "visibility": repo.get("visibility"), "default_branch": repo.get("default_branch"), "can_administer": repo.get("permissions", {}).get("admin")}))
    if args.make_public and repo.get("private"):
        status, updated = api("", "PATCH", {"private": False})
        if status != 200 or updated.get("private") is not False:
            print(f"Visibility change failed with HTTP {status}.")
            return 1
        print("Repository visibility verified: public.")
    status, pages = api("/pages")
    if args.enable:
        if status == 404:
            status, pages = api("/pages", "POST", {"build_type": "workflow"})
        elif status == 200 and pages.get("build_type") != "workflow":
            status, pages = api("/pages", "PUT", {"build_type": "workflow"})
        if status not in (200, 201, 204):
            print(f"Pages setup returned HTTP {status}. {pages.get('message', '')}")
            return 1
        variable_status, _ = api("/actions/variables/PAGES_ENABLED")
        variable_status, _ = api("/actions/variables/PAGES_ENABLED" if variable_status == 200 else "/actions/variables", "PATCH" if variable_status == 200 else "POST", {"name": "PAGES_ENABLED", "value": "true"})
        if variable_status not in (201, 204):
            print(f"Pages is configured, but enabling the workflow variable returned HTTP {variable_status}. Set PAGES_ENABLED=true in repository Actions variables.")
            return 1
    print(json.dumps({"pages_http_status": status, "url": pages.get("html_url"), "build_type": pages.get("build_type"), "status": pages.get("status")}))
    status, runs = api("/actions/runs?per_page=3")
    if status == 200:
        for run in runs.get("workflow_runs", []):
            print(json.dumps({"run": run["id"], "status": run["status"], "conclusion": run["conclusion"], "sha": run["head_sha"], "url": run["html_url"]}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (URLError, subprocess.TimeoutExpired):
        print("GitHub setup could not connect or obtain an existing credential. No credential was printed or saved.", file=sys.stderr)
        raise SystemExit(1)
