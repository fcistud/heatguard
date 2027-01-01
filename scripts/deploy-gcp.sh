#!/usr/bin/env bash
# Put HeatGuard online: the website, the dashboard and the API, as one Google Cloud Run service.
#
#   gcloud auth login
#   scripts/deploy-gcp.sh --project YOUR_PROJECT_ID --contact YOUR_ADDRESS
#
# --contact is the address behind the website's "Contact us" button. Without it there is no button.
#
# That is the demo. Nobody signs in to it, so it needs no database and no list of accounts. The
# server still won't start without its keys, so the first run makes random ones that nobody holds
# and keeps them in Secret Manager.
#
# When customers have accounts, set up infra/identity and infra/terraform, then:
#
#   GCP_QUOTA_REDIS_HOST=10.x.x.x \
#   GCP_RUNTIME_SERVICE_ACCOUNT=heatguard-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com \
#     scripts/deploy-gcp.sh --with-accounts
#
# Other options: --region, --service. GCP_SAMPLE_WEATHER_IN="SA OM" shows the labelled samples in those
# countries instead of real weather. docs/DEPLOY_GCP.md has the details.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v gcloud >/dev/null; then
  echo "Install the gcloud command first: https://cloud.google.com/sdk/docs/install" >&2
  exit 1
fi

REGION="${GCP_REGION:-us-central1}"
SERVICE="${GCP_SERVICE:-heatguard}"
AR_REPO="${GCP_AR_REPO:-heatguard}"
PROJECT="${GCP_PROJECT:-$(gcloud config get-value project 2>/dev/null || true)}"
RUNTIME_SA="${GCP_RUNTIME_SERVICE_ACCOUNT:-}"
QUOTA_REDIS_HOST="${GCP_QUOTA_REDIS_HOST:-}"
VPC_CONNECTOR="${GCP_VPC_CONNECTOR:-}"
SAMPLE_WEATHER_IN="${GCP_SAMPLE_WEATHER_IN:-}"
CONTACT="${GCP_CONTACT:-}"
WITH_ACCOUNTS=no

while [[ $# -gt 0 ]]; do
  case "$1" in
    --region) REGION="$2"; shift 2 ;;
    --service) SERVICE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --contact) CONTACT="$2"; shift 2 ;;
    --with-accounts) WITH_ACCOUNTS=yes; shift ;;
    -h|--help)
      echo "Usage: scripts/deploy-gcp.sh [--project ID] [--region REGION] [--service NAME] [--contact ADDRESS] [--with-accounts]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "${PROJECT}" || "${PROJECT}" == "(unset)" ]]; then
  echo "Set GCP project: gcloud config set project YOUR_ID  or  GCP_PROJECT=... $0" >&2
  exit 1
fi

address='^[^@[:space:],|]+@[^@[:space:],|]+\.[^@[:space:],|]+$'
if [[ -n "${CONTACT}" && ! "${CONTACT}" =~ ${address} ]]; then
  echo "This is not an email address: ${CONTACT}" >&2
  exit 1
fi

if [[ "${WITH_ACCOUNTS}" == yes ]]; then
  BOUNDARY_ENV="${GCP_BOUNDARY_ENV:-prod}"
  IDENTITY_OBJECT_URI=""  # the bucket for IDENTITY_ENV
else
  BOUNDARY_ENV=demo
  IDENTITY_OBJECT_URI=file:///app/data/identity/no-accounts.db
  QUOTA_REDIS_HOST=""
fi
IDENTITY_ENV="${GCP_IDENTITY_ENV:-${BOUNDARY_ENV}}"

echo "==> Project: ${PROJECT}  Region: ${REGION}  Service: ${SERVICE}  Accounts: ${WITH_ACCOUNTS}"

services=(
  run.googleapis.com
  cloudbuild.googleapis.com
  artifactregistry.googleapis.com
  secretmanager.googleapis.com
  storage.googleapis.com
)
if [[ "${WITH_ACCOUNTS}" == yes ]]; then
  services+=(redis.googleapis.com vpcaccess.googleapis.com servicenetworking.googleapis.com)
