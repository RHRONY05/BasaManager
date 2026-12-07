#!/usr/bin/env bash
# Writes one line every 5 seconds to the file given as $1: time, memory used in percent (total - available), load average.
# Started and stopped by run-staging.sh; harmless to run by hand (Ctrl-C to stop).
OUT="${1:?usage: mem-watch.sh <output file>}"
while true; do
  total=$(awk '/MemTotal/{print $2}' /proc/meminfo)
  avail=$(awk '/MemAvailable/{print $2}' /proc/meminfo)
  pct=$(awk -v t="$total" -v a="$avail" 'BEGIN{printf "%.1f", (t-a)*100/t}')
  echo "$(date +%T) used_pct=$pct avail_mb=$((avail / 1024)) load=$(cut -d' ' -f1 /proc/loadavg)" >> "$OUT"
  sleep 5
done
