ALTER TABLE "Camera" ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "sourceRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "DashboardUser" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'ADMIN',
ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "AlertEmail" (
    "eventId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttempt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    CONSTRAINT "AlertEmail_pkey" PRIMARY KEY ("eventId")
);
CREATE INDEX "AlertEmail_sentAt_nextAttempt_idx" ON "AlertEmail"("sentAt", "nextAttempt");
CREATE INDEX "TrafficEvent_cameraId_capturedAt_idx" ON "TrafficEvent"("cameraId", "capturedAt");
