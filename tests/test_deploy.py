"""The deploy, run from start to finish with a stand-in for gcloud.

Nothing here talks to Google. The scripts run for real and the stand-in writes down what they ask
for. The server then has to start on exactly the settings that Cloud Run would have given it.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from heatguard._paths import _REPO_ROOT as REPO

URL = "https://heatguard-abc-uc.a.run.app"
NO_ACCOUNTS = "/app/data/identity/no-accounts.db"
DEMO_SECRETS = {
    "HEATGUARD_API_KEY_PEPPER": "heatguard-demo-hmac-pepper",
    "HEATGUARD_API_KEY_DIGESTS": "heatguard-demo-integrator-digests",
    "HEATGUARD_SESSION_SIGNING_SECRET": "heatguard-demo-session-signing",
    "HEATGUARD_IDENTITY_SNAPSHOT": "heatguard-demo-identity-snapshot",
}

GCLOUD = f"""#!{sys.executable} -I
import json, os, pathlib, sys
state = pathlib.Path(os.environ["GCLOUD_STATE"])
args, stdin = sys.argv[1:], None
if "--data-file=-" in args:
    stdin = sys.stdin.read()
    (state / args[2]).write_text(stdin)
with open(state / "calls", "a") as log:
    log.write(json.dumps({{"args": args, "stdin": stdin}}) + "\\n")
command = " ".join(a for a in args if not a.startswith("-"))
if command.startswith("secrets describe"):
    sys.exit(not (state / args[2]).exists())
print({{
    "config get-value project": "a-project",
    "projects describe a-project": "123456",
    "run services describe heatguard": "" if any("serviceAccountName" in a for a in args) else "{URL}",
}}.get(command, "sha256:0123" if "images describe" in command else ""))
"""


class Cloud:
    """A Google Cloud project with nothing in it but what the scripts put there."""

    def __init__(self, folder: Path) -> None:
        self.state = folder / "state"
        self.state.mkdir()
        (folder / "bin").mkdir()
        gcloud = folder / "bin" / "gcloud"
        gcloud.write_text(GCLOUD)
        gcloud.chmod(0o755)
        self.env = {
            "PATH": f"{folder / 'bin'}{os.pathsep}{os.environ['PATH']}",
            "GCLOUD_STATE": str(self.state),
        }

    def run(self, script: str, *args: str, **env: str) -> str:
        done = subprocess.run(
            ["bash", str(REPO / "scripts" / script), *args],
            env=self.env | env, cwd=REPO, capture_output=True, text=True, timeout=60,
        )
        assert done.returncode == 0, done.stderr
        return done.stdout + done.stderr

    @property
    def calls(self) -> list[dict]:
        return [json.loads(line) for line in (self.state / "calls").read_text().splitlines()]

    def options(self, *command: str) -> dict[str, str]:
        """The --options of the last call to one command."""
        args = [c["args"] for c in self.calls if c["args"][: len(command)] == list(command)][-1]
        return dict(a[2:].partition("=")[::2] for a in args if a.startswith("--"))

    def deploy(self, *args: str, **env: str) -> str:
        """What a person runs, and then the last step of what Cloud Build runs for them."""
        out = self.run("deploy-gcp.sh", *args, **env)
        given = dict(pair.split("=", 1) for pair in self.options("builds", "submit")["substitutions"].split(","))
        step = fill_in(yaml.safe_load((REPO / "cloudbuild.yaml").read_text()), given)["steps"][-1]
        assert step["entrypoint"] == "bash"
        [script] = step["args"]
        return out + self.run(Path(script).name, **dict(e.split("=", 1) for e in step["env"]))

    def settings(self) -> dict[str, str]:
        """Every environment variable that the server would see."""
        deployed, locked = self.options("run", "deploy"), self.options("run", "services", "update")
        assert deployed["set-env-vars"].startswith("^|^")
        plain = [s.split("=", 1) for s in deployed["set-env-vars"].removeprefix("^|^").split("|")]
        mounted = [s.split("=", 1) for s in deployed["set-secrets"].split(",")]
        later = locked["update-env-vars"].removeprefix("^@^").split("=", 1)
        return (
            dict(plain)
            | {name: (self.state / where.removesuffix(":latest")).read_text() for name, where in mounted}
            | dict([later])
        )


@pytest.fixture
def cloud(tmp_path: Path) -> Cloud:
    return Cloud(tmp_path)


def fill_in(config: dict, given: dict[str, str]) -> dict:
    """Fill in $NAME as Cloud Build does for a build that a person starts.

    It refuses a name that it doesn't know, and a value that nothing uses.
    """
    values = config["substitutions"] | given | {"PROJECT_ID": "a-project", "BUILD_ID": "a-build"}
    used = {"PROJECT_ID", "BUILD_ID"}

    def one(match: re.Match) -> str:
        if match[0] == "$$":
            return "$"
        name = match[1] or match[2]
        assert name in values, f"Cloud Build doesn't know ${name}"
        used.add(name)
        return values[name]

    def every(part):
        if isinstance(part, dict):
            return {k: every(v) for k, v in part.items()}
        if isinstance(part, list):
            return [every(v) for v in part]
        return re.sub(r"\$\$|\$\{([A-Z_][A-Z0-9_]*)\}|\$([A-Z_][A-Z0-9_]*)", one, str(part))

    filled = every({k: v for k, v in config.items() if k != "substitutions"})
    assert set(values) == used, f"nothing uses {set(values) - used}"
    return filled


def in_a_folder(env: dict[str, str], folder: Path) -> dict[str, str]:
    """The same settings, for a copy of the image's folders."""
    app = folder / "app"
    (app / "static").mkdir(parents=True)
    (app / "static" / "index.html").write_text("dashboard")
    (app / "data").mkdir()
    for item in (REPO / "data").iterdir():
        (app / "data" / item.name).symlink_to(item)
    (app / "landing").symlink_to(REPO / "landing")
    places = {"/app/": f"{app}/", "/var/cache/heatguard": str(folder / "cache"), "/tmp/": f"{folder}/"}
    here = re.compile("|".join(places))
    return {name: here.sub(lambda place: places[place[0]], value) for name, value in env.items()}


