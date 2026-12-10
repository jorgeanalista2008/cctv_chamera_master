CREATE TABLE "AlertEmailSettings" (
    "id" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "secure" BOOLEAN NOT NULL,
    "username" TEXT NOT NULL,
    "passwordCipher" TEXT,
    "sender" TEXT NOT NULL,
    "recipients" TEXT[] NOT NULL,
    CONSTRAINT "AlertEmailSettings_pkey" PRIMARY KEY ("id")
);
