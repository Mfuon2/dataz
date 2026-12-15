#!/usr/bin/env python3
"""Provision Apple signing credentials from a local Developer ID export."""
import base64
import getpass
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = "Mfuon2/dataz"
ENV = "dataz-apple"
API = f"repos/{REPO}/environments/{ENV}"


def gh(*args, data=None):
    return subprocess.run(["gh", *args], input=data, stdout=subprocess.PIPE, check=True).stdout


def identity(path, password):
    args = ["openssl", "pkcs12", "-in", str(path), "-clcerts", "-nokeys", "-passin", "stdin"]
    result = subprocess.run(args, input=password + b"\n", capture_output=True)
    if result.returncode and b"unsupported" in result.stderr.lower():
        # Keychain Access may export a PKCS#12 using older encryption.
        result = subprocess.run([*args, "-legacy"], input=password + b"\n", capture_output=True)
    if result.returncode or result.stdout.count(b"BEGIN CERTIFICATE") != 1:
        raise SystemExit("Check the export password and export exactly one Developer ID Application identity.")
    cert = result.stdout
    subject = subprocess.run(
        ["openssl", "x509", "-noout", "-checkend", "0", "-subject", "-nameopt", "multiline"],
        input=cert, stdout=subprocess.PIPE, check=True
    ).stdout.decode()
    match = re.search(r"commonName\s*=\s*(Developer ID Application: .+ \(([A-Z0-9]{10})\))\s*$", subject, re.M)
    if not match:
        raise SystemExit("Expected an unexpired Developer ID Application certificate.")
    return match.groups()


def main():
    if len(sys.argv) != 2 or not sys.stdin.isatty():
        raise SystemExit('Run in Terminal with python3 scripts/setup-apple-signing.py "/path/to/Developer ID.p12"')
    path = Path(sys.argv[1]).expanduser()
    if gh("api", "user", "--jq", ".login").strip().lower() != b"mfuon2":
        raise SystemExit("Sign in to GitHub CLI as Mfuon2 first.")
    password = getpass.getpass("Certificate export password: ").encode()
    if not password:
        raise SystemExit("Export the certificate and private key with a password.")
    name, team = identity(path, password)
    print(f"Signing as {name} for {REPO} in {ENV}")
    email = input("Apple Account email: ").strip()
    token = getpass.getpass("Apple app-specific password: ").strip()
    if "@" not in email or not token:
        raise SystemExit("Missing Apple credentials.")
    values = {
        "APPLE_CERTIFICATE": base64.b64encode(path.read_bytes()),
        "APPLE_CERTIFICATE_PASSWORD": password,
        "APPLE_SIGNING_IDENTITY": name.encode(),
        "APPLE_TEAM_ID": team.encode(),
        "APPLE_ID": email.encode(),
        "APPLE_PASSWORD": token.encode(),
    }
    if any(len(value) > 48 * 1024 for value in values.values()):
        raise SystemExit("Export only the Developer ID Application identity and its private key.")
    names = gh("api", f"repos/{REPO}/environments", "--paginate", "--jq", ".environments[].name").decode().splitlines()
    if ENV not in names:
        policy = {"deployment_branch_policy": {"protected_branches": False, "custom_branch_policies": True}}
        gh("api", "-X", "PUT", API, "--input", "-", data=json.dumps(policy).encode())
        gh("api", "-X", "POST", API + "/deployment-branch-policies", "-f", "name=v*", "-f", "type=tag")
    policies = json.loads(gh("api", API + "/deployment-branch-policies"))
    if policies["total_count"] != 1 or [(p["type"], p["name"]) for p in policies["branch_policies"]] != [("tag", "v*")]:
        raise SystemExit("The dataz-apple environment must allow only v* tags.")
    for key, value in values.items():
        gh("secret", "set", key, "--env", ENV, "--repo", REPO, data=value)
    print("Apple signing secrets saved. A release build will verify signing and notarization.")


if __name__ == "__main__":
    main()
