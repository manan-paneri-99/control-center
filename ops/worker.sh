#!/bin/sh
# Manage the Jarvis worker launchd job: ops/worker.sh start|stop|restart|status|logs|install
set -eu

LABEL=com.jarvis.worker
DOMAIN="gui/$(id -u)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

case "${1:-}" in
  install)
    mkdir -p "$REPO/logs"
    sed -e "s|__NODE__|$(command -v node)|" -e "s|__REPO__|$REPO|g" \
      "$REPO/ops/launchd/$LABEL.plist" >"$PLIST"
    if loaded; then launchctl bootout "$DOMAIN/$LABEL"; fi
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "installed and started ($PLIST)"
    ;;
  start)
    if loaded; then echo "already running"; else launchctl bootstrap "$DOMAIN" "$PLIST" && echo "started"; fi
    ;;
  stop)
    if loaded; then launchctl bootout "$DOMAIN/$LABEL" && echo "stopped"; else echo "not running"; fi
    ;;
  restart)
    if loaded; then launchctl kickstart -k "$DOMAIN/$LABEL" && echo "restarted"; else launchctl bootstrap "$DOMAIN" "$PLIST" && echo "started"; fi
    ;;
  status)
    if loaded; then launchctl print "$DOMAIN/$LABEL" | grep -E "^\s(state|pid|runs|last exit code) ="; else echo "not running"; fi
    ;;
  logs)
    tail -n 50 -f "$REPO/logs/worker.log"
    ;;
  *)
    echo "usage: $0 start|stop|restart|status|logs|install" >&2
    exit 1
    ;;
esac