fi
gcloud services enable "${services[@]}" --project="${PROJECT}"

if ! gcloud artifacts repositories describe "${AR_REPO}" \
  --location="${REGION}" --project="${PROJECT}" >/dev/null 2>&1; then
  echo "==> Creating Artifact Registry repo ${AR_REPO}"
  gcloud artifacts repositories create "${AR_REPO}" \
    --repository-format=docker \
    --location="${REGION}" \
    --project="${PROJECT}" \
    --description="HeatGuard container images"
fi

random_hex() { od -An -v -N32 -tx1 /dev/urandom | tr -d ' \n'; }

# Make a secret unless it is there already, and let the running service read it.
ensure_secret() {
  local name="$1" value="$2"
  if ! gcloud secrets describe "${name}" --project="${PROJECT}" >/dev/null 2>&1; then
    echo "==> Creating secret ${name}"
    printf '%s' "${value}" | gcloud secrets create "${name}" \
      --project="${PROJECT}" --replication-policy=automatic --data-file=-
  fi
  gcloud secrets add-iam-policy-binding "${name}" --project="${PROJECT}" \
    --member="serviceAccount:${reader}" --role=roles/secretmanager.secretAccessor >/dev/null
}

if [[ "${WITH_ACCOUNTS}" == no ]]; then
  # The service runs as the account it has now, or as the project's default one.
  reader="${RUNTIME_SA}"
  if [[ -z "${reader}" ]]; then
    reader="$(gcloud run services describe "${SERVICE}" --region="${REGION}" --project="${PROJECT}" \
      --format='value(spec.template.spec.serviceAccountName)' 2>/dev/null || true)"
  fi
  if [[ -z "${reader}" ]]; then
    number="$(gcloud projects describe "${PROJECT}" --format='value(projectNumber)')"
    reader="${number}-compute@developer.gserviceaccount.com"
  fi
  # One key and one account, both switched off, because the server refuses an empty list.
  ensure_secret heatguard-demo-hmac-pepper "$(random_hex)"
  ensure_secret heatguard-demo-session-signing "$(random_hex)"
  ensure_secret heatguard-demo-integrator-digests \
    "{\"nobody\":{\"digest\":\"$(random_hex)\",\"key_class\":\"demo\",\"active\":false}}"
  ensure_secret heatguard-demo-identity-snapshot \
    '{"nobody":{"roles":["supervisor"],"sites":["none"],"token_version":0,"active":false}}'
fi

echo "==> Building and deploying via Cloud Build"
gcloud builds submit \
  --project="${PROJECT}" \
  --config=cloudbuild.yaml \
  --substitutions="_REGION=${REGION},_SERVICE=${SERVICE},_AR_REPO=${AR_REPO},_BOUNDARY_ENV=${BOUNDARY_ENV},_IDENTITY_ENV=${IDENTITY_ENV},_IDENTITY_OBJECT_URI=${IDENTITY_OBJECT_URI},_QUOTA_REDIS_HOST=${QUOTA_REDIS_HOST},_VPC_CONNECTOR=${VPC_CONNECTOR},_RUNTIME_SERVICE_ACCOUNT=${RUNTIME_SA},_SAMPLE_WEATHER_IN=${SAMPLE_WEATHER_IN//,/ },_CONTACT=${CONTACT}"

URL="$(gcloud run services describe "${SERVICE}" \
  --region="${REGION}" --project="${PROJECT}" \
  --format='value(status.url)')"

echo ""
echo "Deployed."
echo "  Website:    ${URL}/"
echo "  Dashboard:  ${URL}/dashboard/"
echo "  Contact:    ${CONTACT:-none, so the website has no contact button. Deploy with --contact YOUR_ADDRESS to add one.}"
echo "  Health:     ${URL}/health/ready"
echo ""
echo "To add your own domain, see \"Custom domain\" in docs/DEPLOY_GCP.md."
