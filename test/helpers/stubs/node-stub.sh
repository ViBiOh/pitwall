#!/bin/sh
if [ "$1" = -e ]; then
  case "$2" in
    *versions.node*)
      if [ -n "${STUB_NODE_VERSION_FAIL:-}" ]; then
        exit 1
      fi
      printf '%s' "${STUB_NODE_VERSION-26.1.0}"
      exit 0
      ;;
    *STRIPPED_ENV*)
      if [ -n "${STUB_LISTING_FAIL:-}" ]; then
        exit 1
      fi
      if [ -n "${STUB_LISTING+set}" ]; then
        printf '%s\n' "$STUB_LISTING"
        exit 0
      fi
      ;;
  esac
  exec "$REAL_NODE" "$@"
fi
for arg; do
  printf '%s\0' "$arg"
done >> "$STUB_NODE_LOG"
printf '\036' >> "$STUB_NODE_LOG"
env > "$STUB_NODE_ENV"
case "$2" in
  url) echo 'http://localhost:33044/#token=stub' ;;
  logfile) printf '%s\n' "$STUB_LOGFILE" ;;
  status) printf '%s\n' "$STUB_STATUS" ;;
esac
