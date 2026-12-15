#!/usr/bin/env python3
"""Configure the release-only Docker Hub credential for Mfuon2/dataz."""
import getpass
import json
import subprocess
import sys
import warnings

REPO = "Mfuon2/dataz"
ACCOUNT = "mfuon2"
ENVIRONMENT = "dataz-dockerhub"
API = f"repos/{REPO}/environments/{ENVIRONMENT}"


def gh(*args, data=None):
    return subprocess.run(
        ["gh", *args], input=data, stdout=subprocess.PIPE, check=True
    ).stdout.decode().strip()


def verify_destination():
    if gh("api", "user", "--jq", ".login").lower() != ACCOUNT:
        raise SystemExit("Sign in to GitHub CLI as Mfuon2 first.")
    environment = json.loads(gh("api", API))
    policies = json.loads(gh("api", API + "/deployment-branch-policies"))
    if (environment.get("deployment_branch_policy") != {
        "protected_branches": False, "custom_branch_policies": True
    } or policies["total_count"] != 1 or
            [(p["type"], p["name"]) for p in policies["branch_policies"]] != [("tag", "v*")]):
        raise SystemExit("The dataz-dockerhub environment must allow only v* tags.")


def main():
    if not sys.stdin.isatty():
        raise SystemExit("Run python3 scripts/setup-dockerhub.py in Terminal.")
    verify_destination()
    print("Dataz publishing setup for Docker Hub account mfuon2")
    print("Create a public repository named dataz at https://hub.docker.com/repository/create")
    print("Create a Read & Write personal access token at https://app.docker.com/settings/personal-access-tokens")
    print("GitHub destination: Mfuon2/dataz → dataz-dockerhub → DOCKERHUB_TOKEN")
    print("Entering a token replaces the release credential. Press Return with no token to cancel.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        token = getpass.getpass("Paste the Docker Hub token (hidden): ").strip()
    if not token:
        raise SystemExit("Cancelled. No credentials changed.")
    if not token.startswith("dckr_pat_") or any(c.isspace() for c in token):
        raise SystemExit("Expected a Docker Hub personal access token beginning with dckr_pat_.")
    gh("variable", "set", "DOCKERHUB_USERNAME", "--repo", REPO, "--body", ACCOUNT)
    gh("secret", "set", "DOCKERHUB_TOKEN", "--env", ENVIRONMENT, "--repo", REPO,
       data=token.encode())
    names = gh("secret", "list", "--repo", REPO, "--env", ENVIRONMENT,
               "--json", "name", "--jq", ".[].name").splitlines()
    if "DOCKERHUB_TOKEN" not in names:
        raise SystemExit("GitHub did not confirm the secret. Check environment settings.")
    print("GitHub confirmed DOCKERHUB_TOKEN. The next promoted release will test Docker Hub write access.")


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError, getpass.GetPassWarning):
        raise SystemExit("Stopped. Use an interactive terminal with hidden input.")
    except (FileNotFoundError, subprocess.CalledProcessError):
        raise SystemExit("GitHub setup failed. Check gh auth status and repository permissions.")
