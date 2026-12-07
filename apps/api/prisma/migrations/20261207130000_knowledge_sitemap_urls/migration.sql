-- A base's website can read several sitemaps: the single `url` becomes the list `urls`,
-- each existing sitemap keeping its URL as the list's only item.
ALTER TABLE "knowledge_sitemaps" ADD COLUMN "urls" TEXT[];
UPDATE "knowledge_sitemaps" SET "urls" = ARRAY["url"];
ALTER TABLE "knowledge_sitemaps" ALTER COLUMN "urls" SET NOT NULL;
ALTER TABLE "knowledge_sitemaps" DROP COLUMN "url";
