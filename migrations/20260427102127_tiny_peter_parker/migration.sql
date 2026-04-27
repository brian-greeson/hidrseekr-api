ALTER TABLE "games" ADD COLUMN "location" geometry(point,4326) NOT NULL;--> statement-breakpoint
CREATE INDEX "spatial_index" ON "games" USING gist ("location");