START = """
import json, sys
from fastapi.testclient import TestClient
from heatguard.api import app
with TestClient(app) as web:
    ready = web.get("/health/ready")
    print(json.dumps({
        "ready": [ready.status_code, ready.json()["failed"]],
        "pages": [web.get(p).status_code for p in ("/", "/dashboard/", "/sites")],
        "wrong key": web.get("/sites", headers={"X-API-Key": "a guess"}).status_code,
    }))
"""


def test_the_demo_deploys_on_an_empty_project_and_the_server_starts(cloud, tmp_path):
    cloud.deploy()
    settings = cloud.settings()
    assert settings["HEATGUARD_ENV"] == "production"
    assert settings["HEATGUARD_LIVE_WEATHER"] == "1"
    assert settings["HEATGUARD_CORS_ORIGINS"] == URL
    assert settings["HEATGUARD_IDENTITY_OBJECT_URI"] == f"file://{NO_ACCOUNTS}"
    # No accounts, no database and nothing that is billed by the month.
    assert "HEATGUARD_QUOTA_REDIS_URL" not in settings
    assert "clear-vpc-connector" in cloud.options("run", "deploy")

    env = in_a_folder(settings, tmp_path) | {"PATH": os.environ["PATH"], "PYTHONPATH": str(REPO / "src")}
    [command] = re.findall(r'RUN python -c "(.*?)" \\\n', (REPO / "Dockerfile").read_text(), re.S)
    assert NO_ACCOUNTS in command
    empty_list = command.replace("\\\n", "").replace("/app/", f"{tmp_path}/app/")
    for code in (empty_list, START):
        done = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=120)
        assert done.returncode == 0, done.stderr[-2000:]
    assert json.loads(done.stdout.splitlines()[-1]) == {
        "ready": [200, []], "pages": [200, 200, 200], "wrong key": 401,
    }


def test_the_website_gets_an_address_to_write_to(cloud):
    assert "no contact button" in cloud.deploy()
    assert "HEATGUARD_CONTACT" not in cloud.settings()
    assert "Contact:    hello@example.com" in cloud.deploy("--contact", "hello@example.com")
    assert cloud.settings()["HEATGUARD_CONTACT"] == "hello@example.com"
    for wrong in ("hello", "a@b", "a@b.example,c@d.example", "a b@c.example"):
        with pytest.raises(AssertionError, match="not an email address"):
            cloud.deploy("--contact", wrong)


def test_sites_in_a_country_can_be_left_on_the_samples(cloud):
    cloud.deploy()
    assert "HEATGUARD_SAMPLE_WEATHER_IN" not in cloud.settings()
    cloud.deploy(GCP_SAMPLE_WEATHER_IN="SA,OM")
    assert cloud.settings()["HEATGUARD_SAMPLE_WEATHER_IN"] == "SA OM"


