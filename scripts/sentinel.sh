#!/usr/bin/env bash
# Brisbane Sentinel local launcher (macOS). Serves the app on your Wi-Fi/LAN.
#   scripts/sentinel.sh [start|stop|restart|status|logs|open]   (default: start + open browser)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8787}"
RUN="$ROOT/data/run"
PIDFILE="$RUN/server.pid"
LOG="$RUN/server.log"
# Finder-launched shells have a minimal PATH; prefer the user's node (~/.local/bin), then Homebrew.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
mkdir -p "$RUN"
cd "$ROOT"

healthy() { curl -fsS -m 2 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; }
listener_pid() { lsof -nP -t -iTCP:"${PORT}" -sTCP:LISTEN 2>/dev/null | head -1 || true; }

lan_ip() {
  local ip dev
  ip="$(ipconfig getifaddr en0 2>/dev/null || true)"
  if [[ -z "$ip" ]]; then
    dev="$(route -n get default 2>/dev/null | awk '/interface:/{print $2}')"
    [[ -n "$dev" ]] && ip="$(ipconfig getifaddr "$dev" 2>/dev/null || true)"
  fi
  echo "${ip:-}"
}

print_urls() {
  local ip host
  ip="$(lan_ip)"
  host="$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
  echo
  echo "  Brisbane Sentinel is running"
  echo "  This Mac:        http://localhost:${PORT}"
  [[ -n "$ip" ]] && echo "  On your Wi-Fi:   http://$ip:${PORT}"
  echo "  Bonjour name:    http://$host.local:${PORT}"
  echo "  Logs:            $LOG"
  echo "  Stop:            $0 stop"
  echo
}

check_firewall() {
  local fw=/usr/libexec/ApplicationFirewall/socketfilterfw node_bin
  [[ -x "$fw" ]] || return 0
  "$fw" --getglobalstate 2>/dev/null | grep -q "enabled" || return 0
  node_bin="$(node -p 'process.execPath')"
  if "$fw" --getappblocked "$node_bin" 2>/dev/null | grep -q "blocked"; then
    echo "  ! The macOS firewall blocks incoming connections to $node_bin,"
    echo "    so other devices on your Wi-Fi can't connect. To allow it, run once:"
    echo "    sudo $fw --unblockapp \"$node_bin\""
  fi
}

needs_build() {
  [[ ! -f web/dist/index.html ]] && return 0
  [[ -n "$(find web/src web/index.html web/vite.config.ts shared -newer web/dist/index.html -type f 2>/dev/null | head -1)" ]]
}

start() {
  if healthy; then
    echo "Already running on port ${PORT}."
    return 0
  fi
  if [[ -n "$(listener_pid)" ]]; then
    echo "Port ${PORT} is in use by another process (pid $(listener_pid)). Set PORT=... or stop it first." >&2
    exit 1
  fi
  [[ -d node_modules ]] || { echo "Installing dependencies..."; npm install --no-audit --no-fund; }
  if needs_build; then echo "Building web app..."; npm run build >/dev/null; fi

  echo "Starting server on port ${PORT}..."
  PORT="${PORT}" nohup npm start >>"$LOG" 2>&1 &
  echo $! >"$PIDFILE"
  disown || true

  for _ in $(seq 1 60); do
    healthy && break
    sleep 1
  done
  if ! healthy; then
    echo "Server didn't come up within 60s — see $LOG" >&2
    tail -20 "$LOG" >&2
    exit 1
  fi
  # Keep the Mac from idle-sleeping while the server runs (display can still sleep).
  pid="$(listener_pid)"
  [[ -n "$pid" ]] && { nohup caffeinate -i -w "$pid" >/dev/null 2>&1 & disown || true; }
  check_firewall
}

stop() {
  local pid
  pid="$(listener_pid)"
  if [[ -z "$pid" ]]; then
    echo "Not running."
  else
    # Stop the whole tree (npm -> tsx -> node) started for this port.
    pkill -TERM -P "$pid" 2>/dev/null || true
    kill -TERM "$pid" 2>/dev/null || true
    [[ -f "$PIDFILE" ]] && kill -TERM "$(cat "$PIDFILE")" 2>/dev/null || true
    for _ in $(seq 1 10); do [[ -z "$(listener_pid)" ]] && break; sleep 1; done
    [[ -n "$(listener_pid)" ]] && kill -KILL "$(listener_pid)" 2>/dev/null || true
    echo "Stopped."
  fi
  rm -f "$PIDFILE"
}

case "${1:-start}" in
  start) start; print_urls; open "http://localhost:${PORT}" ;;
  stop) stop ;;
  restart) stop; start; print_urls ;;
  status) if healthy; then print_urls; else echo "Not running."; fi ;;
  logs) tail -f "$LOG" ;;
  open) healthy || start; open "http://localhost:${PORT}" ;;
  *) echo "Usage: $0 [start|stop|restart|status|logs|open]" >&2; exit 2 ;;
esac
