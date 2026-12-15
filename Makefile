.PHONY: help dev dev-stop test lint fmt typecheck mt-iso audit-deps db-upgrade db-revision seed seed-demo seed-timmins simulate-year clean

help:
	@echo "CityWater make targets:"
	@echo "  dev            Start the local stack (postgres, redis, minio, pg_tileserv) in the background."
	@echo "  dev-stop       Stop the local stack."
	@echo "  test           Run backend + frontend tests."
	@echo "  lint           Run ruff + eslint."
	@echo "  fmt            Run ruff format + prettier."
	@echo "  typecheck      Run frontend TypeScript typecheck (tsc --noEmit)."
	@echo "  mt-iso         Run the multi-tenant isolation static scan."
	@echo "  audit-deps     Audit locked backend (pip-audit) and frontend (npm audit) dependencies."
	@echo "  db-upgrade     Apply pending Alembic migrations."
	@echo "  db-revision    Create a new migration. Usage: make db-revision NAME=add_assets"
	@echo "  seed-demo      Seed the local demo tenant."
	@echo "  seed-timmins   Wipe demo tenant, seed Timmins network, and simulate 12 months."
	@echo "  simulate-year  Backfill a year of synthetic activity into the demo tenant."
	@echo "  seed           Alias for seed-demo."
	@echo "  clean          Remove caches and build artifacts."

dev:
	docker compose -f infra/docker-compose.yml up -d
	@echo ""
	@echo "Local stack up. Run the dev servers in two terminals:"
	@echo "  cd backend  && uv run flask --app app.wsgi run --debug --port 5000"
	@echo "  cd frontend && npm run dev"

dev-stop:
	docker compose -f infra/docker-compose.yml down

test:
	cd backend && uv run pytest
	cd frontend && npm test

lint:
	cd backend && uv run ruff check .
	cd frontend && npm run lint

fmt:
	cd backend && uv run ruff format .
	cd frontend && npm run format

typecheck:
	cd frontend && npx tsc --noEmit

mt-iso:
	python3 tools/audit/mt_iso_scan.py

audit-deps:
	cd backend && uv export --no-hashes --no-dev | uv tool run pip-audit -r /dev/stdin
	cd frontend && npm audit --omit=dev

db-upgrade:
	cd backend && uv run flask --app app.wsgi db upgrade

db-revision:
	@if [ -z "$(NAME)" ]; then echo "Usage: make db-revision NAME=<description>"; exit 1; fi
	cd backend && uv run flask --app app.wsgi db revision --autogenerate -m "$(NAME)"

seed-demo:
	cd backend && uv run flask --app app.wsgi seed-demo

seed-timmins:
	cd backend && uv run flask --app app.wsgi wipe-demo-data --tenant demo --yes && uv run flask --app app.wsgi seed-timmins-network --tenant demo --seed 42 && uv run flask --app app.wsgi simulate-timmins-year --tenant demo --seed 42 --months 12 --scale 1.0

simulate-year:
	cd backend && uv run flask --app app.wsgi simulate-year

# Legacy alias kept for muscle memory.
seed: seed-demo

clean:
	find . -type d -name __pycache__ -exec rm -rf {} + 2>/dev/null || true
	find . -type d -name .pytest_cache -exec rm -rf {} + 2>/dev/null || true
	find . -type d -name .ruff_cache -exec rm -rf {} + 2>/dev/null || true
	rm -rf backend/dist backend/build backend/*.egg-info
	rm -rf frontend/dist frontend/.vite
