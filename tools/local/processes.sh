#!/usr/bin/env bash
# The services in several processes on this machine, without containers (npm run allremote, npm run clusters): each
# process of the mode (node index.js <mode> <process>) and the gateway (node gateway <mode>) are started together, as
# the containers of npm run dockers. The lines of each one start with its name. When one of them ends, or on Ctrl+C,
# all of them are stopped.
#
# from src/: bash ../tools/local/processes.sh clusters

mode="$1"

# the processes of the mode: accounts events classes-locations groups-schedules
names=$(node -e "
  const processes = require('./services/config.services.js').getProcesses(process.argv[1]) || [];
  console.log(processes.map((serviceProcess) => serviceProcess.name).join(' '));
" "$mode")
if [ -z "$names" ] || [ "$names" = "all" ]; then
  echo "Expected a mode of several processes (allremote, clusters), not '$mode' (one process: npm start)"
  exit 1
fi

pids=""

# start a command: its lines start with the name ('[events] ...'), its process is kept
start() {
  local name="$1"
  shift
  "$@" > >(awk -v prefix="[$name] " '{ print prefix $0; fflush() }') 2>&1 &
  pids="$pids $!"
}

# stop all of them
stop() {
  kill $pids 2>/dev/null
  wait
}
trap 'stop; exit 0' INT TERM

# each process trusts only the gateway as a proxy (on this machine)
for name in $names; do
  start "$name" env SMALL_API_TRUST_PROXY=loopback node index.js "$mode" "$name"
done
start gateway node gateway "$mode"

# one of them ended (it failed to start, or later): the application does not work without it
while true; do
  for pid in $pids; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "A process ended: all the processes are stopped"
      stop
      exit 1
    fi
  done
  sleep 1
done
