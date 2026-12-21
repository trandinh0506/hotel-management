package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
	auditapp "github.com/trandinh0506/hotel-management/backend/internal/modules/audit/application"
	auditpg "github.com/trandinh0506/hotel-management/backend/internal/modules/audit/persistence/postgres"
	bookingapp "github.com/trandinh0506/hotel-management/backend/internal/modules/booking/application"
	bookingpg "github.com/trandinh0506/hotel-management/backend/internal/modules/booking/persistence/postgres"
	bookingredis "github.com/trandinh0506/hotel-management/backend/internal/modules/booking/persistence/redis"
	identityapp "github.com/trandinh0506/hotel-management/backend/internal/modules/identity/application"
	identitypg "github.com/trandinh0506/hotel-management/backend/internal/modules/identity/persistence/postgres"
	peopleapp "github.com/trandinh0506/hotel-management/backend/internal/modules/people/application"
	peoplepg "github.com/trandinh0506/hotel-management/backend/internal/modules/people/persistence/postgres"
	pricingapp "github.com/trandinh0506/hotel-management/backend/internal/modules/pricing/application"
	pricingpg "github.com/trandinh0506/hotel-management/backend/internal/modules/pricing/persistence/postgres"
	propertyapp "github.com/trandinh0506/hotel-management/backend/internal/modules/property/application"
	propertypg "github.com/trandinh0506/hotel-management/backend/internal/modules/property/persistence/postgres"
	rbacapp "github.com/trandinh0506/hotel-management/backend/internal/modules/rbac/application"
	rbacpg "github.com/trandinh0506/hotel-management/backend/internal/modules/rbac/persistence/postgres"
	walletapp "github.com/trandinh0506/hotel-management/backend/internal/modules/wallet/application"
	walletpg "github.com/trandinh0506/hotel-management/backend/internal/modules/wallet/persistence/postgres"
	"github.com/trandinh0506/hotel-management/backend/internal/platform/clock"
	"github.com/trandinh0506/hotel-management/backend/internal/platform/config"
	"github.com/trandinh0506/hotel-management/backend/internal/platform/db"
	"github.com/trandinh0506/hotel-management/backend/internal/platform/id"
	"github.com/trandinh0506/hotel-management/backend/internal/platform/logging"
	platformredis "github.com/trandinh0506/hotel-management/backend/internal/platform/redis"
)

type archivedRoomCandidate struct {
	ID         uuid.UUID
	Code       string
	Name       string
	ArchivedAt time.Time
}

func main() {
	apply := flag.Bool("apply", false, "Apply cancellations, 100% wallet refunds, and enqueue apology emails (default is dry-run)")
	reason := flag.String("reason", "Phòng đã ngừng khai thác và được lưu trữ trên hệ thống", "Cancellation reason recorded in history and apology email")
	timeout := flag.Duration("timeout", 2*time.Minute, "Maximum execution timeout")
	flag.Parse()

	appEnv := strings.TrimSpace(os.Getenv("APP_ENV"))
	if appEnv == "" {
		appEnv = config.EnvDevelopment
	}
	logger := logging.New(appEnv, os.Stdout)
	slog.SetDefault(logger)

	ctx, cancel := context.WithTimeout(context.Background(), *timeout)
	defer cancel()

	if err := runReconcile(ctx, *apply, strings.TrimSpace(*reason), os.LookupEnv, logger); err != nil {
		logger.Error("reconcile-archived-rooms failed", slog.Any("error", err))
		os.Exit(1)
	}
}

