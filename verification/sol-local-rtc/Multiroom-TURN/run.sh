#!/usr/bin/env bash
# Local development fixture only. HTTP and TURN bind exclusively to 127.0.0.1.
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "$0")" && pwd)"
: "${UAP_RTC_ROOT:?Set the absolute compiled project path}"
: "${PLAYWRIGHT_MODULE:?Set the absolute Playwright module path}"
: "${CHROMIUM_EXECUTABLE_PATH:?Set the absolute Chromium executable path}"
fixture_state="$(mktemp -d)"
turn_pid=
cleanup() {
  if [[ -n "$turn_pid" ]]; then
    kill "$turn_pid" 2>/dev/null || true
    wait "$turn_pid" 2>/dev/null || true
  fi
  rm -rf -- "$fixture_state"
}
trap cleanup EXIT
fixture_port="${UAP_TURN_TEST_PORT:-15449}"
[[ "$fixture_port" =~ ^[1-9][0-9]{3,4}$ ]] && ((fixture_port < 15999))
export UAP_TURN_PROFILE="$fixture_state/browser"
export UAP_TURN_USER=local-test
export UAP_TURN_SECRET="$(openssl rand -hex 24)"
export UAP_TURN_URL="turns:127.0.0.1:$fixture_port?transport=tcp"
mkdir -p "$UAP_TURN_PROFILE/.pki/nssdb"
openssl req -x509 -newkey rsa:2048 -noenc -days 2   -keyout "$fixture_state/key.pem" -out "$fixture_state/cert.pem"   -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 2>/dev/null
certutil -N -d "sql:$UAP_TURN_PROFILE/.pki/nssdb" --empty-password
certutil -A -d "sql:$UAP_TURN_PROFILE/.pki/nssdb" -n local-turn-fixture -t 'C,,' -i "$fixture_state/cert.pem"
"${UAP_TURN_SERVER:-turnserver}" -n --listening-ip 127.0.0.1 --relay-ip 127.0.0.1   --listening-port "$((fixture_port - 1))" --tls-listening-port "$fixture_port" --min-port 16010 --max-port 16040   --cert "$fixture_state/cert.pem" --pkey "$fixture_state/key.pem"   --allow-loopback-peers --no-multicast-peers --no-cli --no-dtls --no-udp --no-tcp-relay --relay-threads 1   --realm local.test --lt-cred-mech --user "$UAP_TURN_USER:$UAP_TURN_SECRET"   --userdb "$fixture_state/turn.sqlite" --pidfile "$fixture_state/turn.pid" --log-file stdout > "$fixture_state/turn.log" 2>&1 &
turn_pid=$!
for i in {1..30}; do
  kill -0 "$turn_pid"
  if timeout 1 openssl s_client -connect "127.0.0.1:$fixture_port" -CAfile "$fixture_state/cert.pem"     -verify_return_error -verify_ip 127.0.0.1 </dev/null > "$fixture_state/tls.log" 2>&1; then break; fi
  sleep .1
done
grep -F 'Verification: OK' "$fixture_state/tls.log"
node --version
node "$script_dir/browser.mjs"
