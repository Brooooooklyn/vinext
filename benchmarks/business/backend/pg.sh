#!/usr/bin/env bash
# A throwaway Postgres cluster (port 5433) behind pgbouncer (port 6432) for the orders scenario.
#
#   pg.sh start | stop | status | destroy
#
#   PIN_CPU=3        run both servers on these CPUs (a taskset list)
#   BENCH_PGDATA     directory of the cluster; "destroy" deletes it
#   PGBOUNCER_AUTH   md5 (default), trust or scram-sha-256
#
# start creates and seeds the cluster on first use. It only moves servers that already run to
# PIN_CPU. The servers listen on 127.0.0.1 only. Durability is off: a crash can destroy the data.
#
#   postgres://bench:bench@127.0.0.1:6432/bench   pgbouncer, for the app
#   postgres://bench:bench@127.0.0.1:5433/bench   Postgres itself, for psql
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRATCH="${TMPDIR:-/tmp}/vinext-business-bench"
PGDATA="${BENCH_PGDATA:-$SCRATCH/pgdata}"
PGB="$PGDATA/pgbouncer"
PG_PORT=5433
PGB_PORT=6432
PGBOUNCER_AUTH="${PGBOUNCER_AUTH:-md5}"

BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"
[[ -n $BIN ]] || { echo "pg.sh: no Postgres in /usr/lib/postgresql" >&2; exit 1; }
PGBOUNCER="$(PATH="$PATH:/usr/sbin" command -v pgbouncer)" ||
  { echo "pg.sh: pgbouncer is not installed" >&2; exit 1; }

# Runs a command as postgres, because neither server runs as root. The capability lets it pass
# through parent directories that only root may enter, such as a private temporary directory, so
# that nobody has to open those up.
as_postgres() {
  if [[ $EUID -eq 0 ]]; then
    env -i PATH="$BIN:/usr/sbin:/usr/bin:/bin" LC_ALL=C.UTF-8 \
      setpriv --reuid postgres --regid postgres --init-groups \
      --inh-caps +dac_read_search --ambient-caps +dac_read_search -- "$@"
  else
    "$@"
  fi
}

PINNED=()
[[ -z ${PIN_CPU:-} ]] || PINNED=(taskset -c "$PIN_CPU")

# Moves a running server and its children to PIN_CPU.
repin() { # <pid>
  [[ -n ${PIN_CPU:-} ]] || return 0
  local pid
  for pid in "$1" $(pgrep -P "$1" || true); do
    taskset -a -cp "$PIN_CPU" "$pid" >/dev/null 2>&1 || true
  done
}

sql() { PGPASSWORD=bench "$BIN/psql" -X -q -h 127.0.0.1 -p "$PG_PORT" -U bench "$@"; }

postgres_runs() { [[ -f $PGDATA/postmaster.pid ]] && as_postgres "$BIN/pg_ctl" -D "$PGDATA" status >/dev/null; }

# A pid file outlives a killed server, and its pid can belong to another program by now.
pgbouncer_pid() {
  local pid
  pid="$(cat "$PGB/pgbouncer.pid" 2>/dev/null)" || return 1
  [[ "$(cat "/proc/$pid/comm" 2>/dev/null)" == pgbouncer ]] && echo "$pid"
}

wait_for() { # <what> <command...>
  local what="$1"
  shift
  for _ in $(seq 100); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 0.1
  done
  echo "pg.sh: $what did not start; see the logs in $PGDATA" >&2
  return 1
}

create_cluster() {
  echo "Creating a cluster in $PGDATA"
  mkdir -p "$PGDATA"
  chmod 700 "$PGDATA"
  [[ $EUID -ne 0 ]] || chown postgres: "$PGDATA"
  as_postgres "$BIN/initdb" -D "$PGDATA" -U postgres --auth-local=trust --auth-host=scram-sha-256 \
    --no-sync --encoding=UTF8 --locale=C.UTF-8 >/dev/null
  as_postgres tee -a "$PGDATA/postgresql.conf" >/dev/null <<CONF

# --- benchmark ---
listen_addresses = '127.0.0.1'
port = $PG_PORT
unix_socket_directories = '$PGDATA'
max_connections = 60
shared_buffers = 256MB
effective_cache_size = 1GB
work_mem = 8MB
random_page_cost = 1.1
jit = off
# Nothing here has to survive a crash, and nothing may run in the background during a test.
fsync = off
synchronous_commit = off
full_page_writes = off
wal_level = minimal
max_wal_senders = 0
max_wal_size = 2GB
autovacuum = off
CONF
}

