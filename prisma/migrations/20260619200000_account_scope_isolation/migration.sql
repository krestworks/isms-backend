-- Add accountId to Department for per-account isolation
ALTER TABLE `Department` ADD COLUMN `accountId` VARCHAR(191) NULL;

-- Add accountId to JobTitle for per-account isolation
ALTER TABLE `JobTitle` ADD COLUMN `accountId` VARCHAR(191) NULL;

-- Backfill Department.accountId from Station.accountId (station-scoped departments)
UPDATE `Department` d
INNER JOIN `Station` s ON d.stationId = s.id
SET d.accountId = s.accountId
WHERE s.accountId IS NOT NULL;

-- Backfill "global" departments to the oldest account (the seed account)
UPDATE `Department`
SET accountId = (SELECT id FROM `Account` ORDER BY createdAt ASC LIMIT 1)
WHERE stationId = 'global' AND accountId IS NULL;

-- Backfill remaining null departments (safety net) to the oldest account
UPDATE `Department`
SET accountId = (SELECT id FROM `Account` ORDER BY createdAt ASC LIMIT 1)
WHERE accountId IS NULL;

-- Backfill JobTitle.accountId from Station.accountId (station-scoped job titles)
UPDATE `JobTitle` j
INNER JOIN `Station` s ON j.stationId = s.id
SET j.accountId = s.accountId
WHERE s.accountId IS NOT NULL;

-- Backfill "global" job titles to the oldest account
UPDATE `JobTitle`
SET accountId = (SELECT id FROM `Account` ORDER BY createdAt ASC LIMIT 1)
WHERE stationId = 'global' AND accountId IS NULL;

-- Backfill remaining null job titles (safety net)
UPDATE `JobTitle`
SET accountId = (SELECT id FROM `Account` ORDER BY createdAt ASC LIMIT 1)
WHERE accountId IS NULL;

-- Drop old unique constraints
ALTER TABLE `Department` DROP INDEX `Department_name_stationId_key`;
ALTER TABLE `JobTitle` DROP INDEX `JobTitle_title_stationId_key`;

-- Add new unique constraints that include accountId
ALTER TABLE `Department` ADD UNIQUE INDEX `Department_name_stationId_accountId_key` (`name`, `stationId`, `accountId`);
ALTER TABLE `JobTitle` ADD UNIQUE INDEX `JobTitle_title_stationId_accountId_key` (`title`, `stationId`, `accountId`);
