#!/bin/sh
set -e

# Wait for PostgreSQL to be ready
echo "Waiting for PostgreSQL..."
until pg_isready -h postgres -U syncrohws > /dev/null 2>&1; do
  echo "PostgreSQL is unavailable - sleeping"
  sleep 1
done

echo "PostgreSQL is ready!"

# Database migrations run inside the server start (src/db/migrate.ts).
echo "Starting backend..."
cd /app/apps/backend
npm run dev