seed() {
  echo "Seeding"
  as_postgres "$BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$PGDATA" -p "$PG_PORT" -U postgres \
    -c "CREATE ROLE bench LOGIN PASSWORD 'bench'" -c "CREATE DATABASE bench OWNER bench"
  sql -d bench -v ON_ERROR_STOP=1 -f "$HERE/seed.sql" >/dev/null
  as_postgres touch "$PGDATA/seeded"
}

start_postgres() {
  if postgres_runs; then
    repin "$(head -1 "$PGDATA/postmaster.pid")"
    return
  fi
  [[ -f $PGDATA/PG_VERSION ]] || create_cluster
  # Children inherit the CPUs. The log goes to a file, so no output pipe stays open.
  as_postgres "${PINNED[@]}" "$BIN/pg_ctl" -D "$PGDATA" -l "$PGDATA/postgres.log" -w -t 60 start >/dev/null
  [[ -f $PGDATA/seeded ]] || seed
}

start_pgbouncer() {
  local pid
  if pid="$(pgbouncer_pid)"; then
    repin "$pid"
    return
  fi
  as_postgres mkdir -p "$PGB"
  as_postgres tee "$PGB/userlist.txt" >/dev/null <<<'"bench" "bench"'
  as_postgres tee "$PGB/pgbouncer.ini" >/dev/null <<CONF
[databases]
bench = host=$PGDATA port=$PG_PORT dbname=bench user=bench

[pgbouncer]
listen_addr = 127.0.0.1
listen_port = $PGB_PORT
unix_socket_dir =
auth_type = $PGBOUNCER_AUTH
auth_file = $PGB/userlist.txt
admin_users = bench
pool_mode = transaction
default_pool_size = 20
min_pool_size = 5
max_client_conn = 2000
# Prepared statements work in transaction mode: pgbouncer prepares them on each server connection.
max_prepared_statements = 200
# Workers open one connection per request, so do not log each one.
log_connections = 0
log_disconnections = 0
log_stats = 0
server_idle_timeout = 0
logfile = $PGB/pgbouncer.log
pidfile = $PGB/pgbouncer.pid
CONF
  rm -f "$PGB/pgbouncer.pid"
  as_postgres "${PINNED[@]}" "$PGBOUNCER" -q -d "$PGB/pgbouncer.ini"
  wait_for pgbouncer env PGPASSWORD=bench "$BIN/psql" -X -h 127.0.0.1 -p "$PGB_PORT" -U bench -d bench -c "SELECT 1"
}

status() {
  local pid code=0
  if postgres_runs; then
    pid="$(head -1 "$PGDATA/postmaster.pid")"
    echo "postgres:  running on 127.0.0.1:$PG_PORT (pid $pid, CPUs $(taskset -cp "$pid" | sed 's/.*: //'))"
  else
    echo "postgres:  stopped"
    code=3
  fi
  if pid="$(pgbouncer_pid)"; then
    echo "pgbouncer: running on 127.0.0.1:$PGB_PORT (pid $pid, CPUs $(taskset -cp "$pid" | sed 's/.*: //'))"
  else
    echo "pgbouncer: stopped"
    code=3
  fi
  return $code
}

stop() {
  local pid
  if pid="$(pgbouncer_pid)"; then
    kill "$pid"
    for _ in $(seq 50); do pgbouncer_pid >/dev/null || break; sleep 0.1; done
    if pgbouncer_pid >/dev/null; then kill -9 "$pid"; fi
  fi
  if postgres_runs; then as_postgres "$BIN/pg_ctl" -D "$PGDATA" -m fast -w stop >/dev/null; fi
}

case "${1:-}" in
  start) start_postgres; start_pgbouncer; status ;;
  stop) stop; status || true ;;
  status) status ;;
  destroy)
    stop
    # Never delete a directory that is not a cluster.
    if [[ -f $PGDATA/PG_VERSION ]]; then rm -rf "$PGDATA"; fi
    ;;
  *) sed -n '2,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p}' "${BASH_SOURCE[0]}" >&2; exit 2 ;;
esac