func runReconcile(
	ctx context.Context,
	apply bool,
	reason string,
	lookup func(string) (string, bool),
	logger *slog.Logger,
) error {
	dbURL, ok := lookup("DATABASE_URL")
	if !ok || strings.TrimSpace(dbURL) == "" {
		return fmt.Errorf("missing required env DATABASE_URL")
	}

	pool, err := db.NewPool(ctx, db.PoolConfig{
		DatabaseURL:     strings.TrimSpace(dbURL),
		MaxConns:        5,
		MinConns:        1,
		ApplicationName: "reconcile-archived-rooms",
		Logger:          logger,
	})
	if err != nil {
		return fmt.Errorf("connect database: %w", err)
	}
	defer pool.Close()

	txRunner := db.NewTxRunner(pool)
	sysClock := clock.NewSystem()
	idGen := id.NewUUIDGenerator()

	auditSvc := auditapp.NewService(auditpg.NewRepository(pool), sysClock, idGen)
	identitySvc := identityapp.NewService(txRunner, identitypg.NewRepository(pool), auditSvc, auditSvc, sysClock, idGen)
	rbacSvc := rbacapp.NewService(txRunner, rbacpg.NewRepository(pool), identitySvc, auditSvc, sysClock, idGen)
	peopleSvc := peopleapp.NewService(txRunner, peoplepg.NewRepository(pool), identitySvc, rbacSvc, auditSvc, auditSvc, sysClock, idGen)
	propertySvc := propertyapp.NewService(txRunner, propertypg.NewRepository(pool), rbacSvc, auditSvc, sysClock, idGen)
	pricingSvc := pricingapp.NewService(txRunner, pricingpg.NewRepository(pool), propertySvc, rbacSvc, auditSvc, sysClock, idGen)
	bookingSvc := bookingapp.NewService(txRunner, bookingpg.NewRepository(pool), propertySvc, propertySvc, pricingSvc, peopleSvc, rbacSvc, auditSvc, auditSvc, sysClock, idGen).
		WithLogger(logger)

	if redisURL, hasRedis := lookup("REDIS_URL"); hasRedis && strings.TrimSpace(redisURL) != "" {
		redisClient, err := platformredis.NewClient(strings.TrimSpace(redisURL))
		if err != nil {
			logger.Warn("redis connection failed; continuing without redis hold cleanup", slog.Any("error", err))
		} else {
			defer redisClient.Close()
			bookingSvc.WithHoldStore(bookingredis.NewHoldStore(redisClient))
		}
	}

	walletSvc := walletapp.NewService(txRunner, walletpg.NewRepository(pool), peopleSvc, bookingSvc, rbacSvc, auditSvc, auditSvc, sysClock, idGen).
		WithDepositSettingsReader(propertySvc).
		WithLogger(logger)
	bookingSvc.SetLifecycleHook(walletSvc)

	now := sysClock.Now()
	const query = `
SELECT DISTINCT r.id, r.code, r.name, r.archived_at
FROM rooms r
WHERE r.archived_at IS NOT NULL
  AND (
    EXISTS (
      SELECT 1
      FROM bookings b
      WHERE b.room_id = r.id
        AND b.status IN ('pending', 'confirmed', 'checked_in')
    )
    OR EXISTS (
      SELECT 1
      FROM reservation_holds h
      WHERE h.room_id = r.id
        AND h.status = 'active'
        AND h.expires_at > $1
    )
  )
ORDER BY r.code ASC, r.id ASC
`
	rows, err := pool.Query(ctx, query, now)
	if err != nil {
		return fmt.Errorf("query archived rooms with active reservations: %w", err)
	}
	defer rows.Close()

	var candidates []archivedRoomCandidate
	for rows.Next() {
		var c archivedRoomCandidate
		if err := rows.Scan(&c.ID, &c.Code, &c.Name, &c.ArchivedAt); err != nil {
			return fmt.Errorf("scan archived room candidate: %w", err)
		}
		candidates = append(candidates, c)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterate archived room candidates: %w", err)
	}

	mode := "DRY-RUN"
	if apply {
		mode = "APPLY"
	}
	logger.Info("archived room reconciliation scan completed",
		slog.String("mode", mode),
		slog.Int("affected_archived_rooms", len(candidates)),
	)

	if len(candidates) == 0 {
		logger.Info("no archived rooms with remaining pending/confirmed bookings or active holds found")
		return nil
	}

	var (
		reconciledRooms   int
		skippedCheckedIn  int
		totalCancelled    int
		totalReleasedHold int
	)

	for _, rm := range candidates {
		checkedInCount, upcoming, activeHolds, err := bookingSvc.InspectRoomArchiveImpact(ctx, rm.ID)
		if err != nil {
			return fmt.Errorf("inspect room %s (%s): %w", rm.Code, rm.ID, err)
		}

		logger.Info("affected archived room found",
			slog.String("room_id", rm.ID.String()),
			slog.String("room_code", rm.Code),
			slog.String("room_name", rm.Name),
			slog.Time("archived_at", rm.ArchivedAt),
			slog.Int("checked_in_count", checkedInCount),
			slog.Int("upcoming_bookings_count", len(upcoming)),
			slog.Int("active_holds_count", activeHolds),
		)

		for _, b := range upcoming {
			logger.Info("  impacted booking",
				slog.String("room_code", rm.Code),
				slog.String("booking_id", b.BookingID.String()),
				slog.String("reference_code", b.ReferenceCode),
				slog.String("status", b.Status),
				slog.String("check_in", b.CheckIn),
				slog.String("check_out", b.CheckOut),
				slog.String("customer_name", b.CustomerName),
				slog.String("customer_email", b.CustomerEmail),
				slog.String("total_amount", b.TotalAmount),
			)
		}

		if checkedInCount > 0 {
			skippedCheckedIn++
			logger.Warn("skipping archived room with active checked-in stay (manual intervention required)",
				slog.String("room_id", rm.ID.String()),
				slog.String("room_code", rm.Code),
				slog.Int("checked_in_count", checkedInCount),
			)
			continue
		}

		if !apply {
			totalCancelled += len(upcoming)
			totalReleasedHold += activeHolds
			continue
		}

		var res propertyapp.RoomArchiveForceResult
		err = txRunner.WithinTx(ctx, func(txCtx context.Context) error {
			var txErr error
			res, txErr = bookingSvc.ForceCancelForRoomArchive(txCtx, nil, rm.ID, rm.Code, rm.Name, reason)
			return txErr
		})
		if err != nil {
			return fmt.Errorf("reconcile archived room %s (%s): %w", rm.Code, rm.ID, err)
		}
		if res.PostCommitCleanup != nil {
			res.PostCommitCleanup(ctx)
		}

		reconciledRooms++
		totalCancelled += res.CancelledBookingsCount
		totalReleasedHold += res.ReleasedHoldsCount
		logger.Info("reconciled archived room",
			slog.String("room_code", rm.Code),
			slog.Int("cancelled_bookings", res.CancelledBookingsCount),
			slog.Int("released_holds", res.ReleasedHoldsCount),
		)
	}

	if !apply {
		logger.Info("dry-run complete (no changes made; re-run with --apply to cancel, refund 100%, and enqueue apology emails)",
			slog.Int("would_cancel_bookings", totalCancelled),
			slog.Int("would_release_holds", totalReleasedHold),
			slog.Int("skipped_checked_in_rooms", skippedCheckedIn),
		)
		return nil
	}

	logger.Info("reconcile-archived-rooms completed",
		slog.Int("reconciled_rooms", reconciledRooms),
		slog.Int("cancelled_bookings", totalCancelled),
		slog.Int("released_holds", totalReleasedHold),
		slog.Int("skipped_checked_in_rooms", skippedCheckedIn),
	)
	return nil
}
