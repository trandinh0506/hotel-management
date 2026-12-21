.PHONY: up down migrate-up migrate-down sqlc test run build bootstrap seed-demo reconcile-archived-rooms db-analyze

DATABASE_URL ?= postgres://hotel:hotel_dev_pass@localhost:5432/hotel_management?sslmode=disable

up:
	docker compose up -d

down:
	docker compose down

migrate-up:
	@if command -v migrate >/dev/null 2>&1; then \
		migrate -path db/migration -database "$(DATABASE_URL)" up; \
	else \
		docker run --rm --network host -v "$(CURDIR)/db/migration:/migrations" migrate/migrate:v4.17.0 -path=/migrations -database "$(DATABASE_URL)" up; \
	fi

migrate-down:
	@if command -v migrate >/dev/null 2>&1; then \
		migrate -path db/migration -database "$(DATABASE_URL)" down 1; \
	else \
		docker run --rm --network host -v "$(CURDIR)/db/migration:/migrations" migrate/migrate:v4.17.0 -path=/migrations -database "$(DATABASE_URL)" down 1; \
	fi

sqlc:
	sqlc generate

test:
	go test -race ./...

build:
	go build ./cmd/api ./cmd/bootstrap ./cmd/seed-demo ./cmd/reconcile-archived-rooms

bootstrap:
	DATABASE_URL="$(DATABASE_URL)" \
	BOOTSTRAP_ADMIN_EMAIL="$${BOOTSTRAP_ADMIN_EMAIL:-admin@hotel.local}" \
	BOOTSTRAP_ADMIN_PASSWORD="$${BOOTSTRAP_ADMIN_PASSWORD:-AdminPass123!}" \
	BOOTSTRAP_ADMIN_NAME="$${BOOTSTRAP_ADMIN_NAME:-System Administrator}" \
	go run ./cmd/bootstrap

seed-demo:
	APP_ENV="$${APP_ENV:-development}" DATABASE_URL="$(DATABASE_URL)" go run ./cmd/seed-demo

reconcile-archived-rooms:
	DATABASE_URL="$(DATABASE_URL)" go run ./cmd/reconcile-archived-rooms $(ARGS)

run:
	go run ./cmd/api

db-analyze:
	docker exec -i hotel-postgres psql -U "$${POSTGRES_USER:-hotel}" -d "$${POSTGRES_DB:-hotel_management}" < scripts/db-analyze.sql
