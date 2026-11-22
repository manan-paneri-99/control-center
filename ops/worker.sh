#!/bin/sh
# Manage the Jarvis launchd jobs:
#   ops/worker.sh start|stop|restart|status|logs|install [worker|voice|all]   (default: all; logs: worker)
set -eu

DOMAIN="gui/$(id -u)"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
CMD="${1:-}"
TARGET="${2:-all}"

case "$TARGET" in
  worker | voice) JOBS="$TARGET" ;;
  all) JOBS="worker voice" ;;
  *) echo "unknown target: $TARGET (worker|voice|all)" >&2; exit 1 ;;
esac

label() { echo "com.jarvis.$1"; }
plist() { echo "$HOME/Library/LaunchAgents/$(label "$1").plist"; }
loaded() { launchctl print "$DOMAIN/$(label "$1")" >/dev/null 2>&1; }

for job in $JOBS; do
  case "$CMD" in
    install)
      mkdir -p "$REPO/logs"
      sed -e "s|__NODE__|$(command -v node)|" -e "s|__UV__|$(command -v uv || echo "$HOME/.local/bin/uv")|" \
        -e "s|__REPO__|$REPO|g" "$REPO/ops/launchd/$(label "$job").plist" >"$(plist "$job")"
      if loaded "$job"; then launchctl bootout "$DOMAIN/$(label "$job")"; fi
      launchctl bootstrap "$DOMAIN" "$(plist "$job")"
      echo "$job: installed and started"
      ;;
    start)
      if loaded "$job"; then echo "$job: already running"; else launchctl bootstrap "$DOMAIN" "$(plist "$job")" && echo "$job: started"; fi
      ;;
    stop)
      if loaded "$job"; then
        launchctl bootout "$DOMAIN/$(label "$job")"
        while loaded "$job"; do sleep 0.2; done
        echo "$job: stopped"
      else echo "$job: not running"; fi
      ;;
    restart)
      if loaded "$job"; then launchctl kickstart -k "$DOMAIN/$(label "$job")" && echo "$job: restarted"; else launchctl bootstrap "$DOMAIN" "$(plist "$job")" && echo "$job: started"; fi
      ;;
    status)
      if loaded "$job"; then echo "$job:"; launchctl print "$DOMAIN/$(label "$job")" | grep -E "^\s(state|pid|runs|last exit code) ="; else echo "$job: not running"; fi
      ;;
    logs)
      [ "$TARGET" = all ] && job=worker
      exec tail -n 50 -f "$REPO/logs/$job.log"
      ;;
    *)
      echo "usage: $0 start|stop|restart|status|logs|install [worker|voice|all]" >&2
      exit 1
      ;;
  esac
done
