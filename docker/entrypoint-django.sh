#!/bin/sh
set -e
cd /app/backend
python manage.py migrate --noinput

if [ "${DJANGO_USE_RUNSERVER:-0}" = "1" ]; then
  exec python manage.py runserver 0.0.0.0:8000
fi

python manage.py collectstatic --noinput

# EE getInfo() / cartographie peut dépasser 30s : aligner avec nginx proxy_read_timeout (180s).
GTO="${GUNICORN_TIMEOUT:-120}"

if [ "${GUNICORN_RELOAD:-0}" = "1" ]; then
  exec gunicorn config.wsgi:application \
    --bind 0.0.0.0:8000 \
    --timeout "$GTO" \
    --reload \
    --reload-engine "${GUNICORN_RELOAD_ENGINE:-poll}" \
    --workers "${GUNICORN_WORKERS:-1}"
else
  exec gunicorn config.wsgi:application \
    --bind 0.0.0.0:8000 \
    --timeout "$GTO" \
    --workers "${GUNICORN_WORKERS:-3}"
fi
