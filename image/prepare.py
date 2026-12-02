"""Build the selected PilotDeck release, test setup and password login, then stage that exact image."""

import argparse
from datetime import date
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
PLATFORM = "linux/amd64"
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
TAG = re.compile(r"refs/tags/v(\d{4})\.(\d{2})\.(\d{2})(?:-r[2-9])?")

def output(*args):
    return subprocess.check_output(args, text=True).strip()


def selected_source():
    directory = Path(os.environ["LAZYCAT_SOURCE_DIR"]).resolve()
    ref = os.environ["LAZYCAT_SOURCE_REF"]
    revision = os.environ["LAZYCAT_SOURCE_REVISION"]
    match = TAG.fullmatch(ref)
    if not match or not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise SystemExit("Expected a calendar release tag and a full Git commit")
    release = date(*map(int, match.groups()))
    version = f"{release.year}.{release.month}.{release.day}"
    if version != os.environ["LAZYCAT_SOURCE_VERSION"]:
        raise SystemExit("Normalized release date differs from the executor's source version")
    for reference in ("HEAD", ref + "^{commit}"):
        if output("git", "-C", directory, "rev-parse", "--verify", reference) != revision:
            raise SystemExit(f"{reference} differs from the selected commit")
    if output("git", "-C", directory, "status", "--porcelain", "--untracked-files=all"):
        raise SystemExit("Expected an unmodified PilotDeck checkout")
    return directory, ref, revision, version


def build(directory, ref, revision, version):
    dockerfile = (directory / "Dockerfile").read_text()
    ui_build = "RUN cd ui && npm run build"
    lines = dockerfile.splitlines()
    if lines.count(ui_build) != 1:
        raise SystemExit("Cannot locate the upstream Vite build to enable account login")
    lines[lines.index(ui_build)] = """COPY --from=compat /volume-paths.patch /tmp/
RUN git apply /tmp/volume-paths.patch
RUN cd ui && PILOTDECK_DISABLE_LOCAL_AUTH=0 npm run build"""
    # The per-build tag prevents concurrent runs from replacing the loaded image.
    candidate = "pilotdeck1-build:" + uuid4().hex
    subprocess.run([
        "docker", "buildx", "build", "--builder", "default", "--load",
        "--platform", PLATFORM, "--provenance=false", "--tag", candidate,
        "--build-context", f"compat={ROOT / 'image/compat'}",
        "--label", "org.opencontainers.image.source=https://github.com/OpenBMB/PilotDeck",
        "--label", "org.opencontainers.image.version=" + ref.removeprefix("refs/tags/"),
        "--label", "org.opencontainers.image.revision=" + revision,
        "--file", "-", str(directory),
    ], input="\n".join(lines) + "\n", text=True, check=True)
    image = json.loads(output("docker", "image", "inspect", candidate))[0]
    if not DIGEST.fullmatch(image["Id"]) or f"{image['Os']}/{image['Architecture']}" != PLATFORM:
        raise SystemExit("Built image differs from the target platform")
    labels = image["Config"]["Labels"]
    if labels["org.opencontainers.image.revision"] != revision:
        raise SystemExit("Built image differs from the selected commit")
    subprocess.run(["docker", "tag", image["Id"], "pilotdeck1-candidate:" + version], check=True)
    subprocess.run(["docker", "image", "rm", candidate], check=True)
    return image["Id"]


def write_receipt(staging, image_id, ref, revision, version, app_version):
    # --provenance=false and --load produce one runnable manifest. Refuse any
    # unexpected index and compare the remote object to the tested daemon ID.
    metadata = json.loads(output("docker", "buildx", "imagetools", "inspect",
                                 "--format", "{{json .Manifest}}", staging))
    digest = metadata["digest"]
    if not DIGEST.fullmatch(digest) or "manifests" in metadata:
        raise SystemExit("Expected a single-platform staged image manifest")
    manifest = json.loads(output("docker", "buildx", "imagetools", "inspect", "--raw",
                                 staging + "@" + digest))
    config_id = manifest["config"]["digest"]
    if not DIGEST.fullmatch(config_id) or image_id not in (digest, config_id):
        raise SystemExit("Staged image differs from the tested image")
    receipt = {
        "staging": staging, "digest": digest, "image_id": config_id,
        "source_revision": revision, "source_ref": ref, "source_version": version,
        "application_version": app_version,
    }
    destination = ROOT / ".lazycat-action/pilotdeck1-verification.json"
    destination.parent.mkdir(exist_ok=True)
    with NamedTemporaryFile("w", dir=destination.parent, delete=False) as stream:
        json.dump(receipt, stream)
        stream.write("\n")
    os.replace(stream.name, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true", help="build and test without pushing")
    args = parser.parse_args()
    os.chdir(ROOT)
    if os.environ.get("LAZYCAT_TARGET_PLATFORM", PLATFORM) != PLATFORM:
        raise SystemExit("PilotDeck is packaged for linux/amd64")
    directory, ref, revision, version = selected_source()
    if not args.verify_only:
        fingerprint = os.environ["LAZYCAT_BUILD_FINGERPRINT"]
        staging = os.environ["LAZYCAT_OUTPUT_IMAGE"]
        app_version = os.environ["LAZYCAT_APPLICATION_VERSION"]
        if not DIGEST.fullmatch(fingerprint) or staging != f"ttl.sh/lazycat-pilotdeck1-{fingerprint[7:19]}:24h":
            raise SystemExit("Staging reference differs from the executor's fingerprint")
    image_id = build(directory, ref, revision, version)
    subprocess.run(["python3", "-B", "image/check-login.py", image_id], check=True)
    print(f"Verified {ref} ({revision}), image {image_id}", flush=True)
    if args.verify_only:
        return
    subprocess.run(["docker", "tag", image_id, staging], check=True)
    subprocess.run(["docker", "push", staging], check=True)
    write_receipt(staging, image_id, ref, revision, version, app_version)


if __name__ == "__main__":
    main()