def test_the_demo_makes_its_secrets_once_and_never_shows_them(cloud):
    shown = cloud.deploy()
    made = {name: (cloud.state / name).read_text() for name in DEMO_SECRETS.values()}
    shown += cloud.deploy()
    created = [c["args"][2] for c in cloud.calls if c["args"][:2] == ["secrets", "create"]]
    assert sorted(created) == sorted(DEMO_SECRETS.values())
    assert made == {name: (cloud.state / name).read_text() for name in DEMO_SECRETS.values()}
    # Random, and nobody's: the one key and the one account are switched off.
    keys, accounts = (json.loads(made[DEMO_SECRETS[f"HEATGUARD_{n}"]]) for n in ("API_KEY_DIGESTS", "IDENTITY_SNAPSHOT"))
    assert not any(entry["active"] for entry in [*keys.values(), *accounts.values()])
    hidden = [made[DEMO_SECRETS[f"HEATGUARD_{n}"]] for n in ("API_KEY_PEPPER", "SESSION_SIGNING_SECRET")]
    assert all(re.fullmatch("[0-9a-f]{64}", value) for value in hidden) and hidden[0] != hidden[1]
    assert not any(value in shown + str([c["args"] for c in cloud.calls]) for value in hidden)


def test_the_running_service_may_read_the_demos_secrets(cloud):
    cloud.deploy()
    allowed = [c["args"] for c in cloud.calls if c["args"][:2] == ["secrets", "add-iam-policy-binding"]]
    assert {a[2] for a in allowed} == set(DEMO_SECRETS.values())
    for a in allowed:
        assert "--member=serviceAccount:123456-compute@developer.gserviceaccount.com" in a
        assert "--role=roles/secretmanager.secretAccessor" in a


def test_with_accounts_it_uses_what_terraform_made(cloud):
    names = {name: where.replace("demo", "prod") for name, where in DEMO_SECRETS.items()}
    for where in names.values():
        (cloud.state / where).write_text("made by an operator")
    runtime = "heatguard-runtime@a-project.iam.gserviceaccount.com"
    cloud.deploy("--with-accounts", GCP_QUOTA_REDIS_HOST="10.0.0.3", GCP_RUNTIME_SERVICE_ACCOUNT=runtime)
    assert not [c for c in cloud.calls if c["args"][0] == "secrets"]
    settings, options = cloud.settings(), cloud.options("run", "deploy")
    assert {name: settings[name] for name in names} == dict.fromkeys(names, "made by an operator")
    assert settings["HEATGUARD_IDENTITY_OBJECT_URI"] == "gs://a-project-prod-identity/identity/heatguard-identity.db"
    assert settings["HEATGUARD_QUOTA_REDIS_URL"] == "redis://10.0.0.3:6379/0"
    assert options["vpc-connector"] == "heatguard-prod-quota"
    assert options["vpc-egress"] == "private-ranges-only"
    assert options["service-account"] == runtime
    terraform = (REPO / "infra/terraform/modules/boundary/main.tf").read_text()
    for where in names.values():
        assert f'"{where.replace("prod", "${var.environment}")}"' in terraform


def test_other_sites_can_be_allowed_to_call_the_api(cloud):
    cloud.run(
        "cloud-run-release.sh", PROJECT="a-project", REGION="us-central1", SERVICE="heatguard", IMAGE="i",
        TAG="t", BOUNDARY_ENV="demo", CORS_ORIGINS="https://a.example, https://b.example",
    )
    assert cloud.options("run", "services", "update")["update-env-vars"] == (
        f"^@^HEATGUARD_CORS_ORIGINS={URL},https://a.example,https://b.example"
    )


@pytest.mark.parametrize("args, complaint", [
    (["echo $URL"], "Cloud Build doesn't know $URL"),  # what stopped every deploy after August 2026
    (["${_NAME:-x}"], "nothing uses {'_NAME'}"),
])
def test_the_stand_in_refuses_what_cloud_build_refuses(args, complaint):
    with pytest.raises(AssertionError) as refused:
        fill_in({"substitutions": {"_NAME": "n"}, "steps": [{"args": args}]}, {})
    assert complaint in str(refused.value)
    assert fill_in({"substitutions": {}, "steps": [{"args": ["$$URL"]}]}, {})["steps"][0]["args"] == ["$URL"]
