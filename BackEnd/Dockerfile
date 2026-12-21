# syntax=docker/dockerfile:1.7

FROM golang:1.26-alpine AS builder

WORKDIR /src
RUN apk add --no-cache git ca-certificates

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/api ./cmd/api && \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/bootstrap ./cmd/bootstrap && \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/seed-demo ./cmd/seed-demo && \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/reconcile-archived-rooms ./cmd/reconcile-archived-rooms

FROM migrate/migrate:v4.17.0 AS migrator

FROM alpine:3.21

# tzdata is required for time.LoadLocation("Asia/Ho_Chi_Minh") at startup.
RUN apk add --no-cache ca-certificates tzdata wget && \
    addgroup -S appgroup && adduser -S appuser -G appgroup

WORKDIR /app

COPY --from=builder /out/api /usr/local/bin/api
COPY --from=builder /out/bootstrap /usr/local/bin/bootstrap
COPY --from=builder /out/seed-demo /usr/local/bin/seed-demo
COPY --from=builder /out/reconcile-archived-rooms /usr/local/bin/reconcile-archived-rooms
COPY --from=migrator /usr/local/bin/migrate /usr/local/bin/migrate
COPY --chown=appuser:appgroup db/migration /app/db/migration

USER appuser

EXPOSE 8080

ENTRYPOINT ["/usr/local/bin/api"]
