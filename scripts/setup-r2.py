"""Configure scoped R2 S3 credentials for Dataz builds without saving them locally."""
import getpass
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

REPO = "Mfuon2/dataz"
CACHE = "dataz-build-cache"
ARTIFACTS = "dataz-build-artifacts"


def configure():
    accounts = json.loads(subprocess.check_output(["wrangler", "whoami", "--json"]))["accounts"]
    account, = [item["id"] for item in accounts if item["name"] == "Avitech"]
    host = f"{account}.r2.cloudflarestorage.com"
    print(f"Use an Object Read & Write key scoped to {CACHE} and {ARTIFACTS}.")
    key = getpass.getpass("R2 Access Key ID: ").strip()
    secret = getpass.getpass("R2 Secret Access Key: ").strip()
    if not key or not secret:
        raise SystemExit("Both credentials are required.")
    env = {k: v for k, v in os.environ.items() if not k.startswith("AWS_")}
    env.update(AWS_ACCESS_KEY_ID=key, AWS_SECRET_ACCESS_KEY=secret, AWS_DEFAULT_REGION="auto",
               AWS_REQUEST_CHECKSUM_CALCULATION="when_required")

    def aws(*args):
        subprocess.run(["aws", "--endpoint-url", "https://" + host, "s3", *args],
                       env=env, check=True, stdout=subprocess.DEVNULL)

    with tempfile.TemporaryDirectory() as folder:
        probe = Path(folder) / "probe"
        probe.write_bytes(os.urandom(32))
        for bucket in [CACHE, ARTIFACTS]:
            url = f"s3://{bucket}/probe/{uuid.uuid4()}"
            aws("cp", str(probe), url)
            try:
                copy = Path(folder) / "copy"
                aws("cp", url, str(copy))
                if copy.read_bytes() != probe.read_bytes():
                    raise SystemExit(f"Verification failed for {bucket}")
                copy.unlink()
            finally:
                aws("rm", url)
            print(f"Verified {bucket}")

    for target in ["dataz-r2", "dataz-apple"]:
        policies = json.loads(subprocess.check_output([
            "gh", "api", f"repos/{REPO}/environments/{target}/deployment-branch-policies"
        ]))
        allowed = {("tag", "v*")}
        if target == "dataz-r2":
            allowed.add(("branch", "dev"))
        if {(item["type"], item["name"]) for item in policies["branch_policies"]} != allowed:
            raise SystemExit(f"Unexpected deployment permissions for {target}")
        settings = dict(ENDPOINT=host, REGION="auto", KEY_PREFIX="dataz/v1/",
                        ACCESS_KEY_ID=key, SECRET_ACCESS_KEY=secret, BUCKET=CACHE)
        for name, value in settings.items():
            subprocess.run(["gh", "secret", "set", "SCCACHE_S3_" + name, "-R", REPO, "--env", target],
                           input=value, text=True, check=True)
        print(f"Configured {target}")


if __name__ == "__main__":
    configure()
