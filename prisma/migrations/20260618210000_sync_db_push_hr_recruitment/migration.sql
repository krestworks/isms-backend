-- Baseline: all changes applied via `db push` since last migration file.
-- Marked applied with `prisma migrate resolve --applied` — NOT re-executed.

-- AlterTable: Employee — statutory fields
ALTER TABLE `Employee`
  ADD COLUMN `kraPin`        VARCHAR(191) NULL,
  ADD COLUMN `shaNo`         VARCHAR(191) NULL,
  ADD COLUMN `nssfNo`        VARCHAR(191) NULL,
  ADD COLUMN `paymentMethod` VARCHAR(191) NULL;

-- AlterTable: LeaveBalance — Int → Double
ALTER TABLE `LeaveBalance`
  MODIFY COLUMN `total`   DOUBLE NOT NULL,
  MODIFY COLUMN `used`    DOUBLE NOT NULL DEFAULT 0,
  MODIFY COLUMN `pending` DOUBLE NOT NULL DEFAULT 0;

-- AlterTable: LeaveRequest — half-day support + HR-on-behalf + days as Float
ALTER TABLE `LeaveRequest`
  ADD COLUMN `leaveRef`      VARCHAR(191) NULL,
  ADD COLUMN `isHalfDay`     BOOLEAN      NOT NULL DEFAULT false,
  ADD COLUMN `halfDayPeriod` VARCHAR(191) NULL,
  ADD COLUMN `appliedBy`     VARCHAR(191) NULL,
  MODIFY COLUMN `days`       DOUBLE       NOT NULL;

-- CreateTable: Job
CREATE TABLE `Job` (
    `id`               VARCHAR(191) NOT NULL,
    `jobCode`          VARCHAR(191) NULL,
    `stationId`        VARCHAR(191) NOT NULL,
    `title`            VARCHAR(191) NOT NULL,
    `departmentId`     VARCHAR(191) NULL,
    `description`      TEXT         NOT NULL,
    `requirements`     TEXT         NULL,
    `responsibilities` TEXT         NULL,
    `salaryMin`        DOUBLE       NULL,
    `salaryMax`        DOUBLE       NULL,
    `currency`         VARCHAR(191) NOT NULL DEFAULT 'KES',
    `employmentType`   VARCHAR(191) NOT NULL DEFAULT 'FullTime',
    `location`         VARCHAR(191) NULL,
    `isRemote`         BOOLEAN      NOT NULL DEFAULT false,
    `slots`            INTEGER      NOT NULL DEFAULT 1,
    `closingDate`      DATETIME(3)  NULL,
    `status`           VARCHAR(191) NOT NULL DEFAULT 'Draft',
    `publishedAt`      DATETIME(3)  NULL,
    `tags`             VARCHAR(191) NULL,
    `createdBy`        VARCHAR(191) NOT NULL,
    `createdAt`        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt`        DATETIME(3)  NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: JobApplication
CREATE TABLE `JobApplication` (
    `id`              VARCHAR(191) NOT NULL,
    `jobId`           VARCHAR(191) NOT NULL,
    `applicantName`   VARCHAR(191) NOT NULL,
    `applicantEmail`  VARCHAR(191) NOT NULL,
    `applicantPhone`  VARCHAR(191) NULL,
    `coverLetter`     TEXT         NULL,
    `resumeText`      LONGTEXT     NULL,
    `resumeFile`      LONGTEXT     NULL,
    `linkedinUrl`     VARCHAR(191) NULL,
    `portfolioUrl`    VARCHAR(191) NULL,
    `source`          VARCHAR(191) NOT NULL DEFAULT 'website',
    `expectedSalary`  DOUBLE       NULL,
    `noticePeriod`    VARCHAR(191) NULL,
    `status`          VARCHAR(191) NOT NULL DEFAULT 'Applied',
    `aiScore`         DOUBLE       NULL,
    `aiSummary`       TEXT         NULL,
    `aiInterviewQ`    TEXT         NULL,
    `aiScreenedAt`    DATETIME(3)  NULL,
    `interviewDate`   DATETIME(3)  NULL,
    `interviewNotes`  TEXT         NULL,
    `offerSalary`     DOUBLE       NULL,
    `offerDate`       DATETIME(3)  NULL,
    `rejectionReason` VARCHAR(191) NULL,
    `internalNotes`   TEXT         NULL,
    `reviewedBy`      VARCHAR(191) NULL,
    `reviewedAt`      DATETIME(3)  NULL,
    `createdAt`       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt`       DATETIME(3)  NOT NULL,

    UNIQUE INDEX `JobApplication_jobId_applicantEmail_key`(`jobId`, `applicantEmail`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: ApplicationStageLog
CREATE TABLE `ApplicationStageLog` (
    `id`            VARCHAR(191) NOT NULL,
    `applicationId` VARCHAR(191) NOT NULL,
    `fromStage`     VARCHAR(191) NOT NULL,
    `toStage`       VARCHAR(191) NOT NULL,
    `note`          TEXT         NULL,
    `changedBy`     VARCHAR(191) NOT NULL,
    `changedAt`     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Job` ADD CONSTRAINT `Job_departmentId_fkey` FOREIGN KEY (`departmentId`) REFERENCES `Department`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `JobApplication` ADD CONSTRAINT `JobApplication_jobId_fkey` FOREIGN KEY (`jobId`) REFERENCES `Job`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApplicationStageLog` ADD CONSTRAINT `ApplicationStageLog_applicationId_fkey` FOREIGN KEY (`applicationId`) REFERENCES `JobApplication`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
