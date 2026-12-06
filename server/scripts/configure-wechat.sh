#!/bin/sh
set -eu

compose_root="${COMPOSE_ROOT:-/opt/life-list}"
env_file="$compose_root/.env"

if [ ! -f "$env_file" ]; then
  echo "missing $env_file" >&2
  exit 1
fi

printf 'WeChat AppID: '
IFS= read -r app_id
if ! printf '%s' "$app_id" | grep -Eq '^wx[0-9A-Za-z]{16}$'; then
  echo 'AppID format is invalid' >&2
  exit 1
fi

printf 'WeChat AppSecret: '
restore_echo() {
  stty echo 2>/dev/null || true
}
trap restore_echo EXIT INT TERM
stty -echo
IFS= read -r app_secret
restore_echo
trap - EXIT INT TERM
printf '\n'
if ! printf '%s' "$app_secret" | grep -Eq '^[0-9A-Za-z_-]{16,128}$'; then
  echo 'AppSecret format is invalid' >&2
  exit 1
fi

printf 'Reminder template ID (leave blank to configure later): '
IFS= read -r template_id
if [ -n "$template_id" ] && ! printf '%s' "$template_id" | grep -Eq '^[0-9A-Za-z_-]{1,128}$'; then
  echo 'Reminder template ID format is invalid' >&2
  exit 1
fi

temporary="$(mktemp)"
trap 'rm -f "$temporary"' EXIT INT TERM
awk -v app_id="$app_id" -v app_secret="$app_secret" -v template_id="$template_id" '
  /^WECHAT_APP_ID=/ { print "WECHAT_APP_ID=" app_id; next }
  /^WECHAT_APP_SECRET=/ { print "WECHAT_APP_SECRET=" app_secret; next }
  /^REMINDER_TEMPLATE_ID=/ { print "REMINDER_TEMPLATE_ID=" template_id; next }
  { print }
' "$env_file" > "$temporary"
chmod 600 "$temporary"
mv "$temporary" "$env_file"
trap - EXIT INT TERM

cd "$compose_root"
docker compose -f docker-compose.yml -f docker-compose.staging.yml up -d --force-recreate api worker
echo 'WeChat runtime configuration updated.'
