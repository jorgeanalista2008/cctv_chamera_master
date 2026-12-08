CREATE TABLE "Camera" (
    "code" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    CONSTRAINT "Camera_pkey" PRIMARY KEY ("code")
);

ALTER TABLE "Calibration" ADD COLUMN "settings" JSONB;
