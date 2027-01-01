#!/usr/bin/env bash
# Put the image that Cloud Build has just pushed on Cloud Run.
# cloudbuild.yaml runs this as its last step and passes every setting as an environment variable.
set -euo pipefail

: "${PROJECT:?}" "${REGION:?}" "${SERVICE:?}" "${IMAGE:?}" "${TAG:?}" "${BOUNDARY_ENV:?}"
where=(--region="${REGION}" --project="${PROJECT}")

digest="$(gcloud artifacts docker images describe "${IMAGE}:${TAG}" --format='get(image_summary.digest)')"
echo "Deploying ${IMAGE}@${digest}"

settings=(
  HEATGUARD_ENV=production
  HEATGUARD_LIVE_WEATHER=1
  HEATGUARD_DATA_DIR=/app/data
  HEATGUARD_CACHE_DIR=/var/cache/heatguard
  HEATGUARD_STATIC_DIR=/app/static
  HEATGUARD_LANDING_DIR=/app/landing
  NUMBA_CACHE_DIR=/tmp/numba_cache
  # The service's own address isn't known until it is up, so this stands in for a few seconds.
  HEATGUARD_CORS_ORIGINS=https://invalid.invalid
  HEATGUARD_AUTH_MODE=dual
  HEATGUARD_IDENTITY_OBJECT_URI="${IDENTITY_OBJECT_URI:-gs://${PROJECT}-${IDENTITY_ENV:-${BOUNDARY_ENV}}-identity/identity/heatguard-identity.db}"
  HEATGUARD_IDENTITY_REFRESH_SECONDS=300
  HEATGUARD_QUOTA_CAPACITY=10000
  HEATGUARD_QUOTA_REFILL_PER_SEC=1000
  HEATGUARD_QUOTA_REDIS_CONNECT_TIMEOUT=0.05
  HEATGUARD_QUOTA_REDIS_COMMAND_TIMEOUT=0.05
  HEATGUARD_QUOTA_REDIS_BREAKER_FAILURES=3
  HEATGUARD_QUOTA_REDIS_BREAKER_COOLDOWN_SEC=5
)
# The address behind the website's "Contact us" button. Without one there is no button.
if [ -n "${CONTACT:-}" ]; then
  settings+=(HEATGUARD_CONTACT="${CONTACT}")
fi
# Countries whose sites get the labelled samples instead of real weather, such as "SA OM".
if [ -n "${SAMPLE_WEATHER_IN:-}" ]; then
  settings+=(HEATGUARD_SAMPLE_WEATHER_IN="${SAMPLE_WEATHER_IN}")
fi

# Only the names are here. Secret Manager holds the values, and the server won't start without them.
secrets="HEATGUARD_API_KEY_PEPPER=heatguard-${BOUNDARY_ENV}-hmac-pepper:latest"
secrets+=",HEATGUARD_API_KEY_DIGESTS=heatguard-${BOUNDARY_ENV}-integrator-digests:latest"
secrets+=",HEATGUARD_SESSION_SIGNING_SECRET=heatguard-${BOUNDARY_ENV}-session-signing:latest"
secrets+=",HEATGUARD_IDENTITY_SNAPSHOT=heatguard-${BOUNDARY_ENV}-identity-snapshot:latest"

# The shared quota store is on a private network, and the connector to it costs money every month.
# Without that store each copy of the server keeps its own count, and no connector is needed.
if [ -n "${QUOTA_REDIS_HOST:-}" ]; then
  settings+=(HEATGUARD_QUOTA_REDIS_URL="redis://${QUOTA_REDIS_HOST}:6379/0")
  options=(--vpc-connector="${VPC_CONNECTOR:-heatguard-${BOUNDARY_ENV}-quota}" --vpc-egress=private-ranges-only)
else
  options=(--clear-vpc-connector)
fi
if [ -n "${RUNTIME_SERVICE_ACCOUNT:-}" ]; then
  options+=(--service-account="${RUNTIME_SERVICE_ACCOUNT}")
fi

# ^|^ makes | the separator, because an address has an @ in it.
printf -v joined '|%s' "${settings[@]}"
gcloud run deploy "${SERVICE}" "${where[@]}" \
  --image="${IMAGE}@${digest}" \
  --platform=managed \
  --allow-unauthenticated \
  --memory=1Gi \
  --cpu=1 \
  --cpu-boost \
  --min-instances=0 \
  --max-instances=3 \
  --timeout=120 \
  "${options[@]}" \
  --set-secrets="${secrets}" \
  --set-env-vars="^|^${joined:1}" \
  --add-volume=name=hg-cache,type=in-memory,size-limit=256Mi \
  --add-volume-mount=volume=hg-cache,mount-path=/var/cache/heatguard \
  --add-volume=name=hg-tmp,type=in-memory,size-limit=128Mi \
  --add-volume-mount=volume=hg-tmp,mount-path=/tmp \
  --startup-probe=initialDelaySeconds=0,timeoutSeconds=3,periodSeconds=3,failureThreshold=40,httpGet.port=8080,httpGet.path=/health/ready \
  --liveness-probe=timeoutSeconds=5,periodSeconds=30,failureThreshold=3,httpGet.port=8080,httpGet.path=/health/live

url="$(gcloud run services describe "${SERVICE}" "${where[@]}" --format='value(status.url)')"
origins="${url}"
extra="$(printf '%s' "${CORS_ORIGINS:-}" | tr -d '[:space:]')"
if [ -n "${extra}" ]; then
  origins="${url},${extra}"
fi
echo "Only these sites may call the API from a browser: ${origins}"
# ^@^ makes @ the separator, because a list of origins has commas in it.
gcloud run services update "${SERVICE}" "${where[@]}" \
  --update-env-vars="^@^HEATGUARD_CORS_ORIGINS=${origins}"
