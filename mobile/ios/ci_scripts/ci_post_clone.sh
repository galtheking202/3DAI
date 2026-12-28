#!/bin/bash
# Xcode Cloud post-clone hook. Lives next to ThreeDAICapture.xcodeproj.
# Keep this idempotent: do not regenerate or rewrite the committed project.
set -euo pipefail

echo "==> 3DAI Capture Xcode Cloud post-clone"
echo "PWD: $(pwd)"
echo "CI_WORKSPACE: ${CI_WORKSPACE:-unset}"
echo "CI_PRIMARY_REPOSITORY_PATH: ${CI_PRIMARY_REPOSITORY_PATH:-unset}"

if command -v xcodebuild >/dev/null 2>&1; then
  xcodebuild -version
else
  echo "xcodebuild not on PATH (expected only outside Xcode Cloud)"
fi

if command -v swift >/dev/null 2>&1; then
  swift --version
else
  echo "swift not on PATH"
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
IOS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${IOS_DIR}/../.." && pwd)"
PROJECT="${IOS_DIR}/ThreeDAICapture.xcodeproj"
SCHEME="${PROJECT}/xcshareddata/xcschemes/ThreeDAICapture.xcscheme"
SPEC_DIR="${REPO_ROOT}/mobile/spec"

echo "iOS dir: ${IOS_DIR}"
echo "Project: ${PROJECT}"

if [[ ! -d "${PROJECT}" ]]; then
  echo "error: committed Xcode project is missing at ${PROJECT}" >&2
  exit 1
fi

if [[ ! -f "${PROJECT}/project.pbxproj" ]]; then
  echo "error: project.pbxproj is missing" >&2
  exit 1
fi

if [[ ! -f "${SCHEME}" ]]; then
  echo "error: shared scheme is missing at ${SCHEME}" >&2
  exit 1
fi

if [[ ! -f "${IOS_DIR}/ThreeDAICapture/Info.plist" ]]; then
  echo "error: Info.plist is missing" >&2
  exit 1
fi

if [[ ! -f "${IOS_DIR}/Packages/ThreeDAICore/Package.swift" ]]; then
  echo "error: local Swift package ThreeDAICore is missing" >&2
  exit 1
fi

if command -v python3 >/dev/null 2>&1; then
  python3 - "${IOS_DIR}/ThreeDAICapture/Info.plist" <<'PY'
import plistlib, sys
path = sys.argv[1]
with open(path, "rb") as fh:
    info = plistlib.load(fh)
required = [
    "NSCameraUsageDescription",
    "NSPhotoLibraryUsageDescription",
    "UIRequiredDeviceCapabilities",
    "ITSAppUsesNonExemptEncryption",
]
missing = [key for key in required if key not in info]
if missing:
    raise SystemExit(f"Info.plist missing keys: {missing}")
if info.get("ITSAppUsesNonExemptEncryption") is not False:
    raise SystemExit("ITSAppUsesNonExemptEncryption must be false for TestFlight")
print("Info.plist checks passed")
PY
else
  echo "python3 not available; skipping Info.plist parse"
fi

if [[ -d "${SPEC_DIR}" ]]; then
  shopt -s nullglob
  specs=("${SPEC_DIR}"/*.json)
  if [[ ${#specs[@]} -eq 0 ]]; then
    echo "error: mobile/spec exists but contains no JSON files" >&2
    exit 1
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 - "${specs[@]}" <<'PY'
import json, sys
for path in sys.argv[1:]:
    with open(path, encoding="utf-8") as fh:
        json.load(fh)
    print(f"validated {path}")
PY
  else
    echo "python3 not available; skipping spec JSON parse"
  fi
else
  echo "mobile/spec not present; skipping spec validation"
fi

echo "==> post-clone checks passed; using committed ThreeDAICapture.xcodeproj"
